const { hmacSha256Hex, timingSafeEqualStr } = require('../../src/shared/utils/crypto.js');

const callbackSecret = 'test_gateway_key';

/**
 * Builds a signature header value: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<rawBody>")>`.
 * Pass several secrets to emit one `v1=` per secret (multiple keys).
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
 *        300; 0 disables the timestamp check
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

	const toleranceSec = options.toleranceSec ?? 300;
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

module.exports = { callbackSecret, signPayload, verifySignature };
