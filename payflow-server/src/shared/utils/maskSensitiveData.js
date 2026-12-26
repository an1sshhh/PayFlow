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
	'clientsecret',
	'webhooksecret',
	'webhook_secret',
	// master key of the encrypted merchant gateway credentials (`secret` above covers their box)
	'gateway_credentials_key',
	'gatewaycredentialskey',
]);

// Keys that are shown partially: enough to recognise the value, not enough to use it.
// A list of them is shortened item by item.
const PARTIAL_KEYS = new Set(['email', 'phone', 'upivpa', 'contact', 'vpa']);
// Shortened in log lines only. The activity log keeps them: an entry must show what was changed.
const LOG_PARTIAL_KEYS = new Set(['contactemail', 'blockedemails', 'blockedphones', 'blockedvpas']);

const API_KEY_PATTERN = /pf_sk_[0-9A-Za-z]{8,}/g;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9\-._~+/]+=*/g;
// The token of a hosted checkout link (ref_link, nextAction.url): whoever has it can open the page.
const URL_TOKEN_PATTERN = /([?&]token=)[^&#\s"'<>\\]+/gi;
// The part before the @ is bounded so that a long text without one stays cheap to scan.
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,}/g;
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

function maskString(value, audit = false) {
	const masked = value
		.replace(CARD_NUMBER_PATTERN, (match) => (passesLuhn(match) ? `${MASK}${match.slice(-4)}` : match))
		.replace(API_KEY_PATTERN, (match) => `${match.slice(0, 10)}${MASK}`)
		.replace(BEARER_PATTERN, `Bearer ${MASK}`)
		.replace(URL_TOKEN_PATTERN, `$1${MASK}`);
	return audit ? masked : masked.replace(EMAIL_PATTERN, (match) => maskPartially(match));
}

/** Shortens a personal identifier: `ab***@example.com`, `***3210`. */
function maskPartially(value, depth = 0, audit = false) {
	if (Array.isArray(value)) return value.map((item) => maskPartially(item, depth + 1, audit));
	if (typeof value === 'number') return maskPartially(String(value));
	if (typeof value === 'object') return maskValue(value, depth, audit);
	if (typeof value !== 'string' || value.length === 0) return value;
	const at = value.indexOf('@');
	if (at > 0) return `${value.slice(0, Math.min(2, at))}${MASK}${value.slice(at)}`;
	if (value.length <= 4) return MASK;
	return `${MASK}${value.slice(-4)}`;
}

/**
 * Returns a deep copy of `value` that is safe to log: secrets are replaced by `***`, personal
 * identifiers are shortened, and API keys, bearer tokens, checkout link tokens and email addresses
 * inside free text are cut. Never mutates its input and never throws.
 *
 * @param {*} value anything (object, array, string, Error, ...)
 * @returns {*} masked copy
 */
function maskSensitiveData(value) {
	return maskValue(value, 0, false);
}

/**
 * The same for an activity log entry: secrets never reach it, but the block lists, the contact email
 * and emails in text stay readable, so that before / after shows a real change.
 * @param {*} value
 * @returns {*} masked copy
 */
function maskForAudit(value) {
	return maskValue(value, 0, true);
}

/** @private */
function maskValue(value, depth, audit) {
	try {
		if (value === null || value === undefined) return value;
		if (typeof value === 'string') return maskString(value, audit);
		if (typeof value !== 'object') return value;
		if (value instanceof Date) return value;
		if (value instanceof Error) return { name: value.name, message: maskString(String(value.message), audit) };
		if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;
		if (depth >= MAX_DEPTH) return '[Truncated]';
		if (Array.isArray(value)) return value.map((item) => maskValue(item, depth + 1, audit));
		if (typeof value.toJSON === 'function' && value.$__ !== undefined) {
			return maskValue(value.toJSON(), depth, audit);
		}

		const output = {};
		for (const [key, item] of Object.entries(value)) {
			const normalized = key.toLowerCase();
			if (SENSITIVE_KEYS.has(normalized)) {
				output[key] = MASK;
			} else if (PARTIAL_KEYS.has(normalized) || (!audit && LOG_PARTIAL_KEYS.has(normalized))) {
				output[key] = maskPartially(item, depth + 1, audit);
			} else {
				output[key] = maskValue(item, depth + 1, audit);
			}
		}
		return output;
	} catch {
		return '[Unserializable]';
	}
}

module.exports = { maskSensitiveData, maskForAudit, maskString, MASK };
