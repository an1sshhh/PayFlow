const MerchantSettings = require('../../database/models/merchantSettings.js');
const RoutingRule = require('../../database/models/routingRule.js');
const AppLogger = require('../../shared/loggers/AppLogger.js');
const { RoutingStrategy } = require('../../types/routingStrategy.js');
const { StepStatus } = require('../../types/stepStatus.js');

/**
 * Brings routing data written before routing became manual (2026-12-20) to its shape; idempotent,
 * run at boot (docs/CONTRACT.md 12.2).
 *  1. Every routing rule gets `strategy: PRIORITY` and loses `weights`: its forced, preferred and
 *     blocked gateways stay, so a rule without a preferred list now follows the merchant's
 *     acquirer priority.
 *  2. The retired merchant settings `routing.defaultStrategy` and `routing.weights` are removed.
 * The fields left the schemas, so the raw collections are used.
 * @returns {Promise<{ rulesConverted: number, settingsCleaned: number }>}
 */
async function migrateManualRouting() {
	const rules = await RoutingRule.collection.updateMany(
		{ $or: [{ strategy: { $ne: RoutingStrategy.PRIORITY } }, { weights: { $exists: true } }] },
		{ $set: { strategy: RoutingStrategy.PRIORITY }, $unset: { weights: '' } }
	);
	const settings = await MerchantSettings.collection.updateMany(
		{ $or: [{ 'routing.defaultStrategy': { $exists: true } }, { 'routing.weights': { $exists: true } }] },
		{ $unset: { 'routing.defaultStrategy': '', 'routing.weights': '' } }
	);
	const result = { rulesConverted: rules.modifiedCount ?? 0, settingsCleaned: settings.modifiedCount ?? 0 };
	if (result.rulesConverted > 0 || result.settingsCleaned > 0) {
		AppLogger.info({ step: StepStatus.SERVER_STARTED }, { message: 'routing made manual', ...result });
	}
	return result;
}

module.exports = { migrateManualRouting };
