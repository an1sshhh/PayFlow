const { open, seal } = require('./secretBox.js');

/**
 * The encrypted copy of a merchant secret (ApiKey.sealedSecret), kept so staff can view it in the
 * panel. Authentication never uses it: that is the lookup by ApiKey.keyHash.
 *
 * The AAD binds a box to its merchant and to this purpose. The purpose comes first, where
 * credentialAad (secretBox.js) has the merchant id, so no gateway code can produce the same AAD
 * and neither kind of box opens as the other.
 */
const PURPOSE = 'merchant-secret';

function merchantSecretAad(merchantId) {
	if (typeof merchantId !== 'string' || merchantId === '') {
		throw new TypeError('merchantSecretAad expects a merchant id');
	}
	return `${PURPOSE}|${merchantId}`;
}

/**
 * @param {string} merchantId
 * @param {string} secret the plain merchant secret (`pf_sk_...`)
 * @returns {import('./secretBox').SecretBox}
 */
function sealMerchantSecret(merchantId, secret) {
	return seal({ secret }, merchantSecretAad(merchantId));
}

/**
 * @param {string} merchantId
 * @param {import('./secretBox').SecretBox} box
 * @returns {string} the plain merchant secret
 * @throws {Error} `credentials could not be decrypted` (see secretBox.open)
 */
function openMerchantSecret(merchantId, box) {
	return open(box, merchantSecretAad(merchantId)).secret;
}

module.exports = { sealMerchantSecret, openMerchantSecret };
