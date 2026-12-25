const { ensureDefaultGateways } = require('../../src/database/dbo/gatewayDBO.js');
const credentialDBO = require('../../src/database/dbo/merchantGatewayCredentialDBO.js');
const ApiKey = require('../../src/database/models/apiKey.js');
const Gateway = require('../../src/database/models/gateway.js');
const Merchant = require('../../src/database/models/merchant.js');
const MerchantSettings = require('../../src/database/models/merchantSettings.js');
const Payment = require('../../src/database/models/payment.js');
const PaymentMethod = require('../../src/database/models/paymentMethod.js');
const User = require('../../src/database/models/user.js');
const { generateApiKey, hashPassword } = require('../../src/shared/utils/crypto.js');
const { randomString } = require('../../src/shared/utils/ids.js');
const { sealMerchantSecret } = require('../../src/shared/utils/merchantSecretBox.js');
const { credentialAad, seal } = require('../../src/shared/utils/secretBox.js');
const { GatewayCredentialStatus } = require('../../src/types/gatewayCredentialStatus.js');
const { PaymentStatus } = require('../../src/types/paymentStatus.js');
const { ActorType, ApiKeyStatus, Roles, isStaffRole } = require('../../src/types/roles.js');
const { MOCK_CREDENTIALS } = require('../fixtures/razorpayMock/index.js');
const { insertSimulatedGatewayRows } = require('../fixtures/simulatedGateway/index.js');

/** Password of every user made by createUser() unless one is given. */
const DEFAULT_PASSWORD = 'Test@12345';

const unique = () => randomString(8).toLowerCase();

/**
 * The acquirer list every merchant made by createMerchant() gets unless `acquirers` is given:
 * ACTIVE, verified entries for the three simulated gateways (in their platform priority order)
 * and Razorpay (the Razorpay mock's account). Routing only uses a merchant's acquirer entries.
 */
const DEFAULT_TEST_ACQUIRERS = Object.freeze([
	{ gatewayCode: 'sim_bravo', priority: 1 },
	{ gatewayCode: 'sim_charlie', priority: 2 },
	{ gatewayCode: 'sim_alpha', priority: 3 },
	{ gatewayCode: 'razorpay', priority: 4 },
]);

/**
 * @param {object} [overrides] any Merchant field; `settings` = partial MerchantSettings;
 *        `acquirers` = the acquirer entries to create (createAcquirer() overrides plus
 *        `gatewayCode`), default DEFAULT_TEST_ACQUIRERS; `[]` = none
 * @returns {Promise<object>} the merchant (plain object, `_id` is the merchant id) with `settings`
 */
