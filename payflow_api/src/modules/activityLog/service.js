const ActivityLog = require('../../database/models/activityLog.js');
const { maskSensitiveData } = require('../../shared/utils/maskSensitiveData.js');
const { parsePagination, parseSort, paginate, dateRangeFilter } = require('../../shared/utils/pagination.js');
const { ok, fail, page: pageResult } = require('../../shared/utils/serviceResult.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');

const SORT_FIELDS = ['createdAt'];

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * An entry as the panel shows it: the actor's email is shortened (`ow***@demo.payflow.local`),
 * the actor's id still identifies who acted.
 */
function toPublicEntry(entry) {
	return { ...entry, actor: maskSensitiveData(entry.actor) };
}

/**
 * GET /core/activity-logs - the audit trail, newest first.
 *
 * An owner sees the entries of their merchant. An admin sees the entries of the selected
 * merchant, or - without a selection - everything, including platform-level entries that
 * belong to no merchant (gateway changes, settlements).
 *
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, action?: string[],
 *           resourceType?: string, resourceId?: string, actorId?: string, q?: string }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult page of ActivityLog
 */
async function listActivityLogs(query, ctx) {
	if (!ctx.isAdmin && !ctx.merchantId) {
		return fail(HttpStatus.FORBIDDEN, 'You do not have access to this merchant', ErrorCodes.FORBIDDEN);
	}

	const { page, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, SORT_FIELDS);
	if (!sort) {
		return fail(HttpStatus.BAD_REQUEST, `sort must be one of: ${SORT_FIELDS.join(', ')}`, ErrorCodes.VALIDATION_ERROR, {
			issues: [{ path: 'sort', message: `sort must be one of: ${SORT_FIELDS.join(', ')}` }],
		});
	}

	const filter = { ...dateRangeFilter(query.from, query.to) };
	if (ctx.merchantId) filter.merchantId = ctx.merchantId;
	if (query.action?.length) filter.action = { $in: query.action };
	if (query.resourceType) filter.resourceType = query.resourceType;
	if (query.resourceId) filter.resourceId = query.resourceId;
	if (query.actorId) filter['actor.id'] = query.actorId;
	if (query.q) filter.description = new RegExp(escapeRegExp(query.q), 'i');

	const { items, pagination } = await paginate(ActivityLog, filter, { page, limit, sort });
	return pageResult(items.map(toPublicEntry), pagination);
}

/**
 * GET /core/activity-logs/:activityId
 * @param {string} activityId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data = ActivityLog (404 for another merchant's entry)
 */
async function getActivityLog(activityId, ctx) {
	const entry = await ActivityLog.findById(activityId).lean().exec();
	const reachable =
		entry && (ctx.isAdmin || Boolean(ctx.merchantId)) && (!ctx.merchantId || entry.merchantId === ctx.merchantId);
	if (!reachable) {
		return fail(HttpStatus.NOT_FOUND, 'Activity log entry not found', ErrorCodes.NOT_FOUND, {
			resource: 'ActivityLog',
			id: activityId,
		});
	}
	return ok(toPublicEntry(entry));
}

Object.assign(module.exports, { listActivityLogs, getActivityLog });
