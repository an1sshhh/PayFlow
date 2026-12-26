'use strict';

const crypto = require('crypto');

/**
 * Normalises a PEM string: converts literal \n escape sequences to real newlines,
 * strips leading/trailing whitespace, and reconstructs malformed PEM keys where
 * newlines have been replaced with spaces (common when keys are stored in databases).
 *
 * @param {string} key
 * @returns {string}
 */
function sanitizeKey(key) {
	if (!key) return key;

	// Handle literal \n escape sequences (env var style)
	let sanitized = key.replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();

	// Detect malformed PEM where the header is not immediately followed by a newline
	// e.g. "-----BEGIN PUBLIC KEY----- MIIB..." instead of "-----BEGIN PUBLIC KEY-----\nMIIB..."
	if (/-----BEGIN [^-]+-----[^\n]/.test(sanitized)) {
		const match = sanitized.match(/(-----BEGIN [^-]+-----)([\s\S]+?)(-----END [^-]+-----)/);
		if (match) {
			const header = match[1].trim();
			const footer = match[3].trim();
			// Strip all whitespace from the base64 body and re-wrap at 64 chars
			const body = match[2].replace(/\s+/g, '');
			const wrappedBody = body.match(/.{1,64}/g).join('\n');
			sanitized = `${header}\n${wrappedBody}\n${footer}`;
		}
	}

	return sanitized;
}

/**
 * Produces a JWE compact token (RSA-OAEP-256 / A128CBC-HS256) using only Node.js built-in crypto.
 *
 * Header format matches PayGlocal spec:
 *   { "issued-by": merchantId, "enc": "A128CBC-HS256", "exp": 300000,
 *     "iat": "<timestamp>", "alg": "RSA-OAEP-256", "kid": certKeyId }
 *
 * A128CBC-HS256 key derivation:
 *   CEK = 32 random bytes → macKey = CEK[0..15], encKey = CEK[16..31]
 *
 * @param {object|string} payload        – Request payload to encrypt.
 * @param {string}        publicKeyPem   – PayGlocal RSA public key PEM.
 * @param {string}        certKeyId      – PayGlocal public key ID (kid).
 * @param {string}        merchantId     – PayGlocal merchant ID.
 * @returns {string} Compact JWE token.
 */
