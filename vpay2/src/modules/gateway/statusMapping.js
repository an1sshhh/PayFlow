const { findGatewayByCode } = require('../../database/dbo/gatewayDBO.js');
const { withTransaction } = require('../../database/index.js');
const GatewayStatusMapping = require('../../database/models/gatewayStatusMapping.js');
const StatusCode = require('../../database/models/statusCode.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { newId } = require('../../shared/utils/ids.js');
const { fail, ok } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');

/**
 * Per gateway, how the acquirer's raw status / error codes translate into the platform's status
 * codes (the Status Codes master, /core/status-codes). docs/CONTRACT.md 13.6.
 *
 * `resolveStatusCode` is the lookup the payment flow uses after every acquirer answer
 * (src/modules/payment/statusResolution.js).
 */

/** How long a mapping write waits for a status code rename that holds the lock. */
const LOCK_WAIT_MS = 5000;

/** @private 404 GATEWAY_NOT_FOUND */
function gatewayNotFound(gatewayCode) {
	return fail(HttpStatus.NOT_FOUND, `Gateway "${gatewayCode}" not found`, ErrorCodes.GATEWAY_NOT_FOUND, {
		resource: 'Gateway',
		id: gatewayCode,
	});
}

/** @private the public shape: `{ gatewayCode, mappings, updatedAt }` */
function describeMapping(gatewayCode, doc) {
	return {
		gatewayCode,
		mappings: (doc?.mappings ?? []).map((row) => ({
			acquirerCode: row.acquirerCode,
			transactionCode: row.transactionCode ?? '',
			statusCode: row.statusCode,
			description: row.description ?? '',
		})),
		updatedAt: doc?.updatedAt ?? null,
	};
}

/**
 * GET /core/gateways/:gatewayCode/status-mapping - `mappings: []` and `updatedAt: null` when
 * nothing was saved for the gateway yet.
 * @param {string} gatewayCode
 */
async function getStatusMapping(gatewayCode) {
	const gateway = await findGatewayByCode(gatewayCode);
	if (!gateway) return gatewayNotFound(gatewayCode);
	const doc = await GatewayStatusMapping.findOne({ gatewayCode }).lean().exec();
	return ok(describeMapping(gatewayCode, doc));
}

/**
 * @private one issue per row whose statusCode does not exist or is suspended
 * @param {{ statusCode: string }[]} mappings
 * @returns {Promise<{ path: string, message: string }[]>}
 */
async function statusCodeIssues(mappings) {
	const codes = [...new Set(mappings.map((row) => row.statusCode))];
	if (codes.length === 0) return [];
	const known = await StatusCode.find({ code: { $in: codes } })
		.select('code active')
		.lean()
		.exec();
	const activeByCode = new Map(known.map((statusCode) => [statusCode.code, statusCode.active === true]));
	const issues = [];
	mappings.forEach((row, index) => {
		const path = `mappings.${index}.statusCode`;
		if (!activeByCode.has(row.statusCode)) {
			issues.push({ path, message: `mappings[${index}].statusCode ${row.statusCode} is not a known status code` });
		} else if (!activeByCode.get(row.statusCode)) {
			issues.push({ path, message: `mappings[${index}].statusCode ${row.statusCode} is suspended` });
		}
	});
	return issues;
}

/**
 * PUT /core/gateways/:gatewayCode/status-mapping - replaces the whole list in one write (created
 * on the first save). Every statusCode must name an existing, active status code (400
 * VALIDATION_ERROR, issue path `mappings.<i>.statusCode`); acquirer codes are unique within the
 * list (checked by the schema). Holds the status-codes lock (see statusCode/service.js).
 * @param {string} gatewayCode
 * @param {{ mappings: { acquirerCode: string, transactionCode: string, statusCode: string, description: string }[] }} input
 *        validated body (validateReplaceStatusMapping); statusCode already upper-case
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function replaceStatusMapping(gatewayCode, input, ctx) {
	const gateway = await findGatewayByCode(gatewayCode);
	if (!gateway) return gatewayNotFound(gatewayCode);
	const mappings = input.mappings.map((row) => ({
		acquirerCode: row.acquirerCode,
		transactionCode: row.transactionCode ?? '',
		statusCode: row.statusCode,
		description: row.description ?? '',
	}));

	return lockManager.withLock(
		lockKey.statusCodes(),
		async () => {
			const issues = await statusCodeIssues(mappings);
			if (issues.length > 0) {
				return fail(HttpStatus.BAD_REQUEST, issues[0].message, ErrorCodes.VALIDATION_ERROR, { issues });
			}
			const after = await withTransaction(async (session) => {
				const before = await GatewayStatusMapping.findOne({ gatewayCode }).session(session).lean().exec();
				const stored = await GatewayStatusMapping.findOneAndUpdate(
					{ gatewayCode },
					{
						$set: { mappings, updatedBy: ctx.actor?.id ?? null },
						$setOnInsert: { _id: newId('gatewayStatusMapping') },
					},
					{ upsert: true, returnDocument: 'after', runValidators: true, session }
				)
					.lean()
					.exec();
				const beforeCount = before?.mappings?.length ?? 0;
				await recordActivity({
					ctx,
					action: ActivityActions.GATEWAY_STATUS_MAPPING_UPDATED,
					resourceType: ActivityResourceTypes.GATEWAY,
					resourceId: gateway._id,
					merchantId: null,
					description: `Status mapping of ${gatewayCode} replaced (${beforeCount} -> ${mappings.length} rows)`,
					changes: { before: { mappingCount: beforeCount }, after: { mappingCount: mappings.length } },
					metadata: { gatewayCode },
					session,
				});
				return stored;
			});
			return ok(describeMapping(gatewayCode, after), 'Status mapping saved');
		},
		{ waitMs: LOCK_WAIT_MS }
	);
}

/**
 * The platform status code an acquirer code of a gateway maps to (used by the payment flow after
 * every acquirer answer).
 *
 *   const resolved = await resolveStatusCode('razorpay', 'BAD_REQUEST_ERROR');
 *   // -> { statusCode: 'FAILED', abbreviation: 'FAILED', description: 'Transaction failed', message: '...' } | null
 *
 * @param {string} gatewayCode
 * @param {string} acquirerCode the acquirer's raw code; matched case-insensitively (trimmed)
 * @returns {Promise<{ statusCode: string, abbreviation: string, description: string, message: string }|null>}
 *          null when the gateway has no row for the code, or the status code it names is unknown
 *          or suspended. `abbreviation` (the payment / refund status it stands for),
 *          `description` and `message` are the status code's own.
 */
async function resolveStatusCode(gatewayCode, acquirerCode) {
	if (typeof gatewayCode !== 'string' || acquirerCode === undefined || acquirerCode === null) return null;
	const wanted = String(acquirerCode).trim().toLowerCase();
	if (!wanted) return null;
	const doc = await GatewayStatusMapping.findOne({ gatewayCode: gatewayCode.trim().toLowerCase() })
		.select('mappings')
		.lean()
		.exec();
	const row = doc?.mappings?.find((mapping) => mapping.acquirerCode.toLowerCase() === wanted);
	if (!row) return null;
	const statusCode = await StatusCode.findOne({ code: row.statusCode, active: true })
		.select('code abbreviation description message')
		.lean()
		.exec();
	if (!statusCode) return null;
	return {
		statusCode: statusCode.code,
		abbreviation: statusCode.abbreviation,
		description: statusCode.description,
		message: statusCode.message,
	};
}

Object.assign(module.exports, {
	getStatusMapping,
	replaceStatusMapping,
	resolveStatusCode,
});
