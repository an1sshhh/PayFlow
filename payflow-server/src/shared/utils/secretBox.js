const crypto = require('crypto');

const config = require('../../config.js');

/**
 * Authenticated encryption of small secret objects (a merchant's acquirer credentials, its
 * API secret) for storage: AES-256-GCM with a random 12-byte IV and a 16-byte tag, under the master key
 * config.gatewayCredentials.key (GATEWAY_CREDENTIALS_KEY).
 *
 * The additional authenticated data (AAD) binds a box to where it belongs (merchantSecretBox.js has
 * its own for the API secret). For gateway credentials
 * it is `credentialAad(merchantId, gatewayCode)` = `${merchantId}|${gatewayCode}` (gateway code
 * trimmed, in lower case): a box copied onto another merchant or gateway does not open. Every seal
 * and open of gateway credentials builds its AAD with credentialAad, so the two never disagree.
 *
 * `open` fails with ONE error, `credentials could not be decrypted`, whatever went wrong (wrong
 * key, AAD, tag, IV, tampered data, unknown version, malformed box): the underlying crypto error
 * and the plaintext never reach a message or a log line. Neither does the key.
 */

const BOX_VERSION = 1; // version of the master key / format (rotation can add 2 later)
const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const DECRYPT_ERROR_MESSAGE = 'credentials could not be decrypted';

/**
 * @typedef {object} SecretBox
 * @property {number} v      BOX_VERSION
 * @property {string} iv     base64, 12 bytes
 * @property {string} tag    base64, 16 bytes (GCM authentication tag)
 * @property {string} data   base64 ciphertext of the JSON of the sealed object
 */

function isPlainObject(value) {
	if (value === null || typeof value !== 'object') return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function isNonEmptyString(value) {
	return typeof value === 'string' && value.length > 0;
}

/** Decodes a base64 field of a box; null when it is not a string. */
function decodeField(value) {
	return typeof value === 'string' ? Buffer.from(value, 'base64') : null;
}

/**
 * @param {Buffer} key 32 bytes
 * @returns {{ seal: Function, open: Function }} seal/open bound to this key
 */
function createSecretBox(key) {
	if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
		throw new Error(`secretBox key must be a ${KEY_BYTES}-byte Buffer`);
	}
	// Our own copy: a caller that later changes (or zeroes) its Buffer changes nothing here.
	const ownKey = Buffer.from(key);

	/**
	 * @param {object} plainObject a plain object of JSON values, e.g. { keySecret, clientToken }
	 * @param {string} aad where the box belongs, e.g. 'mer_A|razorpay'
	 * @returns {SecretBox}
	 */
	function seal(plainObject, aad) {
		if (!isPlainObject(plainObject)) throw new TypeError('secretBox.seal expects a plain object');
		if (!isNonEmptyString(aad)) throw new TypeError('secretBox.seal expects a non-empty aad string');

		const iv = crypto.randomBytes(IV_BYTES);
		const cipher = crypto.createCipheriv(ALGORITHM, ownKey, iv, { authTagLength: TAG_BYTES });
		cipher.setAAD(Buffer.from(aad, 'utf8'));
		const data = Buffer.concat([cipher.update(JSON.stringify(plainObject), 'utf8'), cipher.final()]);
		return {
			v: BOX_VERSION,
			iv: iv.toString('base64'),
			tag: cipher.getAuthTag().toString('base64'),
			data: data.toString('base64'),
		};
	}

	/**
	 * @param {SecretBox} box
	 * @param {string} aad the same aad the box was sealed with
	 * @returns {object} the sealed object
	 * @throws {Error} `credentials could not be decrypted` on any mismatch or malformed box
	 */
	function open(box, aad) {
		let plainObject;
		try {
			// Any object with the four fields: a lean record's box or a Mongoose subdocument.
			if (box === null || typeof box !== 'object' || box.v !== BOX_VERSION || !isNonEmptyString(aad)) {
				throw new Error('invalid');
			}
			const iv = decodeField(box.iv);
			const tag = decodeField(box.tag);
			const data = decodeField(box.data);
			if (!iv || iv.length !== IV_BYTES || !tag || tag.length !== TAG_BYTES || !data) throw new Error('invalid');

			const decipher = crypto.createDecipheriv(ALGORITHM, ownKey, iv, { authTagLength: TAG_BYTES });
			decipher.setAAD(Buffer.from(aad, 'utf8'));
			decipher.setAuthTag(tag);
			const plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
			plainObject = JSON.parse(plaintext);
		} catch {
			// Deliberately no cause: the crypto error says nothing useful and must not travel.
			plainObject = undefined;
		}
		if (!isPlainObject(plainObject)) throw new Error(DECRYPT_ERROR_MESSAGE);
		return plainObject;
	}

	return { seal, open };
}

/**
 * The AAD of one merchant's credentials for one gateway: `${merchantId}|${gatewayCode}`, the
 * gateway code trimmed and in lower case (as the model stores it).
 * @param {string} merchantId
 * @param {string} gatewayCode
 * @returns {string} e.g. 'mer_A|razorpay'
 */
function credentialAad(merchantId, gatewayCode) {
	const code = typeof gatewayCode === 'string' ? gatewayCode.trim().toLowerCase() : '';
	if (!isNonEmptyString(merchantId) || !code) {
		throw new TypeError('credentialAad expects a merchant id and a gateway code');
	}
	return `${merchantId}|${code}`;
}

const defaultBox = createSecretBox(config.gatewayCredentials.key);

module.exports = {
	seal: defaultBox.seal,
	open: defaultBox.open,
	createSecretBox,
	credentialAad,
	BOX_VERSION,
	DECRYPT_ERROR_MESSAGE,
};
