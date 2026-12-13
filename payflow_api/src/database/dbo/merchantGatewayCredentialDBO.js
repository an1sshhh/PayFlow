const { newId } = require('../../shared/utils/ids.js');
const { GatewayCredentialStatus } = require('../../types/gatewayCredentialStatus.js');
const MerchantGatewayCredential = require('../models/merchantGatewayCredential.js');

/**
 * Data access of `merchant_gateway_credentials` (one record per merchant and gateway, spec §8).
 * Records come back lean and WITHOUT `secret` unless `{ withSecret: true }` is passed: only the
 * code that decrypts credentials (the gateway credentials service) asks for it. Gateway codes are
 * matched in lower case, like the model stores them.
 */

const STATUSES = Object.freeze(Object.values(GatewayCredentialStatus));

function normalizeCode(gatewayCode) {
	return String(gatewayCode ?? '')
		.trim()
		.toLowerCase();
}

function filterFor(merchantId, gatewayCode) {
	return { merchantId, gatewayCode: normalizeCode(gatewayCode) };
}

/**
 * @param {string} merchantId
 * @param {string} gatewayCode
 * @param {{ session?: import('mongoose').ClientSession, withSecret?: boolean }} [options]
 * @returns {Promise<object|null>} lean record
 */
async function findOne(merchantId, gatewayCode, options = {}) {
	const query = MerchantGatewayCredential.findOne(filterFor(merchantId, gatewayCode)).session(options.session ?? null);
	if (options.withSecret) query.select('+secret');
	return query.lean().exec();
}

/**
 * @param {string} merchantId
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object[]>} lean records (no secret), by gateway code
 */
async function listByMerchant(merchantId, options = {}) {
	return MerchantGatewayCredential.find({ merchantId })
		.session(options.session ?? null)
		.sort({ gatewayCode: 1 })
		.lean()
		.exec();
}

/**
 * Creates or replaces the credentials of (merchant, gateway). Fields left undefined in `doc` keep
 * their stored value; a new record starts ACTIVE unless `doc.status` says otherwise.
 *
 * @param {string} merchantId
 * @param {string} gatewayCode
 * @param {{ secret: object, publicValues?: object, hints?: object, status?: string,
 *           verifiedAt?: Date|null, updatedBy?: string|null }} doc `secret` = a sealed box (secretBox.seal)
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object>} lean record after the write (no secret)
 */
async function upsert(merchantId, gatewayCode, doc, options = {}) {
	if (!doc || typeof doc.secret !== 'object' || doc.secret === null) {
		throw new TypeError('merchantGatewayCredentialDBO.upsert expects a sealed secret');
	}
	if (doc.status !== undefined && !STATUSES.includes(doc.status)) {
		throw new TypeError(`merchantGatewayCredentialDBO.upsert: unknown status "${doc.status}"`);
	}
	const set = {};
	for (const field of ['publicValues', 'secret', 'hints', 'status', 'verifiedAt', 'updatedBy']) {
		if (doc[field] !== undefined) set[field] = doc[field];
	}
	const setOnInsert = { _id: newId('merchantGatewayCredential') };
	if (set.status === undefined) setOnInsert.status = GatewayCredentialStatus.ACTIVE;

	const write = () =>
		MerchantGatewayCredential.findOneAndUpdate(
			filterFor(merchantId, gatewayCode),
			{ $set: set, $setOnInsert: setOnInsert },
			{ upsert: true, returnDocument: 'after', runValidators: true, session: options.session ?? null }
		)
			.lean()
			.exec();
	try {
		return await write();
	} catch (error) {
		// Two first saves raced: the other one inserted, so this one is now a plain update.
		if (error?.code !== 11000 || options.session) throw error;
		return write();
	}
}

/**
 * @param {string} merchantId
 * @param {string} gatewayCode
 * @param {string} status GatewayCredentialStatus
 * @param {{ session?: import('mongoose').ClientSession, updatedBy?: string|null }} [options]
 * @returns {Promise<object|null>} lean record after the write (no secret); null when there is none
 */
async function setStatus(merchantId, gatewayCode, status, options = {}) {
	if (!STATUSES.includes(status)) {
		throw new TypeError(`merchantGatewayCredentialDBO.setStatus: unknown status "${status}"`);
	}
	const set = { status };
	if (options.updatedBy !== undefined) set.updatedBy = options.updatedBy;
	return MerchantGatewayCredential.findOneAndUpdate(
		filterFor(merchantId, gatewayCode),
		{ $set: set },
		{ returnDocument: 'after', session: options.session ?? null }
	)
		.lean()
		.exec();
}

/**
 * @param {string} merchantId
 * @param {string} gatewayCode
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<boolean>} true when a record was deleted
 */
async function remove(merchantId, gatewayCode, options = {}) {
	const result = await MerchantGatewayCredential.deleteOne(filterFor(merchantId, gatewayCode), {
		session: options.session ?? null,
	});
	return result.deletedCount > 0;
}

/**
 * Merchants with ACTIVE credentials for a gateway, most recently verified first (health probe,
 * reconciliation sync).
 * @param {string} gatewayCode
 * @returns {Promise<{ merchantId: string, updatedAt: Date, verifiedAt: Date|null }[]>}
 */
async function listActiveByGateway(gatewayCode) {
	const records = await MerchantGatewayCredential.find({
		gatewayCode: normalizeCode(gatewayCode),
		status: GatewayCredentialStatus.ACTIVE,
	})
		.select({ _id: 0, merchantId: 1, updatedAt: 1, verifiedAt: 1 })
		.sort({ verifiedAt: -1, updatedAt: -1, merchantId: 1 })
		.lean()
		.exec();
	return records.map(({ merchantId, updatedAt, verifiedAt }) => ({
		merchantId,
		updatedAt,
		verifiedAt: verifiedAt ?? null,
	}));
}

/**
 * @returns {Promise<Record<string, number>>} number of merchants with ACTIVE credentials, per
 *          gateway code (gateways without any are absent)
 */
async function countActiveByGateway() {
	const rows = await MerchantGatewayCredential.aggregate([
		{ $match: { status: GatewayCredentialStatus.ACTIVE } },
		{ $group: { _id: '$gatewayCode', count: { $sum: 1 } } },
	]);
	return Object.fromEntries(rows.map((row) => [row._id, row.count]));
}

module.exports = {
	findOne,
	listByMerchant,
	upsert,
	setStatus,
	remove,
	listActiveByGateway,
	countActiveByGateway,
};
