const config = require('../config.js');
const ApiError = require('../core/ApiError.js');
const { isDuplicateKeyError } = require('../database/index.js');
const IdempotencyKey = require('../database/models/idempotencyKey.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { canonicalJson, sha256Hex } = require('../shared/utils/crypto.js');
const { newId } = require('../shared/utils/ids.js');
const { HttpStatus } = require('../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../types/errorCodes.js');
const { StepStatus } = require('../types/stepStatus.js');

const { IdempotencyState } = IdempotencyKey;

const IDEMPOTENCY_HEADER = 'Idempotency-Key';
const IDEMPOTENCY_REPLAYED_HEADER = 'Idempotent-Replayed';

// 1-255 printable ASCII characters, no spaces.
const KEY_PATTERN = /^[\x21-\x7E]{1,255}$/;

// Outcomes that say "try again", not "this is the answer": never stored, so a retry re-executes.
const TRANSIENT_CONFLICT_CODES = [
	ErrorCodes.RESOURCE_LOCKED,
	ErrorCodes.CONCURRENT_MODIFICATION,
	ErrorCodes.IDEMPOTENCY_IN_PROGRESS,
];

/** What makes two requests "the same": method + concrete path + canonical JSON body. */
function computeRequestHash(req) {
	const path = req.originalUrl.split('?')[0];
	return sha256Hex(canonicalJson({ method: req.method.toUpperCase(), path, body: req.body ?? null }));
}

function isTransientResponse(statusCode, body) {
	if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) return true;
	if (statusCode === HttpStatus.TOO_MANY_REQUESTS) return true;
	// Ends when the merchant is activated again; nothing was created.
	if (statusCode === HttpStatus.FORBIDDEN && body?.error?.code === ErrorCodes.MERCHANT_SUSPENDED) return true;
	return statusCode === HttpStatus.CONFLICT && TRANSIENT_CONFLICT_CODES.includes(body?.error?.code);
}

/**
 * Idempotency-Key handling for mutating endpoints. Place it AFTER the auth middleware (it needs
 * req.merchantId) and before the controller:
 *
 *   router.post('/', validateMerchant, idempotency(), controller.createPayment);
 *
 * Scope of a key = the merchant (API key callers and panel users of one merchant share keys).
 *
 *   first request with a key           -> a record is inserted (IN_PROGRESS) and the controller
 *                                         runs; its response (status + JSON body) is stored
 *                                         BEFORE it is sent
 *   same key, same request             -> the stored response is replayed with the header
 *                                         `Idempotent-Replayed: true`; the controller does not run
 *   same key, different method / path
 *   / body                             -> 422 IDEMPOTENCY_KEY_REUSED
 *   same key while the first request
 *   is still running                   -> 409 IDEMPOTENCY_IN_PROGRESS (+ `Retry-After: 1`)
 *   malformed key                      -> 400 IDEMPOTENCY_KEY_INVALID
 *
 * Race safety comes from the unique index (scope, key): of N simultaneous first requests exactly
 * one insert succeeds; the others take the duplicate path above. If the process dies mid-request
 * the IN_PROGRESS lock expires after config.idempotency.lockMs and the next retry takes the key
 * over. Responses with status >= 500, 429, 403 MERCHANT_SUSPENDED and 409 RESOURCE_LOCKED / CONCURRENT_MODIFICATION /
 * IDEMPOTENCY_IN_PROGRESS are not stored (the record is removed) so the client can retry with the
 * same key. A client that disconnects changes nothing: the controller goes on, and its response is
 * stored (or the record removed) when it finishes. Records expire after config.idempotency.ttlMs
 * (24 h). A retry that runs the controller again must not repeat its effect: createPayment and
 * createRefund look their document up by the key.
 *
 * The accepted key is exposed as `req.idempotencyKey` (buildContext copies it to ctx).
 *
 * @param {{ required?: boolean }} [options] required: reject requests without the header with
 *        400 IDEMPOTENCY_KEY_REQUIRED (default false: the header is optional)
 */
function idempotency(options = {}) {
	return function idempotencyMiddleware(req, res, next) {
		run(req, res, options).then(
			(proceed) => {
				if (proceed) next();
			},
			(error) => next(error)
		);
	};
}

async function run(req, res, options) {
	const header = req.get(IDEMPOTENCY_HEADER);
	const key = typeof header === 'string' ? header.trim() : '';
	if (key === '') {
		if (options.required) {
			throw ApiError.badRequest(
				`The ${IDEMPOTENCY_HEADER} header is required for this request`,
				ErrorCodes.IDEMPOTENCY_KEY_REQUIRED
			);
		}
		return true;
	}
	if (!KEY_PATTERN.test(key)) {
		throw ApiError.badRequest(
			`${IDEMPOTENCY_HEADER} must be 1-255 printable ASCII characters without spaces`,
			ErrorCodes.IDEMPOTENCY_KEY_INVALID
		);
	}

	const scope = req.merchantId ?? (req.actor ? `${req.actor.type}:${req.actor.id}` : null);
	if (!scope) {
		throw ApiError.unauthorized('Authentication is required', ErrorCodes.UNAUTHENTICATED);
	}

	const requestHash = computeRequestHash(req);
	const routePath =
		typeof req.route?.path === 'string' ? `${req.baseUrl}${req.route.path}` : req.originalUrl.split('?')[0];
	const endpoint = `${req.method.toUpperCase()} ${routePath}`;
	const lockToken = newId('lockOwner');

	const record = await claim({ scope, key, endpoint, requestHash, lockToken });

	if (record.kind === 'replay') {
		AppLogger.info(
			{ step: StepStatus.IDEMPOTENT_REPLAY, reqId: req.requestId, merchantId: req.merchantId },
			{ endpoint }
		);
		res.setHeader(IDEMPOTENCY_REPLAYED_HEADER, 'true');
		res.status(record.status).json(record.body);
		return false;
	}

	req.idempotencyKey = key;
	attachResponseRecorder(req, res, record.id, lockToken);
	return true;
}

