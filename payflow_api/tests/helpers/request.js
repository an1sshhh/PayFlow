const request = require('supertest');

const { signAccessToken } = require('../../src/shared/utils/jwt.js');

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

/** @returns {string} `Bearer <access token>` for the user */
function bearer(user) {
	return `Bearer ${signAccessToken(user)}`;
}

module.exports = { api, asUser, asMerchant, bearer, getApp };
