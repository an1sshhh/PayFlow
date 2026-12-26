const { canonicalJson, sha256Hex } = require('../../../shared/utils/crypto.js');

/**
 * Non-secret fingerprint of an acquirer account: a short hash of the gateway code and the account's
 * identity values (IGatewayClient.accountIdentity; Razorpay: the key id). The same account keeps its fingerprint when its
 * secrets rotate; another account (another key id) gets another one. Stored on payments and
 * refunds (`acquirerAccount.fingerprint`) to tell which account they were made with.
 * @param {string} gatewayCode
 * @param {Record<string, unknown>} [identity]
 * @returns {string} e.g. 'fp_3b1f0c9a2d4e5f60'
 */
function accountFingerprint(gatewayCode, identity = {}) {
	const code = String(gatewayCode ?? '')
		.trim()
		.toLowerCase();
	return `fp_${sha256Hex(`${code}|${canonicalJson(identity ?? {})}`).slice(0, 16)}`;
}

/**
 * The fingerprint of the account a merchant's stored public credential values belong to.
 * @param {import('./IGatewayClient')} client the registered client of the gateway
 * @param {Record<string, string>} [publicValues]
 * @returns {string}
 */
function accountFingerprintOf(client, publicValues) {
	return accountFingerprint(client.code, client.constructor.accountIdentity({ ...publicValues }));
}

module.exports = { accountFingerprint, accountFingerprintOf };
