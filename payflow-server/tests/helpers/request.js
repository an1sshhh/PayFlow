const request = require('supertest');

const Payment = require('../../src/database/models/payment.js');
const Refund = require('../../src/database/models/refund.js');
const { signAccessToken } = require('../../src/shared/utils/jwt.js');
const { toPublic } = require('../../src/shared/utils/serialize.js');

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** The Express app (required lazily so a test can set things up before the app is loaded). */
function getApp() {
	return require('../../src/app.js');
}

/** A supertest client whose every request carries `headers`. */
function withHeaders(headers) {
	const client = {};
	for (const method of METHODS) {
		client[method] = (url) => request(getApp())[method](url).set(headers);
	}
	return client;
}

/**
 * Unauthenticated supertest client: `await api().get('/health')`.
 * @returns {import('supertest').Agent}
 */
function api() {
	return request(getApp());
}

/**
 * Panel caller: requests carry a valid access JWT of `user` (as made by the factories).
 *
 *   const res = await asUser(team.user).get('/core/payments');
 *   const res = await asUser(admin, { merchantId: merchant._id }).post('/core/routing/rules').send({...});
 *
 * @param {{ _id: string, role: 'super_admin'|'admin'|'merchant', merchantId: string|null, tokenVersion?: number }} user
 * @param {{ merchantId?: string, headers?: object }} [options] merchantId: sent as X-Merchant-Id
 *        (how staff select a merchant)
 */
function asUser(user, options = {}) {
	const headers = { Authorization: `Bearer ${signAccessToken(user)}`, ...(options.headers || {}) };
	if (options.merchantId) headers['X-Merchant-Id'] = options.merchantId;
	return withHeaders(headers);
}

/**
 * Merchant server caller: requests carry the merchant's MID and secret in X-Merchant-Id and
 * X-Merchant-Secret.
 *
 *   const res = await asMerchant(team.merchant._id, team.apiKeySecret).post('/api/v1/payments').send({...});
 *
 * @param {string} merchantId the MID (`mer_...`)
 * @param {string} secret plain merchant secret (from createApiKey / createMerchantWithTeam)
 * @param {{ headers?: object }} [options]
 */
function asMerchant(merchantId, secret, options = {}) {
	return withHeaders({ 'X-Merchant-Id': merchantId, 'X-Merchant-Secret': secret, ...(options.headers || {}) });
}

/**
 * asMerchant() for tests of the stored result. Create payment, get payment and create refund
 * answer with VePay's flat bodies; here `res.body` of those three is replaced by
 * `{ status, message, data: <the stored Payment / Refund>, error: null }` and the real body is in
 * `res.wire`. The HTTP status is untouched. Tests of the wire format use asMerchant().
 */
function asMerchantStored(merchantId, secret, options) {
	const client = asMerchant(merchantId, secret, options);
	const wrapped = {};
	for (const method of METHODS) {
		wrapped[method] = (url) => {
			const pending = client[method](url);
			const originalThen = pending.then.bind(pending);
			pending.then = (resolve, reject) => originalThen(withStoredResource).then(resolve, reject);
			return pending;
		};
	}
	return wrapped;
}

async function withStoredResource(res) {
	const wire = res.body;
	let stored = null;
	if (wire?.txn_detail) stored = await Refund.findById(wire.id).lean();
	else if (wire?.transaction_id ?? wire?.transactionId) {
		stored = await Payment.findById(wire.transaction_id ?? wire.transactionId).lean();
	}
	if (!stored) return res;
	res.wire = wire;
	res.body = {
		status: true,
		message: wire.message,
		data: JSON.parse(JSON.stringify(toPublic(stored))),
		error: null,
	};
	return res;
}

/** @returns {string} `Bearer <access token>` for the user */
function bearer(user) {
	return `Bearer ${signAccessToken(user)}`;
}

module.exports = { api, asUser, asMerchant, asMerchantStored, bearer, getApp };