/**
 * Either makes the caller the owner of the key (-> run the controller) or returns the stored
 * response (-> replay). Throws for a reused key and for a request that is still in progress.
 */
async function claim({ scope, key, endpoint, requestHash, lockToken }) {
	for (let round = 0; round < 3; round++) {
		const now = Date.now();
		const id = newId('idempotencyKey');
		try {
			await IdempotencyKey.create({
				_id: id,
				scope,
				key,
				endpoint,
				requestHash,
				state: IdempotencyState.IN_PROGRESS,
				lockToken,
				lockExpiresAt: new Date(now + config.idempotency.lockMs),
				expiresAt: new Date(now + config.idempotency.ttlMs),
			});
			return { kind: 'owner', id };
		} catch (error) {
			if (!isDuplicateKeyError(error)) throw error;
		}

		const existing = await IdempotencyKey.findOne({ scope, key }).lean().exec();
		// Released or expired between our insert attempt and this read: try to insert again.
		if (!existing) continue;

		if (existing.requestHash !== requestHash) {
			throw ApiError.unprocessableEntity(
				`${IDEMPOTENCY_HEADER} "${key}" was already used with a different request. Use a new key for a new request.`,
				ErrorCodes.IDEMPOTENCY_KEY_REUSED,
				{ originalEndpoint: existing.endpoint }
			);
		}

		if (existing.state === IdempotencyState.COMPLETED) {
			return { kind: 'replay', status: existing.responseStatus ?? HttpStatus.OK, body: existing.responseBody };
		}

		const lockExpired = !existing.lockExpiresAt || new Date(existing.lockExpiresAt).getTime() <= now;
		if (lockExpired) {
			// The original request died without finishing: take the key over atomically.
			const taken = await IdempotencyKey.findOneAndUpdate(
				{
					_id: existing._id,
					state: IdempotencyState.IN_PROGRESS,
					lockToken: existing.lockToken,
					lockExpiresAt: existing.lockExpiresAt,
				},
				{ $set: { lockToken, lockExpiresAt: new Date(now + config.idempotency.lockMs) } },
				{ returnDocument: 'after' }
			)
				.lean()
				.exec();
			if (taken) return { kind: 'owner', id: taken._id };
		}

		throw new ApiError(
			HttpStatus.CONFLICT,
			`A request with ${IDEMPOTENCY_HEADER} "${key}" is still being processed. Retry shortly.`,
			ErrorCodes.IDEMPOTENCY_IN_PROGRESS,
			null,
			{ 'Retry-After': '1' }
		);
	}

	throw new ApiError(
		HttpStatus.CONFLICT,
		`Could not establish idempotency for key "${key}". Retry the request.`,
		ErrorCodes.IDEMPOTENCY_IN_PROGRESS,
		null,
		{ 'Retry-After': '1' }
	);
}

/**
 * Persists the controller's response before it goes out, so that a client retrying the instant
 * it receives the response already gets a replay. Error responses produced by the terminal error
 * handler are sent with res.json too, so they are covered.
 */
function attachResponseRecorder(req, res, recordId, lockToken) {
	const originalJson = res.json.bind(res);
	let settled = false;

	res.json = function recordAndSend(body) {
		if (settled) return originalJson(body);
		settled = true;
		const statusCode = res.statusCode;
		const persist = isTransientResponse(statusCode, body)
			? IdempotencyKey.deleteOne({ _id: recordId, lockToken }).exec()
			: IdempotencyKey.updateOne(
					{ _id: recordId, lockToken, state: IdempotencyState.IN_PROGRESS },
					{
						$set: {
							state: IdempotencyState.COMPLETED,
							responseStatus: statusCode,
							responseBody: body === undefined ? null : JSON.parse(JSON.stringify(body)),
							completedAt: new Date(),
							lockToken: null,
							lockExpiresAt: null,
						},
					}
				).exec();
		persist
			.catch((error) =>
				AppLogger.error(
					{ step: StepStatus.UNHANDLED_ERROR, reqId: req.requestId },
					{ message: 'idempotent response could not be stored', recordId, error }
				)
			)
			.finally(() => {
				originalJson(body);
			});
		return res;
	};
}

module.exports = { idempotency, computeRequestHash, IDEMPOTENCY_HEADER, IDEMPOTENCY_REPLAYED_HEADER };
