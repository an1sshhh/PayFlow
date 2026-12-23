const { canonicalJson, sha256Hex } = require('../../../shared/utils/crypto.js');

/**
 * Non-secret fingerprint of an acquirer account: a short hash of the gateway code and the account's
 * PUBLIC credential values (Razorpay: the key id). The same account keeps its fingerprint when its
 * secrets rotate; another account (another key id) gets another one. Stored on payments and
 * refunds (`acquirerAccount.fingerprint`) to tell which account they were made with.
 * @param {string} gatewayCode
 * @param {Record<string, unknown>} [publicValues]
 * @returns {string} e.g. 'fp_3b1f0c9a2d4e5f60'
 */
function accountFingerprint(gatewayCode, publicValues = {}) {
	const code = String(gatewayCode ?? '')
		.trim()
		.toLowerCase();
	return `fp_${sha256Hex(`${code}|${canonicalJson(publicValues ?? {})}`).slice(0, 16)}`;
}

module.exports = { accountFingerprint };
