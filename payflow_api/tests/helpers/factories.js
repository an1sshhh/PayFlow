const { ensureDefaultGateways } = require('../../src/database/dbo/gatewayDBO.js');
const ApiKey = require('../../src/database/models/apiKey.js');
const Gateway = require('../../src/database/models/gateway.js');
const Merchant = require('../../src/database/models/merchant.js');
const MerchantSettings = require('../../src/database/models/merchantSettings.js');
const Payment = require('../../src/database/models/payment.js');
const User = require('../../src/database/models/user.js');
const { generateApiKey, hashPassword } = require('../../src/shared/utils/crypto.js');
const { randomString } = require('../../src/shared/utils/ids.js');
const { PaymentStatus } = require('../../src/types/paymentStatus.js');
const { ActorType, ApiKeyStatus, Roles } = require('../../src/types/roles.js');
const { insertSimulatedGatewayRows } = require('../fixtures/simulatedGateway/index.js');

/** Password of every user made by createUser() unless one is given. */
const DEFAULT_PASSWORD = 'Test@12345';

const unique = () => randomString(8).toLowerCase();

/**
 * @param {object} [overrides] any Merchant field; `settings` = partial MerchantSettings
 * @returns {Promise<object>} the merchant (plain object, `_id` is the merchant id) with `settings`
 */
async function createMerchant(overrides = {}) {
	const { settings: settingsOverrides = {}, ...merchantOverrides } = overrides;
	const suffix = unique();
	const merchant = await Merchant.create({
		name: `Test Store ${suffix}`,
		slug: `test-store-${suffix}`,
		contactEmail: `owner-${suffix}@example.test`,
		...merchantOverrides,
	});
	const settings = await MerchantSettings.create({ merchantId: merchant._id, ...settingsOverrides });
	return { ...merchant.toObject(), settings: settings.toObject() };
}

/**
 * @param {object} [overrides] any User field; `password` (plain) instead of passwordHash;
 *        `merchantId` is required for every role except admin
 * @returns {Promise<object>} the user (plain object) plus `password` (plain text)
 */
async function createUser(overrides = {}) {
	const { password = DEFAULT_PASSWORD, ...userOverrides } = overrides;
	const role = userOverrides.role ?? Roles.OWNER;
	if (role !== Roles.ADMIN && !userOverrides.merchantId) {
		throw new Error('createUser: merchantId is required for non-admin users');
	}
	const suffix = unique();
	const user = await User.create({
		email: `${role}-${suffix}@example.test`,
		name: `Test ${role}`,
		role,
		merchantId: role === Roles.ADMIN ? null : userOverrides.merchantId,
		passwordHash: await hashPassword(password),
		...userOverrides,
	});
	const plain = user.toObject();
	delete plain.passwordHash;
	return { ...plain, password };
}

/** @returns {Promise<object>} a platform admin user */
async function createAdmin(overrides = {}) {
	return createUser({ ...overrides, role: Roles.ADMIN, merchantId: null });
}

/**
 * @param {string} merchantId
 * @param {object} [overrides] any ApiKey field (status, expiresAt ...)
 * @returns {Promise<{ apiKey: object, secret: string }>} the stored key and its plain secret
 */
async function createApiKey(merchantId, overrides = {}) {
	const generated = generateApiKey();
	const apiKey = await ApiKey.create({
		merchantId,
		name: 'Test key',
		keyHash: generated.keyHash,
		prefix: generated.prefix,
		last4: generated.last4,
		status: ApiKeyStatus.ACTIVE,
		...overrides,
	});
	const plain = apiKey.toObject();
	delete plain.keyHash;
	return { apiKey: plain, secret: generated.secret };
}

/**
 * Inserts the gateway rows of the three simulated gateways of the test fixture (idempotent) and
 * applies per-gateway overrides (raw `$set`, so fixture-only `simulator.*` paths work):
 *   await createGateways({ sim_alpha: { enabled: false }, sim_charlie: { 'simulator.forcedDown': true } });
 * The clients are registered separately: registerSimulatedGateways() or installFakeGateways().
 * The Razorpay row is NOT inserted (createRazorpayGateway() does that).
 * @param {Record<string, object>} [overridesByCode] `$set` payload per gateway code
 * @returns {Promise<Record<string, object>>} gateways (lean) by code
 */
async function createGateways(overridesByCode = {}) {
	await insertSimulatedGatewayRows(overridesByCode);
	const gateways = await Gateway.find({}).lean();
	return Object.fromEntries(gateways.map((gateway) => [gateway.code, gateway]));
}

/**
 * Inserts the production gateway row(s) - Razorpay - as the API does at boot.
 * @param {object} [set] `$set` overrides of the razorpay row
 * @returns {Promise<object>} the razorpay gateway (lean)
 */
async function createRazorpayGateway(set = {}) {
	await ensureDefaultGateways();
	if (Object.keys(set).length > 0) await Gateway.updateOne({ code: 'razorpay' }, { $set: set });
	return Gateway.findOne({ code: 'razorpay' }).lean();
}

/**
 * One merchant with an owner, a developer, an analyst and an API key - the usual starting point.
 * @returns {Promise<{ merchant: object, owner: object, developer: object, analyst: object,
 *           apiKey: object, apiKeySecret: string }>}
 */
async function createMerchantWithTeam(overrides = {}) {
	const merchant = await createMerchant(overrides);
	const [owner, developer, analyst, key] = await Promise.all([
		createUser({ merchantId: merchant._id, role: Roles.OWNER }),
		createUser({ merchantId: merchant._id, role: Roles.DEVELOPER }),
		createUser({ merchantId: merchant._id, role: Roles.ANALYST }),
		createApiKey(merchant._id),
	]);
	return { merchant, owner, developer, analyst, apiKey: key.apiKey, apiKeySecret: key.secret };
}

/**
 * Inserts a Payment document directly (no gateway call, no ledger posting) - for tests that need
 * a payment in a given state. Defaults: INR 5,000.00 card payment, CAPTURED on sim_bravo.
 * @param {string} merchantId
 * @param {object} [overrides] any Payment field
 * @returns {Promise<object>} the payment (plain object)
 */
async function createPayment(merchantId, overrides = {}) {
	const amount = overrides.amount ?? 500000;
	const status = overrides.status ?? PaymentStatus.CAPTURED;
	const captured = [PaymentStatus.CAPTURED, PaymentStatus.PARTIALLY_REFUNDED, PaymentStatus.REFUNDED].includes(status);
	const authorized = captured || status === PaymentStatus.AUTHORIZED;
	const now = new Date();
	const payment = await Payment.create({
		merchantId,
		amount,
		currency: 'INR',
		method: 'card',
		status,
		amountAuthorized: authorized ? amount : 0,
		amountCaptured: captured ? amount : 0,
		gatewayCode: 'sim_bravo',
		gatewayRef: authorized ? `simb_${randomString(18)}` : null,
		authorizedAt: authorized ? now : null,
		capturedAt: captured ? now : null,
		createdBy: { type: ActorType.SYSTEM, id: 'test' },
		...overrides,
	});
	return payment.toObject();
}

module.exports = {
	DEFAULT_PASSWORD,
	createMerchant,
	createUser,
	createAdmin,
	createApiKey,
	createGateways,
	createRazorpayGateway,
	createMerchantWithTeam,
	createPayment,
};
