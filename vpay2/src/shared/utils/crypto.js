const crypto = require('crypto');

const bcrypt = require('bcryptjs');

const { randomString } = require('./ids.js');
const config = require('../../config.js');

/** Header carrying the signature of an outbound merchant webhook. */
const SIGNATURE_HEADER = 'X-PayFlow-Signature';
/** Header carrying the signature of an inbound gateway callback. */
const GATEWAY_SIGNATURE_HEADER = 'X-Gateway-Signature';

const API_KEY_PREFIX = 'pf_sk_';
const API_KEY_RANDOM_LENGTH = 40;
const API_KEY_DISPLAY_PREFIX_LENGTH = 12;
const WEBHOOK_SECRET_PREFIX = 'whsec_';

/** @returns {string} lowercase hex SHA-256 of `value` */
function sha256Hex(value) {
	return crypto.createHash('sha256').update(value).digest('hex');
}

/** @returns {string} lowercase hex HMAC-SHA256 of `value` keyed with `secret` */
function hmacSha256Hex(secret, value) {
	return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

/**
 * Constant-time string comparison. Both inputs are hashed first so the comparison never leaks
 * the length of the expected value.
 * @returns {boolean}
 */
function timingSafeEqualStr(a, b) {
	if (typeof a !== 'string' || typeof b !== 'string') return false;
	const left = crypto.createHash('sha256').update(a).digest();
	const right = crypto.createHash('sha256').update(b).digest();
	return crypto.timingSafeEqual(left, right);
}

/**
 * Deterministic JSON: object keys sorted recursively, `undefined` dropped. Two bodies that differ
 * only in key order produce the same string (used for the idempotency request hash).
 * @returns {string}
 */
function canonicalJson(value) {
	return JSON.stringify(sortKeys(value));
}

function sortKeys(value) {
	if (value === null || typeof value !== 'object') return value;
	if (value instanceof Date) return value.toISOString();
	if (Array.isArray(value)) return value.map(sortKeys);
	const sorted = {};
	for (const key of Object.keys(value).sort()) {
		if (value[key] !== undefined) sorted[key] = sortKeys(value[key]);
	}
	return sorted;
}

/**
 * Builds a signature header value: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<rawBody>")>`.
 * Pass several secrets to emit one `v1=` per secret (webhook secret rotation).
 *
 * @param {string|string[]} secret one secret or a list of secrets
 * @param {string} rawBody the exact bytes that are sent
 * @param {number} [timestampSec] defaults to now
 * @returns {string}
 */
function signPayload(secret, rawBody, timestampSec = Math.floor(Date.now() / 1000)) {
	const secrets = (Array.isArray(secret) ? secret : [secret]).filter(Boolean);
	if (secrets.length === 0) throw new Error('signPayload: at least one secret is required');
	const signatures = secrets.map((item) => `v1=${hmacSha256Hex(item, `${timestampSec}.${rawBody}`)}`);
	return [`t=${timestampSec}`, ...signatures].join(',');
}

/**
 * Verifies a `t=...,v1=...` header produced by signPayload().
 *
 * @param {string|string[]} secret accepted secret(s)
 * @param {string} rawBody the exact bytes received (before JSON parsing)
 * @param {string|undefined|null} header the signature header value
 * @param {{ toleranceSec?: number, nowMs?: number }} [options] tolerance defaults to
 *        config.webhooks.signatureToleranceSec; 0 disables the timestamp check
 * @returns {{ valid: boolean, reason: string|null, timestampSec: number|null }}
 *          reason: MISSING_HEADER | MALFORMED_HEADER | TIMESTAMP_OUT_OF_TOLERANCE | SIGNATURE_MISMATCH
 */
function verifySignature(secret, rawBody, header, options = {}) {
	if (typeof header !== 'string' || header.trim() === '') {
		return { valid: false, reason: 'MISSING_HEADER', timestampSec: null };
	}
	let timestampSec = null;
	const candidates = [];
	for (const part of header.split(',')) {
		const index = part.indexOf('=');
		if (index === -1) continue;
		const name = part.slice(0, index).trim();
		const value = part.slice(index + 1).trim();
		if (name === 't' && /^\d{1,12}$/.test(value)) timestampSec = Number(value);
		if (name === 'v1' && value) candidates.push(value);
	}
	if (timestampSec === null || candidates.length === 0) {
		return { valid: false, reason: 'MALFORMED_HEADER', timestampSec };
	}

	const toleranceSec = options.toleranceSec ?? config.webhooks.signatureToleranceSec;
	const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
	if (toleranceSec > 0 && Math.abs(nowSec - timestampSec) > toleranceSec) {
		return { valid: false, reason: 'TIMESTAMP_OUT_OF_TOLERANCE', timestampSec };
	}

	const secrets = (Array.isArray(secret) ? secret : [secret]).filter(Boolean);
	let valid = false;
	// No early exit: every secret/candidate pair is compared so timing does not reveal which matched.
	for (const item of secrets) {
		const expected = hmacSha256Hex(item, `${timestampSec}.${rawBody}`);
		for (const candidate of candidates) {
			if (timingSafeEqualStr(expected, candidate)) valid = true;
		}
	}
	return { valid, reason: valid ? null : 'SIGNATURE_MISMATCH', timestampSec };
}

/** @returns {string} hex SHA-256 under which an API key secret is stored and looked up */
function hashApiKey(secret) {
	return sha256Hex(secret);
}

/**
 * Creates a new merchant API key. Only `keyHash`, `prefix` and `last4` are stored; the `secret`
 * is shown to the user exactly once.
 * @returns {{ secret: string, keyHash: string, prefix: string, last4: string }}
 */
function generateApiKey() {
	return describeApiKey(`${API_KEY_PREFIX}${randomString(API_KEY_RANDOM_LENGTH)}`);
}

/**
 * What is stored of a given secret (a fixed development secret takes the same shape as a
 * generated one).
 * @returns {{ secret: string, keyHash: string, prefix: string, last4: string }}
 */
function describeApiKey(secret) {
	return {
		secret,
		keyHash: hashApiKey(secret),
		prefix: secret.slice(0, API_KEY_DISPLAY_PREFIX_LENGTH),
		last4: secret.slice(-4),
	};
}

/** @returns {boolean} true when the value has the shape of a PayFlow API key */
function looksLikeApiKey(value) {
	return typeof value === 'string' && /^pf_sk_[0-9A-Za-z]{20,80}$/.test(value);
}

/** @returns {string} new webhook signing secret (`whsec_` + 32 base62 characters) */
function generateWebhookSecret() {
	return `${WEBHOOK_SECRET_PREFIX}${randomString(32)}`;
}

/** @returns {Promise<string>} bcrypt hash */
async function hashPassword(password) {
	return bcrypt.hash(password, config.bcryptRounds);
}

/** @returns {Promise<boolean>} */
async function verifyPassword(password, passwordHash) {
	if (typeof password !== 'string' || typeof passwordHash !== 'string' || passwordHash === '') return false;
	return bcrypt.compare(password, passwordHash);
}

module.exports = {
	SIGNATURE_HEADER,
	GATEWAY_SIGNATURE_HEADER,
	API_KEY_PREFIX,
	sha256Hex,
	hmacSha256Hex,
	timingSafeEqualStr,
	canonicalJson,
	signPayload,
	verifySignature,
	hashApiKey,
	generateApiKey,
	describeApiKey,
	looksLikeApiKey,
	generateWebhookSecret,
	hashPassword,
	verifyPassword,
};
