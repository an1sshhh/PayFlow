const { findMerchantById, getMerchantSettings } = require('../../database/dbo/merchantDBO.js');
const { withTransaction } = require('../../database/index.js');
const MerchantRiskSettings = require('../../database/models/merchantRiskSettings.js');
const Payment = require('../../database/models/payment.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { periodWindows } = require('../../shared/utils/periodWindows.js');
const { fail, ok } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const {
	MonitoringRuleLists,
	VELOCITY_TIMEZONE,
	VelocityCountedStatuses,
	VelocityMethods,
	VelocityPeriods,
} = require('../../types/riskControls.js');

/**
 * A merchant's risk controls (Merchant > Velocity & Monitoring; docs/CONTRACT.md 8.9 and 13.2),
 * stored in `merchant_risk_settings` (one document per merchant, none = no rules, limits off):
 *  - monitoringRules: IP whitelist, blocked emails / phones / UPI IDs / email domains, allowed
 *    currencies;
 *  - velocityLimits: an on/off switch, period totals (daily to yearly, Asia/Kolkata windows) and
 *    per-transaction limits by method, each `{ threshold, limit }` in minor units (0 = none).
 * Payment creation enforces them before routing (src/modules/payment/riskControls.js).
 */

const LOCK_WAIT_MS = 5000;

/** @private 404 MERCHANT_NOT_FOUND */
function merchantNotFound(merchantId) {
	return fail(HttpStatus.NOT_FOUND, 'Merchant not found', ErrorCodes.MERCHANT_NOT_FOUND, {
		resource: 'Merchant',
		id: merchantId,
	});
}

/**
 * The public shape of stored monitoring rules (empty lists for whatever is missing).
 * @param {object|null|undefined} stored MerchantRiskSettings.monitoringRules
 */
function normalizeMonitoringRules(stored) {
	const rules = {};
	for (const name of MonitoringRuleLists) rules[name] = Array.isArray(stored?.[name]) ? [...stored[name]] : [];
	rules.whitelistIps = rules.whitelistIps.map((entry) => ({
		value: entry.value,
		rangeEnd: entry.rangeEnd ?? null,
		active: entry.active !== false,
	}));
	return rules;
}

/** @private { threshold, limit } with 0 for whatever is missing */
const thresholdLimit = (stored) => ({ threshold: stored?.threshold ?? 0, limit: stored?.limit ?? 0 });

/**
 * The public shape of stored velocity limits (off, every entry 0, when nothing is stored).
 * @param {object|null|undefined} stored MerchantRiskSettings.velocityLimits
 */
function normalizeVelocityLimits(stored) {
	return {
		active: stored?.active === true,
		currency: stored?.currency ?? null,
		periods: Object.fromEntries(VelocityPeriods.map((key) => [key, thresholdLimit(stored?.periods?.[key])])),
		perTransaction: Object.fromEntries(
			VelocityMethods.map((key) => [key, thresholdLimit(stored?.perTransaction?.[key])])
		),
	};
}

/**
 * The merchant's risk controls as payment creation uses them (read fresh, no cache).
 * @param {string} merchantId
 * @returns {Promise<{ monitoringRules: object, velocityLimits: object }>} the normalised shapes
 */
async function loadRiskSettings(merchantId) {
	const stored = await MerchantRiskSettings.findOne({ merchantId }).lean().exec();
	return {
		monitoringRules: normalizeMonitoringRules(stored?.monitoringRules),
		velocityLimits: normalizeVelocityLimits(stored?.velocityLimits),
	};
}

/**
 * What the merchant's payments in `currency` add up to in each period window containing `now`:
 * the sum of `amount` of payments in VelocityCountedStatuses created inside the window (refunds
 * do not reduce it; FAILED and CANCELLED payments do not count). One aggregation over the widest
 * window (index { merchantId, currency, createdAt }).
 * @param {string} merchantId
 * @param {string} currency
 * @param {Date} [now]
 * @returns {Promise<Record<string, { used: number, windowStart: Date, windowEnd: Date }>>} by period
 */
async function periodUsage(merchantId, currency, now = new Date()) {
	const windows = periodWindows(now);
	const starts = VelocityPeriods.map((period) => windows[period].start.getTime());
	const ends = VelocityPeriods.map((period) => windows[period].end.getTime());
	const group = { _id: null };
	for (const period of VelocityPeriods) {
		const { start, end } = windows[period];
		group[period] = {
			$sum: {
				$cond: [{ $and: [{ $gte: ['$createdAt', start] }, { $lt: ['$createdAt', end] }] }, '$amount', 0],
			},
		};
	}
	const [row] = await Payment.aggregate([
		{
			$match: {
				merchantId,
				currency,
				createdAt: { $gte: new Date(Math.min(...starts)), $lt: new Date(Math.max(...ends)) },
				status: { $in: [...VelocityCountedStatuses] },
			},
		},
		{ $group: group },
	]).exec();
	return Object.fromEntries(
		VelocityPeriods.map((period) => [
			period,
			{ used: row?.[period] ?? 0, windowStart: windows[period].start, windowEnd: windows[period].end },
		])
	);
}

/**
 * GET /core/merchants/:merchantId/monitoring-rules
 * @param {string} merchantId
 */
async function getMonitoringRules(merchantId) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	const stored = await MerchantRiskSettings.findOne({ merchantId }).lean().exec();
	return ok({
		monitoringRules: normalizeMonitoringRules(stored?.monitoringRules),
		updatedAt: stored?.monitoringRules?.updatedAt ?? null,
	});
}