async function createMerchant(overrides = {}) {
	const { settings: settingsOverrides = {}, acquirers = DEFAULT_TEST_ACQUIRERS, ...merchantOverrides } = overrides;
	const suffix = unique();
	const merchant = await Merchant.create({
		name: `Test Store ${suffix}`,
		slug: `test-store-${suffix}`,
		contactEmail: `owner-${suffix}@example.test`,
		...merchantOverrides,
	});
	const settings = await MerchantSettings.create({ merchantId: merchant._id, ...settingsOverrides });
	for (const { gatewayCode, ...entry } of acquirers) await createAcquirer(merchant._id, gatewayCode, entry);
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
 * @param {object} [overrides] any ApiKey field (status, expiresAt ...); `sealedSecret: null` = issued
 *        before encrypted copies were stored
 * @returns {Promise<{ apiKey: object, secret: string }>} the stored key and its plain secret
 */
async function createApiKey(merchantId, overrides = {}) {
	const generated = generateApiKey();
	const apiKey = await ApiKey.create({
		merchantId,
		name: 'Merchant secret',
		keyHash: generated.keyHash,
		sealedSecret: sealMerchantSecret(merchantId, generated.secret),
		prefix: generated.prefix,
		last4: generated.last4,
		status: ApiKeyStatus.ACTIVE,
		...overrides,
	});
	const plain = apiKey.toObject();
	delete plain.keyHash;
	delete plain.sealedSecret;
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

const RAZORPAY_TEST_FIELDS = [
	{ key: 'keyId', label: 'Key ID', secret: false, required: true },
	{ key: 'keySecret', label: 'Key secret', secret: true, required: true },
];

/**
 * Inserts the production gateway row(s) - Razorpay - as the API does at boot, with the default
 * status codes and the default Razorpay status mapping (also as at boot).
 * @param {object} [set] `$set` overrides of the razorpay row
 * @param {{ statusMapping?: boolean }} [options] statusMapping false: leave status codes and
 *        mappings alone (tests of the status mapping that start from nothing)
 * @returns {Promise<object>} the razorpay gateway (lean)
 */
async function createRazorpayGateway(set = {}, options = {}) {
	await ensureDefaultGateways();
	if (options.statusMapping !== false) {
		// Loading the app registers the gateway clients whose default mappings are seeded.
		require('../../src/app.js');
		const { ensureDefaultStatusMappings } = require('../../src/modules/gateway/statusMappingDefaults.js');
		await ensureDefaultStatusMappings();
	}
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
 * Writes one acquirer entry of a merchant straight to the store (no gateway call, as the seed's
 * internal path): ACTIVE and verified unless told otherwise. Razorpay entries default to the
 * Razorpay mock's own account (MOCK_CREDENTIALS), so a client on registerRazorpayMock()'s mock
 * accepts them; other gateways default to no credentials.
 * @param {string} merchantId
 * @param {string} gatewayCode
 * @param {{ title?: string, priority?: number, status?: string, allowRefund?: boolean,
 *           sessionTimeout?: number, verifiedAt?: Date|null, publicValues?: object,
 *           secrets?: object }} [overrides]
 * @returns {Promise<object>} the stored entry (lean, no secret)
 */
async function createAcquirer(merchantId, gatewayCode, overrides = {}) {
	// Loaded lazily: the service pulls in the gateway registry.
	const { hintsOf } = require('../../src/modules/merchant/acquirers.js');
	const razorpay = gatewayCode === 'razorpay';
	const publicValues = overrides.publicValues ?? (razorpay ? { keyId: MOCK_CREDENTIALS.keyId } : {});
	const secrets = overrides.secrets ?? (razorpay ? { keySecret: MOCK_CREDENTIALS.keySecret } : {});
	return credentialDBO.upsert(merchantId, gatewayCode, {
		title: overrides.title ?? gatewayCode,
		priority: overrides.priority ?? 1,
		status: overrides.status ?? GatewayCredentialStatus.ACTIVE,
		allowRefund: overrides.allowRefund ?? true,
		sessionTimeout: overrides.sessionTimeout ?? 0,
		publicValues,
		secret: seal(secrets, credentialAad(merchantId, gatewayCode)),
		hints: hintsOf(secrets),
		verifiedAt: overrides.verifiedAt === undefined ? new Date() : overrides.verifiedAt,
		updatedBy: null,
	});
}

/**
 * Inserts the default payment-method masters (card networks, UPI apps, banks, wallets) as the API
 * does at boot. Idempotent.
 * @returns {Promise<number>} entries inserted
 */
async function createPaymentMethodMasters() {
	const { ensureDefaultPaymentMethods } = require('../../src/modules/paymentMethod/defaults.js');
	return ensureDefaultPaymentMethods();
}

/**
 * Inserts one payment-method master straight to the store.
 * @param {string} kind cards | upi | banks | wallets
 * @param {object} [overrides] any PaymentMethod field (code, name, active, cardType, popular)
 * @returns {Promise<object>} the stored entry (plain object, without logo)
 */
async function createPaymentMethodMaster(kind, overrides = {}) {
	const master = await PaymentMethod.create({
		kind,
		code: `T${unique().toUpperCase()}`,
		name: `Test ${kind} ${unique()}`,
		cardType: kind === 'cards' ? 'CREDIT' : null,
		...overrides,
	});
	const { logo: _logo, defaultKey: _defaultKey, ...plain } = master.toObject();
	return plain;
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
	RAZORPAY_TEST_FIELDS,
	createMerchantWithTeam,
	createAcquirer,
	DEFAULT_TEST_ACQUIRERS,
	createPayment,
	createPaymentMethodMasters,
	createPaymentMethodMaster,
};
