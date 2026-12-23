const { isDuplicateKeyError, withTransaction } = require('../../database/index.js');
const GatewayStatusMapping = require('../../database/models/gatewayStatusMapping.js');
const StatusCode = require('../../database/models/statusCode.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { containsFilter, paginate, parsePagination, parseSort } = require('../../shared/utils/pagination.js');
const { created, fail, ok, page } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');

/** Sortable fields of the list (the schema accepts only these, with or without `-`). */
const SORT_FIELDS = ['code', 'createdAt'];
/** Fields PATCH may change. */
const UPDATABLE_FIELDS = ['code', 'description', 'abbreviation', 'message', 'active'];
/** How long a rename waits for a status mapping write that holds the lock. */
const LOCK_WAIT_MS = 5000;

/** @private 404 NOT_FOUND */
function statusCodeNotFound(statusCodeId) {
	return fail(HttpStatus.NOT_FOUND, 'Status code not found', ErrorCodes.NOT_FOUND, {
		resource: 'StatusCode',
		id: statusCodeId,
	});
}

/** @private 409 STATUS_CODE_ALREADY_EXISTS */
function codeTaken(code) {
	return fail(HttpStatus.CONFLICT, `A status code "${code}" already exists`, ErrorCodes.STATUS_CODE_ALREADY_EXISTS, {
		code,
	});
}

/** @private the values of `fields` in a document */
function pick(doc, fields) {
	return Object.fromEntries(fields.map((field) => [field, doc?.[field] ?? null]));
}

/**
 * GET /core/status-codes - paginated. `code` and `description` are case-insensitive "contains"
 * matches (taken literally, never as a regular expression).
 * @param {object} query validated query (validateListStatusCodes)
 */
async function listStatusCodes(query) {
	const { sort } = parseSort(query.sort, SORT_FIELDS, '-createdAt');
	const filter = {};
	if (query.code) filter.code = containsFilter(query.code);
	if (query.description) filter.description = containsFilter(query.description);
	if (typeof query.active === 'boolean') filter.active = query.active;
	const { page: pageNumber, limit } = parsePagination(query);
	const { items, pagination } = await paginate(StatusCode, filter, { page: pageNumber, limit, sort });
	return page(items, pagination);
}

/**
 * GET /core/status-codes/options - `{ code, description }` of every ACTIVE status code, ordered
 * by code; not paginated (form drop-downs, e.g. the gateway status mapping).
 */
async function listStatusCodeOptions() {
	const codes = await StatusCode.find({ active: true }).select('code description').sort({ code: 1 }).lean().exec();
	return ok(codes.map(({ code, description }) => ({ code, description })));
}

/**
 * GET /core/status-codes/:statusCodeId
 * @param {string} statusCodeId
 */
async function getStatusCode(statusCodeId) {
	const statusCode = await StatusCode.findById(statusCodeId).lean().exec();
	return statusCode ? ok(statusCode) : statusCodeNotFound(statusCodeId);
}

/**
 * POST /core/status-codes
 * @param {{ code: string, description: string, abbreviation: string, message: string, active: boolean }} input
 *        validated body; `code` is already upper-case
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function createStatusCode(input, ctx) {
	const actorId = ctx.actor?.id ?? null;
	const doc = {
		code: input.code,
		description: input.description,
		abbreviation: input.abbreviation,
		message: input.message,
		active: input.active ?? true,
		createdBy: actorId,
		updatedBy: actorId,
	};
	try {
		const statusCode = await withTransaction(async (session) => {
			const [stored] = await StatusCode.create([doc], { session });
			await recordActivity({
				ctx,
				action: ActivityActions.STATUS_CODE_CREATED,
				resourceType: ActivityResourceTypes.STATUS_CODE,
				resourceId: stored._id,
				merchantId: null,
				description: `Status code ${stored.code} created`,
				changes: { before: null, after: stored.toObject() },
				session,
			});
			return stored.toObject();
		});
		return created(statusCode, 'Status code created');
	} catch (error) {
		if (isDuplicateKeyError(error)) return codeTaken(doc.code);
		throw error;
	}
}

/** @private PATCH body of updateStatusCode, run under the status-codes lock when it renames */
async function applyStatusCodeUpdate(statusCodeId, input, ctx) {
	const before = await StatusCode.findById(statusCodeId).lean().exec();
	if (!before) return statusCodeNotFound(statusCodeId);

	if (input.code !== undefined && input.code !== before.code) {
		const users = await GatewayStatusMapping.find({ 'mappings.statusCode': before.code })
			.select('gatewayCode')
			.lean()
			.exec();
		if (users.length > 0) {
			const gatewayCodes = users.map((mapping) => mapping.gatewayCode).sort();
			return fail(
				HttpStatus.CONFLICT,
				`Status code ${before.code} is used by the status mapping of ${gatewayCodes.join(', ')}: its code cannot be changed`,
				ErrorCodes.STATUS_CODE_IN_USE,
				{ code: before.code, gatewayCodes }
			);
		}
	}

	const set = { updatedBy: ctx.actor?.id ?? null };
	for (const field of UPDATABLE_FIELDS) {
		if (input[field] !== undefined) set[field] = input[field];
	}
	const changed = UPDATABLE_FIELDS.filter((field) => input[field] !== undefined && input[field] !== before[field]);
	try {
		const after = await withTransaction(async (session) => {
			const updated = await StatusCode.findOneAndUpdate(
				{ _id: statusCodeId },
				{ $set: set },
				{ returnDocument: 'after', runValidators: true, session }
			)
				.lean()
				.exec();
			if (!updated) return null;
			await recordActivity({
				ctx,
				action: ActivityActions.STATUS_CODE_UPDATED,
				resourceType: ActivityResourceTypes.STATUS_CODE,
				resourceId: statusCodeId,
				merchantId: null,
				description: `Status code ${updated.code} updated${changed.length > 0 ? ` (${changed.join(', ')})` : ''}`,
				changes: { before: pick(before, changed), after: pick(updated, changed) },
				session,
			});
			return updated;
		});
		return after ? ok(after, 'Status code updated') : statusCodeNotFound(statusCodeId);
	} catch (error) {
		if (isDuplicateKeyError(error)) return codeTaken(input.code);
		throw error;
	}
}

/**
 * PATCH /core/status-codes/:statusCodeId - partial update of code, description, abbreviation,
 * message, active. Suspending (`active: false`) is always allowed; changing the `code` of a status
 * code that a gateway status mapping uses is not (409 STATUS_CODE_IN_USE). A rename holds the
 * status-codes lock, which status mapping writes also take, so a mapping can never be saved with
 * the old code while it is being renamed.
 * @param {string} statusCodeId
 * @param {object} input validated partial body (validateUpdateStatusCode)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function updateStatusCode(statusCodeId, input, ctx) {
	const run = () => applyStatusCodeUpdate(statusCodeId, input, ctx);
	if (input.code === undefined) return run();
	return lockManager.withLock(lockKey.statusCodes(), run, { waitMs: LOCK_WAIT_MS });
}

Object.assign(module.exports, {
	listStatusCodes,
	listStatusCodeOptions,
	getStatusCode,
	createStatusCode,
	updateStatusCode,
});
