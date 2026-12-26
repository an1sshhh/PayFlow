/**
 * Checkout payload encryption (server side).
 *
 * The browser encrypts every checkout request body to this server's public key
 * as a compact JWE (RFC 7516): alg = RSA-OAEP-256, enc = A256GCM. The private key
 * (CHECKOUT_RSA_PRIVATE_KEY) never leaves the server, so nothing secret ships to
 * the browser. The plaintext is an envelope `{ m: { iat, aud, tid }, d }` that binds
 * the payload to one endpoint (`aud`), one order (`tid`) and a short time window.
 *
 * Every verification failure throws the same ApiError.badRequest('Invalid request');
 * the reason is only on `err.checkoutReason` so callers cannot turn it into an oracle.
 */
const crypto = require('crypto');

const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');

const ALG = 'RSA-OAEP-256';
const ENC = 'A256GCM';
const MIN_MODULUS_BITS = 3072;
const CEK_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_TID_LENGTH = 128;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const HEADER_MEMBERS = ['alg', 'enc', 'kid'];

const CHECKOUT_IAT_TOLERANCE_SECONDS = 300;
const MAX_JWE_LENGTH = 32 * 1024;

// Shared with public/js/payflow-checkout-crypto.js (a test keeps the two copies equal).
const AUD = Object.freeze({
	PAYMENT_SEAMLESS: 'payment.seamless',
	PAYMENT_VALIDATE_BIN: 'payment.validate-bin',
	PAYMENT_NEW_VALIDATE_BIN: 'payment.new-validate-bin',
	ENBD_BALANCE_INQUIRY: 'enbd.balance-inquiry',
	ADOBE_PAY_NOW: 'adobe.pay-now',
	ADOBE_PAGE_LOAD: 'adobe.page-load',
});
const KNOWN_AUDIENCES = new Set(Object.values(AUD));

