const crypto = require('crypto');

const bcrypt = require('bcryptjs');

const { randomString } = require('./ids.js');
const config = require('../../config.js');

/** Header carrying the signature of an inbound gateway callback. */
const GATEWAY_SIGNATURE_HEADER = 'X-Gateway-Signature';

const API_KEY_PREFIX = 'pf_sk_';
const API_KEY_RANDOM_LENGTH = 40;
const API_KEY_DISPLAY_PREFIX_LENGTH = 12;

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
	GATEWAY_SIGNATURE_HEADER,
	API_KEY_PREFIX,
	sha256Hex,
	hmacSha256Hex,
	timingSafeEqualStr,
	canonicalJson,
	hashApiKey,
	generateApiKey,
	describeApiKey,
	looksLikeApiKey,
	hashPassword,
	verifyPassword,
};
