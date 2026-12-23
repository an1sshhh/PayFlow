const config = require('../../config.js');
const { MerchantStatus } = require('../../types/roles.js');
const { isDuplicateKeyError } = require('../index.js');
const Merchant = require('../models/merchant.js');
const MerchantSettings = require('../models/merchantSettings.js');

/**
 * @param {string} merchantId
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object|null>} lean merchant
 */
async function findMerchantById(merchantId, options = {}) {
	return Merchant.findById(merchantId)
		.session(options.session ?? null)
		.lean()
		.exec();
}

/** @returns {Promise<object|null>} the merchant when it exists and is ACTIVE */
async function findActiveMerchantById(merchantId, options = {}) {
	return Merchant.findOne({ _id: merchantId, status: MerchantStatus.ACTIVE })
		.session(options.session ?? null)
		.lean()
		.exec();
}

/**
 * The merchant's payment configuration. Every merchant has exactly one MerchantSettings
 * document; it is created with the defaults on first access, so callers always get one.
 *
 * @param {string} merchantId
 * @param {{ session?: import('mongoose').ClientSession }} [options] inside a transaction the
 *        document must already exist (creating a merchant creates its settings)
 * @returns {Promise<object>} lean MerchantSettings
 */
async function getMerchantSettings(merchantId, options = {}) {
	return withSettingsDefaults(await readOrCreateSettings(merchantId, options));
}

/**
 * Fills the settings fields added after a document was written (`permissions`, `contacts`): lean
 * reads skip Mongoose defaults and there is no backfill.
 * @param {object|null} settings lean MerchantSettings
 * @returns {object|null}
 */
function withSettingsDefaults(settings) {
	if (!settings) return settings;
	return {
		...settings,
		permissions: { allowRefund: true, allowStatusCheck: true, ...settings.permissions },
		contacts: settings.contacts ?? [],
	};
}

async function readOrCreateSettings(merchantId, options) {
	const session = options.session ?? null;
	const existing = await MerchantSettings.findOne({ merchantId }).session(session).lean().exec();
	if (existing) return existing;

	const defaults = { merchantId, pricing: { platformFeeBps: config.platform.defaultFeeBps, platformFeeFixed: 0 } };
	if (session) {
		const [created] = await MerchantSettings.create([defaults], { session });
		return created.toObject();
	}
	try {
		const created = await MerchantSettings.create(defaults);
		return created.toObject();
	} catch (error) {
		// Two requests raced to create the defaults: the unique index let one through.
		if (!isDuplicateKeyError(error)) throw error;
		return MerchantSettings.findOne({ merchantId }).lean().exec();
	}
}

module.exports = { findMerchantById, findActiveMerchantById, getMerchantSettings, withSettingsDefaults };
