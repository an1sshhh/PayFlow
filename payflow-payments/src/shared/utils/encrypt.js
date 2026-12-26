const crypto = require('crypto');

const { encryptionAlgorithm, encryptionKey, aes_secret } = require('../../config');

// Cryptr v6.4.0 parameters — used to decrypt Block Card Number values stored in
// merchant.monitoring.restrictcard[].value (see server/services/crypto.js in the
// merchant dashboard). Do not confuse with the AES-CBC formats used elsewhere.
const CRYPTR_ALGORITHM = 'aes-256-gcm';
const CRYPTR_IV_LENGTH = 16;
const CRYPTR_TAG_LENGTH = 16;
const CRYPTR_SALT_LENGTH = 64;
const CRYPTR_PBKDF2_ITERATIONS = 100000;
const CRYPTR_KEY_LENGTH = 32;
const CRYPTR_DIGEST = 'sha512';
// Header = 64B salt + 16B IV + 16B tag = 96 bytes = 192 hex chars; anything at
// or above this length with pure hex chars is treated as Cryptr GCM ciphertext.
const CRYPTR_MIN_HEX_LENGTH = (CRYPTR_SALT_LENGTH + CRYPTR_IV_LENGTH + CRYPTR_TAG_LENGTH) * 2;

const ENCRYPTION_KEY = encryptionKey || crypto.randomBytes(32).toString('hex'); // 32 bytes key (256-bit)
const KEY = Buffer.from(ENCRYPTION_KEY, 'hex'); // Make sure it's 32 bytes
const IV_LENGTH = 16; // AES block size

// NOTE: Use GCM

/**
 * Encrypts a given text.
 * @param {string} text - The text to encrypt.
 * @returns {string} The encrypted text, formatted as 'iv:encryptedData' in base64.
 */
function encrypt(text) {
	const iv = crypto.randomBytes(IV_LENGTH);
	const cipher = crypto.createCipheriv(encryptionAlgorithm, KEY, iv);

	let encrypted = cipher.update(text, 'utf8', 'base64');
	encrypted += cipher.final('base64');

	// Combine IV + encrypted, then base64 encode both
	const payload = iv.toString('base64') + ':' + encrypted;
	return payload;
}

/**
 * Decrypts a given payload.
 * @param {string} payload - The encrypted text, formatted as 'iv:encryptedData' in base64.
 * @returns {string} The decrypted text.
 */
function decrypt(payload) {
	const [ivBase64, encryptedData] = payload.split(':');
	const iv = Buffer.from(ivBase64, 'base64');
	const decipher = crypto.createDecipheriv(encryptionAlgorithm, KEY, iv);

	let decrypted = decipher.update(encryptedData, 'base64', 'utf8');
	decrypted += decipher.final('utf8');

	return decrypted;
}

/**
 * Encrypts a JSON object.
 * @param {Object} jsonObject - The JSON object to encrypt.
 * @returns {string} The encrypted JSON string, formatted as 'iv:encryptedData' in base64.
 */
function encryptJSON(jsonObject) {
	const jsonString = JSON.stringify(jsonObject);
	return encrypt(jsonString);
}

/**
 * Decrypts a payload and parses it as JSON.
 * @param {string} payload - The encrypted JSON string, formatted as 'iv:encryptedData' in base64.
 * @returns {Object} The decrypted and parsed JSON object.
 */
function decryptJSON(payload) {
	const decryptedString = decrypt(payload);
	return JSON.parse(decryptedString);
}

function decryptCard(encryptedCardNumber) {
	const [ivBase64, encryptedData] = encryptedCardNumber.split(':');
	const iv = Buffer.from(ivBase64, 'base64');
	const decipher = crypto.createDecipheriv(encryptionAlgorithm, KEY, iv);

	let decrypted = decipher.update(encryptedData, 'base64', 'utf8');
	decrypted += decipher.final('utf8');

	return decrypted;
}

/**
 * Normalize a card number to digits only (strips spaces, dashes, etc.).
 */
function normalizeCardNumber(cardNumber) {
	return String(cardNumber || '').replace(/\D/g, '');
}

/**
 * Decrypt a Cryptr v6.4.0 ciphertext — the storage format used for Block Card
 * Number values in merchant.monitoring.restrictcard[].value.
 *
 * Layout (hex-decoded bytes): 64B PBKDF2 salt | 16B IV | 16B GCM tag | ciphertext.
 * Key = PBKDF2-HMAC-SHA512(secret, salt, 100000) → 32 bytes, used with AES-256-GCM.
 *
 * @param {string} hexValue - The stored hex string (>= 192 hex chars).
 * @param {string} aesSecret - The Cryptr secret (process.env.AES_SECRET).
 * @returns {string} Decrypted plaintext (the card number).
 * @throws {Error} If the value is not valid Cryptr ciphertext or the secret is wrong.
 */