let state = null;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nowSeconds = () => Math.floor(Date.now() / 1000);
const toBase64Url = (input) => Buffer.from(input).toString('base64url');
const oaep = (key) => ({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' });

const reject = (reason) => {
	const error = ApiError.badRequest('Invalid request');
	error.checkoutReason = reason;
	return error;
};

const requireState = () => {
	if (!state) {
		throw new Error('Checkout crypto is not initialised (CHECKOUT_RSA_PRIVATE_KEY not loaded)');
	}
	return state;
};

// Operators need the reason behind a wave of 400s after a deploy (STALE = instance clock, UNKNOWN_KID = an instance
// with a different key, BAD_TID/MALFORMED = stale cached JS). Only the reason, the audience and the request id are
// logged: never ciphertext, plaintext or an order id. The logger is loaded lazily (loading it opens log files) and a
// logging fault must never change how the request is handled.
const logRejection = (reason, aud, requestId) => {
	try {
		const AppLogger = require('../loggers/AppLogger.js');
		AppLogger.error({
			step: 'CHECKOUT_PAYLOAD_REJECTED',
			reqId: requestId || '',
			apiEndPoint: aud,
			status: 'REJECTED',
			statusCode: 400,
			timestamp: new Date().toISOString(),
			extraData: { reason, aud },
		});
	} catch (_err) {
		// deliberately swallowed
	}
};

// Accepts a normal PEM, a single-line PEM with literal "\n", and either of those wrapped in quotes.
const normalizePem = (value) => {
	const trimmed = value.trim();
	const unquoted = /^(['"])([\s\S]*)\1$/.exec(trimmed)?.[2] ?? trimmed;
	return unquoted.replace(/\\n/g, '\n');
};

/**
 * Load and validate the checkout private key. Synchronous so the process can refuse to start.
 * @param {{ privateKeyPem?: string }} [options] defaults to config.checkoutRsaPrivateKey
 * @returns {{ kid: string }}
 */
function initCheckoutKeys({ privateKeyPem } = {}) {
	const source = privateKeyPem === undefined ? config.checkoutRsaPrivateKey : privateKeyPem;
	if (typeof source !== 'string' || source.trim() === '') {
		throw new Error('CHECKOUT_RSA_PRIVATE_KEY is not set');
	}

	let privateKey;
	try {
		privateKey = crypto.createPrivateKey(normalizePem(source));
	} catch (_err) {
		throw new Error('CHECKOUT_RSA_PRIVATE_KEY is not a valid PEM private key');
	}
	if (privateKey.asymmetricKeyType !== 'rsa') {
		throw new Error('CHECKOUT_RSA_PRIVATE_KEY must be an RSA key');
	}
	const bits = privateKey.asymmetricKeyDetails?.modulusLength ?? 0;
	if (bits < MIN_MODULUS_BITS) {
		throw new Error(`CHECKOUT_RSA_PRIVATE_KEY must be at least ${MIN_MODULUS_BITS} bits (got ${bits})`);
	}

	const publicKey = crypto.createPublicKey(privateKey);
	const { n, e } = publicKey.export({ format: 'jwk' });
	// RFC 7638 thumbprint: members in lexicographic order, no whitespace.
	const kid = crypto.createHash('sha256').update(`{"e":"${e}","kty":"RSA","n":"${n}"}`).digest('base64url');

	state = { privateKey, publicKey, kid, jwk: { kty: 'RSA', n, e, alg: ALG, use: 'enc', kid } };
	return { kid };
}

/** Public JWK for the browser, plus the server clock so devices with a wrong clock can compensate. */
function getCheckoutPublicKeyInfo() {
	const { jwk, kid } = requireState();
	return { jwk: { ...jwk }, kid, serverTime: nowSeconds() };
}

/**
 * Decrypt and verify a checkout JWE.
 * @param {string} jwe compact JWE
 * @param {{ aud: string, tid: string | ((data: object) => string), requestId?: string }} expected
 *   `requestId` is only used to correlate the rejection log entry.
 * @returns {object} the business payload `d`
 * @throws {ApiError} uniform 400 'Invalid request' (reason on err.checkoutReason)
 */
function decryptCheckoutPayload(jwe, { aud, tid, requestId }) {
	try {
		return verifyCheckoutPayload(jwe, aud, tid);
	} catch (error) {
		if (error?.checkoutReason) {
			logRejection(error.checkoutReason, aud, requestId);
		}
		throw error;
	}
}

function verifyCheckoutPayload(jwe, aud, tid) {
	const { privateKey, kid } = requireState();

	if (typeof jwe !== 'string' || jwe.length === 0 || jwe.length > MAX_JWE_LENGTH) {
		throw reject('MALFORMED');
	}
	const segments = jwe.split('.');
	if (segments.length !== 5 || segments.some((segment) => !BASE64URL.test(segment))) {
		throw reject('MALFORMED');
	}
	const [protectedSegment, encryptedKeySegment, ivSegment, ciphertextSegment, tagSegment] = segments;

	let header;
	try {
		header = JSON.parse(Buffer.from(protectedSegment, 'base64url').toString('utf8'));
	} catch (_err) {
		throw reject('BAD_HEADER');
	}
	if (!isPlainObject(header)) {
		throw reject('BAD_HEADER');
	}
	const members = Object.keys(header);
	if (members.length !== HEADER_MEMBERS.length || !HEADER_MEMBERS.every((member) => members.includes(member))) {
		throw reject('BAD_HEADER');
	}
	if (header.alg !== ALG || header.enc !== ENC) {
		throw reject('BAD_HEADER');
	}
	if (header.kid !== kid) {
		throw reject('UNKNOWN_KID');
	}

	let plaintext;
	try {
		const iv = Buffer.from(ivSegment, 'base64url');
		const tag = Buffer.from(tagSegment, 'base64url');
		if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
			throw new Error('bad iv/tag length');
		}
		const cek = crypto.privateDecrypt(oaep(privateKey), Buffer.from(encryptedKeySegment, 'base64url'));
		if (cek.length !== CEK_BYTES) {
			throw new Error('bad cek length');
		}
		const decipher = crypto.createDecipheriv('aes-256-gcm', cek, iv, { authTagLength: TAG_BYTES });
		decipher.setAAD(Buffer.from(protectedSegment, 'ascii'));
		decipher.setAuthTag(tag);
		plaintext = Buffer.concat([
			decipher.update(Buffer.from(ciphertextSegment, 'base64url')),
			decipher.final(),
		]).toString('utf8');
	} catch (_err) {
		throw reject('DECRYPT_FAILED');
	}

	let envelope;
	try {
		envelope = JSON.parse(plaintext);
	} catch (_err) {
		throw reject('BAD_ENVELOPE');
	}
	if (!isPlainObject(envelope) || !isPlainObject(envelope.m) || !isPlainObject(envelope.d)) {
		throw reject('BAD_ENVELOPE');
	}
	const { iat, aud: envelopeAud, tid: envelopeTid } = envelope.m;
	if (
		!Number.isInteger(iat) ||
		typeof envelopeAud !== 'string' ||
		envelopeAud === '' ||
		typeof envelopeTid !== 'string' ||
		envelopeTid === '' ||
		envelopeTid.length > MAX_TID_LENGTH
	) {
		throw reject('BAD_ENVELOPE');
	}

	if (Math.abs(nowSeconds() - iat) > CHECKOUT_IAT_TOLERANCE_SECONDS) {
		throw reject('STALE');
	}
	if (envelopeAud !== aud) {
		throw reject('BAD_AUD');
	}

	let expectedTid;
	try {
		expectedTid = typeof tid === 'function' ? tid(envelope.d) : tid;
	} catch (_err) {
		throw reject('BAD_TID');
	}
	expectedTid = expectedTid === undefined || expectedTid === null ? '' : String(expectedTid);
	if (expectedTid === '' || envelopeTid !== expectedTid) {
		throw reject('BAD_TID');
	}

	return envelope.d;
}

/**
 * Encrypt a payload to this server's own public key. Used by server-internal callers that feed
 * the same endpoints the browser does, so there is a single verification path and no plaintext bypass.
 * @param {object} data
 * @param {{ aud: string, tid: string }} binding
 * @returns {string} compact JWE
 */
function encryptCheckoutPayload(data, { aud, tid }) {
	const { publicKey, kid } = requireState();
	if (!KNOWN_AUDIENCES.has(aud)) {
		throw new Error('Unknown checkout audience');
	}
	if (typeof tid !== 'string' || tid === '' || tid.length > MAX_TID_LENGTH) {
		throw new Error('tid must be a non-empty string of at most 128 characters');
	}
	if (!isPlainObject(data)) {
		throw new Error('Checkout payload must be a JSON object');
	}

	const protectedSegment = toBase64Url(JSON.stringify({ alg: ALG, enc: ENC, kid }));
	const cek = crypto.randomBytes(CEK_BYTES);
	const iv = crypto.randomBytes(IV_BYTES);
	const cipher = crypto.createCipheriv('aes-256-gcm', cek, iv, { authTagLength: TAG_BYTES });
	cipher.setAAD(Buffer.from(protectedSegment, 'ascii'));
	const envelope = { m: { iat: nowSeconds(), aud, tid }, d: data };
	const ciphertext = Buffer.concat([cipher.update(JSON.stringify(envelope), 'utf8'), cipher.final()]);
	const encryptedKey = crypto.publicEncrypt(oaep(publicKey), cek);

	return [
		protectedSegment,
		toBase64Url(encryptedKey),
		toBase64Url(iv),
		toBase64Url(ciphertext),
		toBase64Url(cipher.getAuthTag()),
	].join('.');
}

/** Test-only: forget the loaded key. */
function resetCheckoutKeys() {
	state = null;
}

module.exports = {
	AUD,
	CHECKOUT_IAT_TOLERANCE_SECONDS,
	MAX_JWE_LENGTH,
	decryptCheckoutPayload,
	encryptCheckoutPayload,
	getCheckoutPublicKeyInfo,
	initCheckoutKeys,
	resetCheckoutKeys,
};
