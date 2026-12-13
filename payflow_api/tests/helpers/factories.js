const { ensureDefaultGateways } = require('../../src/database/dbo/gatewayDBO.js');
const ApiKey = require('../../src/database/models/apiKey.js');
const Gateway = require('../../src/database/models/gateway.js');
const Merchant = require('../../src/database/models/merchant.js');
const MerchantSettings = require('../../src/database/models/merchantSettings.js');
const Payment = require('../../src/database/models/payment.js');
const User = require('../../src/database/models/user.js');
const { systemContext } = require('../../src/shared/utils/context.js');
const { generateApiKey, hashPassword } = require('../../src/shared/utils/crypto.js');
const { randomString } = require('../../src/shared/utils/ids.js');
const { PaymentStatus } = require('../../src/types/paymentStatus.js');
const { ActorType, ApiKeyStatus, Roles, isStaffRole } = require('../../src/types/roles.js');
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
 *        `role` defaults to merchant;
 *        `merchantId` is required unless the role is staff (super_admin / admin)
 * @returns {Promise<object>} the user (plain object) plus `password` (plain text)
 */
async function createUser(overrides = {}) {
	const { password = DEFAULT_PASSWORD, ...userOverrides } = overrides;
	const role = userOverrides.role ?? Roles.MERCHANT;
	const staff = isStaffRole(role);
	if (!staff && !userOverrides.merchantId) {
		throw new Error('createUser: merchantId is required for merchant users');
	}
	const suffix = unique();
	const user = await User.create({
		email: `${role}-${suffix}@example.test`,
		name: `Test ${role}`,
		role,
		merchantId: staff ? null : userOverrides.merchantId,
		passwordHash: await hashPassword(password),
		...userOverrides,
	});
	const plain = user.toObject();
	delete plain.passwordHash;
	return { ...plain, password };
}

/** @returns {Promise<object>} an admin (staff) user */
async function createAdmin(overrides = {}) {
	return createUser({ ...overrides, role: Roles.ADMIN, merchantId: null });
}

/** @returns {Promise<object>} a super admin (staff) user */
async function createSuperAdmin(overrides = {}) {
	return createUser({ ...overrides, role: Roles.SUPER_ADMIN, merchantId: null });
}

/**
 * Inserts a merchant secret directly (as provisionMerchant would). A merchant may have only one
 * ACTIVE key (unique partial index): give another merchant, or `status: 'REVOKED'`, for a second.
 * @param {string} merchantId
 * @param {object} [overrides] any ApiKey field (status, expiresAt ...)
 * @returns {Promise<{ apiKey: object, secret: string }>} the stored key and its plain secret
 */
async function createApiKey(merchantId, overrides = {}) {
	const generated = generateApiKey();
	const apiKey = await ApiKey.create({
		merchantId,
		name: 'Merchant secret',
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
 * One merchant with two merchant users and its merchant secret - the usual starting point.
 * Merchant API calls: asMerchant(team.merchant._id, team.apiKeySecret).
 * @returns {Promise<{ merchant: object, user: object, user2: object, apiKey: object, apiKeySecret: string }>}
 */
async function createMerchantWithTeam(overrides = {}) {
	const merchant = await createMerchant(overrides);
	const [user, user2, key] = await Promise.all([
		createUser({ merchantId: merchant._id, role: Roles.MERCHANT }),
		createUser({ merchantId: merchant._id, role: Roles.MERCHANT }),
		createApiKey(merchant._id),
	]);
	return { merchant, user, user2, apiKey: key.apiKey, apiKeySecret: key.secret };
}

/**
 * Stores ACTIVE Razorpay credentials for a merchant through the gateway credentials service,
 * without calling Razorpay (`verify: false`, as the seed does; verifiedAt stays null). Defaults:
 * the Razorpay mock's own account (MOCK_CREDENTIALS), so a client on registerRazorpayMock()'s mock
 * accepts them. Give each merchant its own keyId / keySecret to tell their calls apart.
 * @param {string} merchantId
 * @param {{ keyId?: string, keySecret?: string, webhookSecret?: string }} [overrides]
 * @returns {Promise<{ keyId: string, keySecret: string, webhookSecret: string }>} the plain values stored
 */
async function createGatewayCredentials(merchantId, overrides = {}) {
	// Loading the app registers the gateway clients the service looks the code up in.
	require('../../src/app.js');
	const { saveGatewayCredentials } = require('../../src/modules/merchant/gatewayCredentials.js');
	const { MOCK_CREDENTIALS } = require('../fixtures/razorpayMock/index.js');
	const values = {
		keyId: overrides.keyId ?? MOCK_CREDENTIALS.keyId,
		keySecret: overrides.keySecret ?? MOCK_CREDENTIALS.keySecret,
		webhookSecret: overrides.webhookSecret ?? MOCK_CREDENTIALS.webhookSecret,
	};
	const result = await saveGatewayCredentials(
		merchantId,
		'razorpay',
		{ ...values },
		systemContext('factory', 'tests.createGatewayCredentials'),
		{ verify: false }
	);
	if (!result.success) throw new Error(`createGatewayCredentials: ${result.code} ${result.message}`);
	return values;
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
	createSuperAdmin,
	createApiKey,
	createGateways,
	createRazorpayGateway,
	createMerchantWithTeam,
	createGatewayCredentials,
	createPayment,
};