function createJWEToken(payload, publicKeyPem, certKeyId, merchantId) {
	const now = Date.now();

	// 1. Build protected header (same field order as PayGlocal SDK)
	const header = {
		'issued-by': merchantId,
		enc: 'A128CBC-HS256',
		exp: 300000,
		iat: `${now}`,
		alg: 'RSA-OAEP-256',
		kid: certKeyId,
	};
	const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');

	// 2. Generate CEK (32 bytes): first 16 = MAC key, last 16 = encryption key
	const cek = crypto.randomBytes(32);
	const macKey = cek.slice(0, 16);
	const encKey = cek.slice(16, 32);

	// 3. Encrypt CEK with RSA-OAEP-256
	const encryptedCek = crypto.publicEncrypt(
		{ key: publicKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
		cek
	);

	// 4. Generate 16-byte IV and encrypt plaintext with AES-128-CBC
	const iv = crypto.randomBytes(16);
	const plaintext = typeof payload === 'string' ? payload : JSON.stringify(payload);
	const cipher = crypto.createCipheriv('aes-128-cbc', encKey, iv);
	const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

	// 5. Compute HMAC-SHA256 authentication tag (A128CBC-HS256 spec, RFC 7516 §B)
	//    MAC_input = ASCII(encodedHeader) || IV || ciphertext || AL
	//    AL = big-endian 64-bit length of encodedHeader in bits
	const headerAscii = Buffer.from(encodedHeader, 'ascii');
	const al = Buffer.alloc(8);
	const headerBits = headerAscii.length * 8;
	al.writeUInt32BE(Math.floor(headerBits / 0x100000000), 0);
	al.writeUInt32BE(headerBits >>> 0, 4);
	const macInput = Buffer.concat([headerAscii, iv, ciphertext, al]);
	const mac = crypto.createHmac('sha256', macKey).update(macInput).digest();
	const tag = mac.slice(0, 16); // T_LEN = 16 for A128CBC-HS256

	return [
		encodedHeader,
		encryptedCek.toString('base64url'),
		iv.toString('base64url'),
		ciphertext.toString('base64url'),
		tag.toString('base64url'),
	].join('.');
}

/**
 * Produces a JWS compact token (RS256) that signs a SHA-256 digest of the JWE.
 *
 * Digest object format (matches PayGlocal SDK):
 *   { digest: base64(sha256(jweToken)), digestAlgorithm: "SHA-256", exp: 300000, iat: "<ts>" }
 *
 * Header format (matches PayGlocal SDK):
 *   { alg: "RS256", kid, "x-gl-merchantId", "issued-by", "is-digested": "true", "x-gl-enc": "true" }
 *
 * @param {string} jweToken        – The JWE compact token to sign.
 * @param {string} privateKeyPem   – Merchant RSA private key PEM (PKCS8).
 * @param {string} merchantId      – PayGlocal merchant ID.
 * @param {string} privateKeyId    – Merchant private key ID (kid).
 * @returns {string} Compact JWS token.
 */
function createJWSToken(jweToken, privateKeyPem, merchantId, privateKeyId) {
	// 1. Build digest object
	const digestObject = {
		digest: crypto.createHash('sha256').update(jweToken).digest('base64'),
		digestAlgorithm: 'SHA-256',
		exp: 300000,
		iat: `${Date.now()}`,
	};

	// 2. Build protected header
	const header = {
		alg: 'RS256',
		kid: privateKeyId,
		'x-gl-merchantId': merchantId,
		'issued-by': merchantId,
		'is-digested': 'true',
		'x-gl-enc': 'true',
	};

	const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
	const encodedPayload = Buffer.from(JSON.stringify(digestObject)).toString('base64url');
	const signingInput = `${encodedHeader}.${encodedPayload}`;

	// 3. Sign with RS256 (RSASSA-PKCS1-v1_5 + SHA-256)
	const signature = crypto.sign('sha256', Buffer.from(signingInput), {
		key: privateKeyPem,
		padding: crypto.constants.RSA_PKCS1_PADDING,
	});

	return `${signingInput}.${signature.toString('base64url')}`;
}

/**
 * Generates the JWE body token and the JWS header token for a PayGlocal JWT request
 * using only Node.js built-in crypto — no external SDK dependency.
 *
 * @param {object} payload    – Request payload.
 * @param {object} credential – Must contain MERCHANT_ID, PAYGLOCAL_PUBLIC_CERT,
 *                              PAYGLOCAL_PUBLIC_CERT_KEY_ID, MERCHANT_PRIVATE_KEY,
 *                              MERCHANT_PRIVATE_KEY_ID.
 * @returns {{ jweToken: string, jwsToken: string }}
 */
async function generatePayglocalTokens(payload, credential) {
	const {
		PAYGLOCAL_PUBLIC_CERT,
		PAYGLOCAL_PUBLIC_CERT_KEY_ID,
		MERCHANT_PRIVATE_KEY,
		MERCHANT_PRIVATE_KEY_ID,
		MERCHANT_ID,
	} = credential;

	console.log('[PayGlocal] generatePayglocalTokens start');
	console.log('[PayGlocal] MERCHANT_ID:', MERCHANT_ID);
	console.log('[PayGlocal] publicKeyId:', PAYGLOCAL_PUBLIC_CERT_KEY_ID);
	console.log('[PayGlocal] privateKeyId:', MERCHANT_PRIVATE_KEY_ID);
	console.log('[PayGlocal] publicKey loaded:', !!PAYGLOCAL_PUBLIC_CERT, '| privateKey loaded:', !!MERCHANT_PRIVATE_KEY);

	const publicKey = sanitizeKey(PAYGLOCAL_PUBLIC_CERT);
	const privateKey = sanitizeKey(MERCHANT_PRIVATE_KEY);

	const jweToken = createJWEToken(payload, publicKey, PAYGLOCAL_PUBLIC_CERT_KEY_ID, MERCHANT_ID);
	console.log('[PayGlocal] JWE generated, length:', jweToken.length);
	try {
		const jweHeader = JSON.parse(Buffer.from(jweToken.split('.')[0], 'base64url').toString('utf8'));
		console.log('[PayGlocal JWE] header:', JSON.stringify(jweHeader));
	} catch (e) {
		/* ignore */
	}

	const jwsToken = createJWSToken(jweToken, privateKey, MERCHANT_ID, MERCHANT_PRIVATE_KEY_ID);
	console.log('[PayGlocal] JWS generated, length:', jwsToken.length);
	try {
		const jwsHeader = JSON.parse(Buffer.from(jwsToken.split('.')[0], 'base64url').toString('utf8'));
		console.log('[PayGlocal JWS] header:', JSON.stringify(jwsHeader));
	} catch (e) {
		/* ignore */
	}

	return { jweToken, jwsToken };
}

/**
 * Returns true when the credential object contains all keys needed for JWT auth.
 *
 * @param {object} credential
 * @returns {boolean}
 */
function isJwtAuthEnabled(credential) {
	return !!(
		credential?.MERCHANT_ID &&
		credential?.PAYGLOCAL_PUBLIC_CERT &&
		credential?.PAYGLOCAL_PUBLIC_CERT_KEY_ID &&
		credential?.MERCHANT_PRIVATE_KEY &&
		credential?.MERCHANT_PRIVATE_KEY_ID
	);
}

/**
 * Decodes the `x-gl-token` header value sent by PayGlocal in webhooks.
 *
 * @param {string} glToken – Value of the `x-gl-token` request header.
 * @returns {object|null} Decoded JSON payload, or null on any failure.
 */
function decodeGlToken(glToken) {
	if (!glToken || typeof glToken !== 'string') return null;
	try {
		const parts = glToken.split('.');
		if (parts.length < 2) return null;

		const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
		const padded = base64 + '=='.slice(0, (4 - (base64.length % 4)) % 4);
		const json = Buffer.from(padded, 'base64').toString('utf8');
		return JSON.parse(json);
	} catch (e) {
		console.error('PayGlocal: Failed to decode x-gl-token:', e.message);
		return null;
	}
}

/**
 * Produces a JWS-only compact token for GET requests (no JWE body).
 *
 * For read-only endpoints (e.g. status check) there is no request body to encrypt,
 * so we send a plain JWS whose header marks it as non-encrypted and non-digested.
 * PayGlocal verifies the merchant identity via the RS256 signature alone.
 *
 * Header: { alg: "RS256", kid, "x-gl-merchantId", "issued-by", "is-digested": "false", "x-gl-enc": "false" }
 * Payload: { exp: 300000, iat: "<timestamp>" }
 *
 * @param {string} privateKeyPem  – Merchant RSA private key PEM (PKCS8).
 * @param {string} merchantId     – PayGlocal merchant ID.
 * @param {string} privateKeyId   – Merchant private key ID (kid).
 * @returns {string} Compact JWS token.
 */
function createJWSTokenForGet(privateKeyPem, merchantId, privateKeyId) {
	const payload = {
		exp: 300000,
		iat: `${Date.now()}`,
	};

	const header = {
		alg: 'RS256',
		kid: privateKeyId,
		'x-gl-merchantId': merchantId,
		'issued-by': merchantId,
		'is-digested': 'false',
		'x-gl-enc': 'false',
	};

	const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
	const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
	const signingInput = `${encodedHeader}.${encodedPayload}`;

	const signature = crypto.sign('sha256', Buffer.from(signingInput), {
		key: privateKeyPem,
		padding: crypto.constants.RSA_PKCS1_PADDING,
	});

	return `${signingInput}.${signature.toString('base64url')}`;
}

/**
 * Generates only a JWS header token for GET requests (e.g. status check).
 * No JWE body is produced — the server authenticates via the JWS signature alone.
 *
 * @param {object} credential – Must contain MERCHANT_ID, MERCHANT_PRIVATE_KEY, MERCHANT_PRIVATE_KEY_ID.
 * @returns {string} JWS compact token.
 */
function generatePayglocalJWSOnly(credential) {
	const { MERCHANT_PRIVATE_KEY, MERCHANT_PRIVATE_KEY_ID, MERCHANT_ID } = credential;
	const privateKey = sanitizeKey(MERCHANT_PRIVATE_KEY);
	return createJWSTokenForGet(privateKey, MERCHANT_ID, MERCHANT_PRIVATE_KEY_ID);
}

/**
 * Produces a V2 JWS compact token that signs the SHA-256 digest of the request body.
 * Used for the new PayDirect /gl/v1/payments/initiate endpoint (V2 API).
 * No JWE encryption — the request body is sent as plain JSON.
 *
 * Header format (matches PayGlocal implementation):
 *   { "alg": "RS256", "kid": privateKeyId, "x-gl-merchantId": merchantId,
 *     "issued-by": merchantId, "x-gl-enc": "false", "is-digested": "true" }
 * Payload: SHA-256 digest of the JSON body string.
 *
 * @param {object|string} payload     – Request body to sign.
 * @param {string}        privateKeyPem – Merchant RSA private key PEM (PKCS8).
 * @param {string}        merchantId  – PayGlocal merchant ID.
 * @param {string}        privateKeyId – Merchant private key ID (kid).
 * @returns {string} Compact JWS token.
 */
function createJWSBodyToken(payload, privateKeyPem, merchantId, privateKeyId) {
	const bodyStr = typeof payload === 'string' ? payload : JSON.stringify(payload);

	const digestObject = {
		digest: crypto.createHash('sha256').update(bodyStr).digest('base64'),
		digestAlgorithm: 'SHA-256',
		exp: 300000,
		iat: `${Date.now()}`,
	};

	const header = {
		alg: 'RS256',
		kid: privateKeyId,
		'x-gl-merchantId': merchantId,
		'issued-by': merchantId,
		'x-gl-enc': 'false',
		'is-digested': 'true',
	};

	const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
	const encodedPayload = Buffer.from(JSON.stringify(digestObject)).toString('base64url');
	const signingInput = `${encodedHeader}.${encodedPayload}`;

	const signature = crypto.sign('sha256', Buffer.from(signingInput), {
		key: privateKeyPem,
		padding: crypto.constants.RSA_PKCS1_PADDING,
	});

	return `${signingInput}.${signature.toString('base64url')}`;
}

/**
 * Generates a V2 JWS token for the new PayDirect /gl/v1/payments/initiate endpoint.
 * The request body is sent as plain JSON; authentication is via the JWS body signature.
 * Requires MERCHANT_ID, MERCHANT_PRIVATE_KEY, and MERCHANT_PRIVATE_KEY_ID in credential.
 *
 * @param {object} payload    – Request payload.
 * @param {object} credential – Must contain MERCHANT_ID, MERCHANT_PRIVATE_KEY, MERCHANT_PRIVATE_KEY_ID.
 * @returns {string} JWS compact token.
 */
function generatePayglocalV2JWS(payload, credential) {
	const { MERCHANT_PRIVATE_KEY, MERCHANT_PRIVATE_KEY_ID, MERCHANT_ID } = credential;
	const privateKey = sanitizeKey(MERCHANT_PRIVATE_KEY);
	return createJWSBodyToken(payload, privateKey, MERCHANT_ID, MERCHANT_PRIVATE_KEY_ID);
}

/**
 * Returns true when the credential object contains the minimum keys needed for V2 JWS auth
 * (new PayDirect /gl/v1/payments/initiate endpoint — no JWE required).
 *
 * @param {object} credential
 * @returns {boolean}
 */
function isV2JwsEnabled(credential) {
	return !!(credential?.MERCHANT_ID && credential?.MERCHANT_PRIVATE_KEY && credential?.MERCHANT_PRIVATE_KEY_ID);
}

module.exports = {
	sanitizeKey,
	createJWEToken,
	createJWSToken,
	createJWSBodyToken,
	generatePayglocalTokens,
	generatePayglocalV2JWS,
	generatePayglocalJWSOnly,
	isJwtAuthEnabled,
	isV2JwsEnabled,
	decodeGlToken,
};
