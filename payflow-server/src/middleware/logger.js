const { v4: uuidv4 } = require('uuid');

const { isExpectedApiError } = require('./errorHandler.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { LOG_STATE_KEY } = require('../shared/utils/logger.js');
const { StepStatus } = require('../types/stepStatus.js');

// A caller-supplied request id is printed into a bracket-delimited log line, so only a plain
// token is accepted: anything with brackets or line breaks could forge or split a line.
const SAFE_REQUEST_ID = /^[\w-]{8,64}$/;

// Probes and static documentation would only add noise.
const UNLOGGED_PREFIXES = ['/health', '/docs', '/favicon.ico'];

const isUnlogged = (path) => UNLOGGED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

/**
 * Level of the RESPONSE_SENT line: info for 1xx-3xx, warn for 4xx and for the 5xx the error
 * handler treats as expected (503 GATEWAY_NOT_CONFIGURED, see isExpectedApiError), error for any
 * other 5xx - so the two lines of one request never disagree about whether it was a fault.
 */
function responseLevel(statusCode, body) {
	if (statusCode < 400) return 'info';
	if (statusCode < 500) return 'warn';
	return isExpectedApiError({ statusCode, code: body?.error?.code }) ? 'warn' : 'error';
}

/**
 * Assigns `req.requestId` (the caller's `X-Request-Id` when it is a safe token, else a new UUID)
 * and echoes it in the `X-Request-Id` response header. The first middleware of the app.
 */
function assignRequestId(req, res, next) {
	const incomingId = req.get('x-request-id');
	req.requestId = typeof incomingId === 'string' && SAFE_REQUEST_ID.test(incomingId) ? incomingId : uuidv4();
	res.setHeader('X-Request-Id', req.requestId);
	next();
}

/**
 * Layer 1 of logging - runs on every request whose body could be read (a refused body or a
 * rate-limited request leaves the line of the error handler / the limiter):
 *  - writes one REQUEST_RECEIVED line when the request arrives and one RESPONSE_SENT line when
 *    the response has been sent (status code, duration, response body)
 *  - keeps the log state in `res.locals.__payflowLog`; controllers add business context to both
 *    lines' fields with enrichLog(res, resource, step)
 *
 * Bodies are masked by the logger (maskSensitiveData) before they are written.
 */
function centralizedLogger(req, res, next) {
	const startedAt = process.hrtime.bigint();
	const path = req.originalUrl.split('?')[0];
	if (isUnlogged(path)) return next();

	const apiEndPoint = `${req.method} ${path}`;
	const state = { context: {}, responseBody: undefined };
	res.locals[LOG_STATE_KEY] = state;

	AppLogger.info(
		{ step: StepStatus.REQUEST_RECEIVED, reqId: req.requestId, apiEndPoint },
		{
			ip: req.ip,
			userAgent: req.get('user-agent') || '',
			query: req.query && Object.keys(req.query).length > 0 ? req.query : undefined,
			// Merchant credentials may contain arbitrary secret field names.
			body:
				req.body?.acquirers !== undefined
					? '[redacted acquirer credentials]'
					: req.body && Object.keys(req.body).length > 0
						? req.body
						: undefined,
		}
	);

	// Capture the JSON body on its way out (res.json is the only way the API responds).
	const originalJson = res.json.bind(res);
	res.json = (body) => {
		state.responseBody = body;
		return originalJson(body);
	};

	res.on('finish', () => {
		const durationMs = Number((process.hrtime.bigint() - startedAt) / 1000000n);
		const data = {
			step: StepStatus.RESPONSE_SENT,
			...state.context,
			merchantId: state.context.merchantId ?? req.merchantId ?? undefined,
			reqId: req.requestId,
			apiEndPoint,
			statusCode: res.statusCode,
			durationMs,
		};
		const level = responseLevel(res.statusCode, state.responseBody);
		AppLogger[level](data, { actor: req.actor, response: state.responseBody });
	});

	return next();
}

module.exports = { assignRequestId, centralizedLogger };
