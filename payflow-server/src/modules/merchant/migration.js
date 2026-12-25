const MerchantSettings = require('../../database/models/merchantSettings.js');
const AppLogger = require('../../shared/loggers/AppLogger.js');
const { StepStatus } = require('../../types/stepStatus.js');

/**
 * Renames the stored merchant setting `allowPayin` to `paymentsEnabled`, keeping its value: a
 * merchant whose payments were turned off stays off. Idempotent, run at boot before the server
 * takes requests (docs/CONTRACT.md 12.2). The old field left the schema, so the raw collection is
 * used. Where both exist, the old one was written last (by an earlier release): $rename lets it win.
 * @returns {Promise<{ settingsRenamed: number }>}
 */
async function migratePaymentsEnabled() {
	const settings = await MerchantSettings.collection.updateMany(
		{ allowPayin: { $exists: true } },
		{ $rename: { allowPayin: 'paymentsEnabled' } }
	);
	const result = { settingsRenamed: settings.modifiedCount ?? 0 };
	if (result.settingsRenamed > 0) {
		AppLogger.info(
			{ step: StepStatus.SERVER_STARTED },
			{ message: 'allowPayin renamed to paymentsEnabled', ...result }
		);
	}
	return result;
}

module.exports = { migratePaymentsEnabled };