/** @private the response of GET / PUT velocity-limits */
async function velocityLimitsView(merchantId, stored) {
	const velocityLimits = normalizeVelocityLimits(stored?.velocityLimits);
	// Never saved: the currency a save would set (the merchant's default currency).
	if (!velocityLimits.currency) velocityLimits.currency = (await getMerchantSettings(merchantId)).defaultCurrency;
	const usage = await periodUsage(merchantId, velocityLimits.currency);
	return {
		velocityLimits,
		usage: Object.fromEntries(
			VelocityPeriods.map((period) => [
				period,
				{
					used: usage[period].used,
					limit: velocityLimits.periods[period].limit,
					threshold: velocityLimits.periods[period].threshold,
					windowStart: usage[period].windowStart,
					windowEnd: usage[period].windowEnd,
				},
			])
		),
		timezone: VELOCITY_TIMEZONE,
		updatedAt: stored?.velocityLimits?.updatedAt ?? null,
	};
}

/**
 * GET /core/merchants/:merchantId/velocity-limits
 * @param {string} merchantId
 */
async function getVelocityLimits(merchantId) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	const stored = await MerchantRiskSettings.findOne({ merchantId }).lean().exec();
	return ok(await velocityLimitsView(merchantId, stored));
}

/**
 * @private Writes one half of the document (upsert) with its activity entry, under the merchant's
 * risk settings lock. Returns the document as it is afterwards.
 */
async function saveSection(merchant, section, value, activity, ctx) {
	const merchantId = merchant._id;
	return lockManager.withLock(
		lockKey.merchantRiskSettings(merchantId),
		() =>
			withTransaction(async (session) => {
				const before = await MerchantRiskSettings.findOne({ merchantId }).session(session).lean().exec();
				const after = await MerchantRiskSettings.findOneAndUpdate(
					{ merchantId },
					{ $set: { [section]: value } },
					{ upsert: true, returnDocument: 'after', session, setDefaultsOnInsert: true }
				)
					.lean()
					.exec();
				await recordActivity({
					ctx,
					session,
					action: activity.action,
					resourceType: ActivityResourceTypes.MERCHANT_RISK_SETTINGS,
					resourceId: after._id,
					merchantId,
					description: `${activity.label} of "${merchant.name}" saved`,
					changes: { before: activity.normalize(before?.[section]), after: activity.normalize(after[section]) },
				});
				return after;
			}),
		{ waitMs: LOCK_WAIT_MS }
	);
}

/**
 * PUT /core/merchants/:merchantId/monitoring-rules - replaces the whole rules object.
 * @param {string} merchantId
 * @param {{ monitoringRules: object }} input validated body (validateReplaceMonitoringRules)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function replaceMonitoringRules(merchantId, input, ctx) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	const value = {
		...normalizeMonitoringRules(input.monitoringRules),
		updatedAt: new Date(),
		updatedBy: ctx.actor?.id ?? null,
	};
	const after = await saveSection(
		merchant,
		'monitoringRules',
		value,
		{
			action: ActivityActions.MERCHANT_MONITORING_RULES_UPDATED,
			label: 'Monitoring rules',
			normalize: normalizeMonitoringRules,
		},
		ctx
	);
	return ok(
		{ monitoringRules: normalizeMonitoringRules(after.monitoringRules), updatedAt: after.monitoringRules.updatedAt },
		'Monitoring rules saved'
	);
}

/**
 * PUT /core/merchants/:merchantId/velocity-limits - replaces the whole limits object. `currency`
 * is set to the merchant's defaultCurrency now.
 * @param {string} merchantId
 * @param {{ velocityLimits: object }} input validated body (validateReplaceVelocityLimits)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function replaceVelocityLimits(merchantId, input, ctx) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	const settings = await getMerchantSettings(merchantId);
	const value = {
		...normalizeVelocityLimits({ ...input.velocityLimits, currency: settings.defaultCurrency }),
		updatedAt: new Date(),
		updatedBy: ctx.actor?.id ?? null,
	};
	const after = await saveSection(
		merchant,
		'velocityLimits',
		value,
		{
			action: ActivityActions.MERCHANT_VELOCITY_LIMITS_UPDATED,
			label: 'Velocity limits',
			normalize: normalizeVelocityLimits,
		},
		ctx
	);
	return ok(await velocityLimitsView(merchantId, after), 'Velocity limits saved');
}

Object.assign(module.exports, {
	normalizeMonitoringRules,
	normalizeVelocityLimits,
	loadRiskSettings,
	periodUsage,
	getMonitoringRules,
	replaceMonitoringRules,
	getVelocityLimits,
	replaceVelocityLimits,
});
