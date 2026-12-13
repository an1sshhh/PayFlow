const MASK = '***';

// Keys whose values never reach a log line, an activity log entry or a stored job error.
const SENSITIVE_KEYS = new Set([
	'password',
	'currentpassword',
	'newpassword',
	'passwordhash',
	'secret',
	'previoussecret',
	'keyhash',
	'apikey',
	'x-api-key',
	'x-merchant-secret',
	'authorization',
	'cookie',
	'set-cookie',
	'token',
	'accesstoken',
	'refreshtoken',
	'locktoken',
	'cardnumber',
	'pan',
	'cvv',
	'cvc',
	'otp',
	'pin',
	// acquirer credentials (Razorpay), should they ever reach a log line
	'keysecret',
	'key_secret',
	'webhooksecret',
	'webhook_secret',
	// master key of the encrypted merchant gateway credentials (`secret` above covers their box)
	'gateway_credentials_key',
	'gatewaycredentialskey',
]);

// Keys that are shown partially: enough to recognise the value, not enough to use it.
const PARTIAL_KEYS = new Set(['email', 'phone', 'upivpa', 'contact', 'vpa']);

const API_KEY_PATTERN = /pf_sk_[0-9A-Za-z]{8,}/g;
const WEBHOOK_SECRET_PATTERN = /whsec_[0-9A-Za-z]{8,}/g;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9\-._~+/]+=*/g;
// A card number wherever it appears in free text or under an unexpected key: 13-19 digits that
// pass the Luhn check keep only their last four.
const CARD_NUMBER_PATTERN = /\b\d{13,19}\b/g;
const MAX_DEPTH = 8;

function passesLuhn(digits) {
	let sum = 0;
	let double = false;
	for (let i = digits.length - 1; i >= 0; i--) {
		let digit = digits.charCodeAt(i) - 48;
		if (double) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
		double = !double;
	}
	return sum % 10 === 0;
}

function maskString(value) {
	return value
		.replace(CARD_NUMBER_PATTERN, (match) => (passesLuhn(match) ? `${MASK}${match.slice(-4)}` : match))
		.replace(API_KEY_PATTERN, (match) => `${match.slice(0, 10)}${MASK}`)
		.replace(WEBHOOK_SECRET_PATTERN, (match) => `${match.slice(0, 8)}${MASK}`)
		.replace(BEARER_PATTERN, `Bearer ${MASK}`);
}

function maskPartially(value) {
	if (typeof value !== 'string' || value.length === 0) return value;
	const at = value.indexOf('@');
	if (at > 0) return `${value.slice(0, Math.min(2, at))}${MASK}${value.slice(at)}`;
	if (value.length <= 4) return MASK;
	return `${MASK}${value.slice(-4)}`;
}

/**
 * Returns a deep copy of `value` that is safe to log: secrets are replaced by `***`, personal
 * identifiers are shortened, and API keys / webhook secrets / bearer tokens inside free text are
 * cut. Never mutates its input and never throws.
 *
 * @param {*} value anything (object, array, string, Error, ...)
 * @returns {*} masked copy
 */
function maskSensitiveData(value, depth = 0) {
	try {
		if (value === null || value === undefined) return value;
		if (typeof value === 'string') return maskString(value);
		if (typeof value !== 'object') return value;
		if (value instanceof Date) return value;
		if (value instanceof Error) return { name: value.name, message: maskString(String(value.message)) };
		if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;
		if (depth >= MAX_DEPTH) return '[Truncated]';
		if (Array.isArray(value)) return value.map((item) => maskSensitiveData(item, depth + 1));
		if (typeof value.toJSON === 'function' && value.$__ !== undefined) {
			return maskSensitiveData(value.toJSON(), depth);
		}

		const output = {};
		for (const [key, item] of Object.entries(value)) {
			const normalized = key.toLowerCase();
			if (SENSITIVE_KEYS.has(normalized)) {
				output[key] = MASK;
			} else if (PARTIAL_KEYS.has(normalized)) {
				output[key] = maskPartially(item);
			} else {
				output[key] = maskSensitiveData(item, depth + 1);
			}
		}
		return output;
	} catch {
		return '[Unserializable]';
	}
}

module.exports = { maskSensitiveData, MASK };
