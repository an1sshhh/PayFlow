const { maskSensitiveData } = require('./maskSensitiveData.js');
const { toPublic } = require('./serialize.js');
const ActivityLog = require('../../database/models/activityLog.js');
const { ActorType } = require('../../types/roles.js');
const { StepStatus } = require('../../types/stepStatus.js');
const AppLogger = require('../loggers/AppLogger.js');

/**
 * Writes one activity log (audit) entry. Every mutating panel action calls this from its service.
 *
 *   await recordActivity({
 *     ctx, action: ActivityActions.MERCHANT_UPDATED, resourceType: ActivityResourceTypes.MERCHANT,
 *     resourceId: merchant._id, merchantId: merchant._id, description: `Merchant "${merchant.name}" updated`,
 *   });
 *
 * `changes` and `metadata` are masked (secrets never reach the log). Without a session a failure
 * to write is logged and swallowed - auditing must not fail the business action. With a session
 * the write is part of the caller's transaction and errors propagate.
 *
 * @param {object} input
 * @param {import('./context').RequestContext} [input.ctx] from buildContext(req)
 * @param {string} input.action ActivityActions value
 * @param {string} input.resourceType ActivityResourceTypes value
 * @param {string|null} [input.resourceId]
 * @param {string|null} [input.merchantId] defaults to ctx.merchantId
 * @param {string} [input.description] one human readable line
 * @param {{ before?: object|null, after?: object|null }|null} [input.changes]
 * @param {object} [input.metadata]
 * @param {{ type: string, id: string, email?: string, role?: string }} [input.actor] defaults to ctx.actor
 * @param {import('mongoose').ClientSession} [input.session]
 * @returns {Promise<object|null>} the stored entry, or null when writing failed (no session)
 */
async function recordActivity(input) {
	const { ctx, session } = input;
	const actor = input.actor ?? ctx?.actor ?? { type: ActorType.SYSTEM, id: 'system' };
	const doc = {
		merchantId: input.merchantId !== undefined ? input.merchantId : (ctx?.merchantId ?? null),
		actor: { type: actor.type, id: actor.id, email: actor.email ?? null, role: actor.role ?? null },
		action: input.action,
		resourceType: input.resourceType,
		resourceId: input.resourceId ?? null,
		description: input.description ?? '',
		changes: input.changes
			? {
					before: maskSensitiveData(toPublic(input.changes.before ?? null)),
					after: maskSensitiveData(toPublic(input.changes.after ?? null)),
				}
			: null,
		metadata: maskSensitiveData(toPublic(input.metadata ?? {})),
		requestId: ctx?.requestId || null,
		ip: ctx?.ip ?? null,
		userAgent: ctx?.userAgent ? String(ctx.userAgent).slice(0, 300) : null,
	};

	if (session) {
		const [entry] = await ActivityLog.create([doc], { session });
		return entry;
	}
	try {
		return await ActivityLog.create(doc);
	} catch (error) {
		AppLogger.error(
			{ step: StepStatus.UNHANDLED_ERROR, reqId: ctx?.requestId, merchantId: doc.merchantId },
			{ message: 'activity log entry could not be written', action: input.action, error }
		);
		return null;
	}
}

module.exports = { recordActivity };