function decryptCryptrValue(hexValue, aesSecret) {
	const stringValue = Buffer.from(String(hexValue), 'hex');

	const salt = stringValue.subarray(0, CRYPTR_SALT_LENGTH); // bytes 0..64
	const iv = stringValue.subarray(CRYPTR_SALT_LENGTH, CRYPTR_SALT_LENGTH + CRYPTR_IV_LENGTH); // 64..80
	const tag = stringValue.subarray(
		CRYPTR_SALT_LENGTH + CRYPTR_IV_LENGTH,
		CRYPTR_SALT_LENGTH + CRYPTR_IV_LENGTH + CRYPTR_TAG_LENGTH
	); // 80..96
	const encrypted = stringValue.subarray(CRYPTR_SALT_LENGTH + CRYPTR_IV_LENGTH + CRYPTR_TAG_LENGTH); // 96..end

	const key = crypto.pbkdf2Sync(aesSecret, salt, CRYPTR_PBKDF2_ITERATIONS, CRYPTR_KEY_LENGTH, CRYPTR_DIGEST);
	const decipher = crypto.createDecipheriv(CRYPTR_ALGORITHM, key, iv);
	decipher.setAuthTag(tag);

	return decipher.update(encrypted) + decipher.final('utf8');
}

/**
 * Check whether a card number matches any entry in a restricted-card list.
 *
 * Supports every storage format seen in production for these lists:
 *   1. Cryptr v6.4.0 (AES-256-GCM + PBKDF2) — long pure-hex ciphertext
 *      (merchant.monitoring.restrictcard, encrypted on write by the dashboard).
 *   2. Legacy AES-encrypted PAN — matched by decrypting via `decryptFn`
 *      (tried first, since some legacy ciphertexts are also hex).
 *   3. Legacy plaintext — raw card digits stored without encryption
 *      (payout_monitoring.restrictcard and pre-encryption records).
 *   4. SHA-256 hex digest of the digits-only PAN.
 *
 * @param {string} cardNumber - Raw card number (spaces/formatting allowed)
 * @param {Array<{value?: string}>} restrictcard - Restricted-card list
 * @param {(value: string) => (string | Promise<string>)} [decryptFn] - Legacy decryptor
 * @param {string} [aesSecret] - Cryptr secret; defaults to config.aes_secret
 * @returns {Promise<boolean>}
 */
async function isCardRestricted(cardNumber, restrictcard, decryptFn, aesSecret = aes_secret) {
	const digits = normalizeCardNumber(cardNumber);
	if (!digits || !Array.isArray(restrictcard) || restrictcard.length === 0) {
		return false;
	}

	const sha256 = crypto.createHash('sha256').update(digits).digest('hex');

	for (const entry of restrictcard) {
		const stored = String(entry?.value || '');
		if (!stored) continue;

		// 1) Legacy AES-encrypted PAN — try decrypt first, since a legacy
		//    ciphertext may also be a pure-hex string.
		if (typeof decryptFn === 'function') {
			try {
				const decrypted = normalizeCardNumber(await decryptFn(stored));
				if (decrypted && decrypted === digits) {
					return true;
				}
			} catch (_err) {
				// Not a legacy value — fall through
			}
		}

		// 2) Cryptr v6.4.0 GCM ciphertext — long pure-hex string. Must be checked
		//    before plaintext comparison so a hex ciphertext is never compared as
		//    if it were the raw card number. Falls through on wrong secret / data.
		if (/^[0-9a-f]+$/i.test(stored) && stored.length >= CRYPTR_MIN_HEX_LENGTH && aesSecret) {
			try {
				const decrypted = normalizeCardNumber(decryptCryptrValue(stored, aesSecret));
				if (decrypted && decrypted === digits) {
					return true;
				}
			} catch (_err) {
				// Wrong secret or malformed ciphertext — fall through
			}
		}

		// 3) Legacy plaintext — raw card digits stored without encryption
		if (normalizeCardNumber(stored) === digits) {
			return true;
		}

		// 4) SHA-256 hex digest of the digits-only PAN
		if (/^[0-9a-f]{64}$/i.test(stored) && stored.toLowerCase() === sha256) {
			return true;
		}
	}

	return false;
}

module.exports = {
	encrypt,
	decrypt,
	encryptJSON,
	decryptJSON,
	decryptCard,
	normalizeCardNumber,
	decryptCryptrValue,
	isCardRestricted,
};
