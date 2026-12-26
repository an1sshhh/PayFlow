/**
 * Smart masking utility for PII and sensitive data
 */

// Financial Data patterns (separated for full masking)
const FINANCIAL_FIELD_PATTERNS = [
	/card.*number/i,
	/card.*no/i,
	/cvv/i,
	/cvc/i,
	/expiry/i,
	/account.*number/i,
	/account.*no\b/i,
	/acc_no/i,
	/acc.*number/i,
	/bank.*acc/i,
	/ifsc/i,
	/routing.*number/i,
	/iban/i,
	/swift/i,
	/pin/i,
	/authcode/i,
	/panmask/i,
	/pan(?!el)/i, // negative lookahead avoids matching 'panel' fields
	/cardholder/i,
	/expirymonth/i,
	/expiryyear/i,
	/rrn/i,
	/terminalid/i,
	/cardinfo/i,
];

// Configurable patterns for sensitive field detection
const SENSITIVE_FIELD_PATTERNS = [
	// PII Data
	/customer.*info/i,
	/first.*name/i,
	/last.*name/i,
	/full.*name/i,
	/email/i,
	/phone/i,
	/mobile/i,
	/address/i,
	/ssn/i,
	/social.*security/i,
	/date.*of.*birth/i,
	/dob/i,
	/passport/i,
	/license/i,

	// API Keys and Tokens
	/api.*key/i,
	/apikey/i,
	/secret/i,
	/token/i,
	/password/i,
	/pwd/i,
	/auth_token/i,
	/authcode/i,
	/bearer/i,
	/credential/i,
	/key/i,
	/sessionorderid/i,
	/oauth/i,
	/oauth_token/i,
	/access_token/i,
	/refresh_token/i,
	/id_token/i,
	/jwt/i,
	/bearer_token/i,
	/authorization/i,
	/authorization_code/i,
	/authentication/i,
	/authenticator/i,
	/login_token/i,
	/session_token/i,
	/sessionid/i,
	/session_id/i,
	/user_token/i,
	/user_secret/i,
	/user_credential/i,
	/api_token/i,
	/api_secret/i,
	/client_secret/i,
	/client_token/i,
	/app_secret/i,
	/app_token/i,

	// Custom patterns
	/customer_first_name/i,
	/customer_last_name/i,
	/customer_email/i,
	/customer_mobile/i,
	/merchantorderid/i,
	/bankname/i,
	/bankcountrycode/i,
];

// Credential/secret patterns that must be FULLY redacted to a constant value.
// Unlike PII (which keeps a few characters for recognisability), secrets must
// leak neither their length nor any edge characters, so these are replaced with
// a fixed-length placeholder regardless of the underlying value.
const CREDENTIAL_FIELD_PATTERNS = [
	/password/i,
	/passwd/i,
	/pwd/i,
	/passcode/i,
	/secret/i,
	/\btoken\b/i,
	/_token/i,
	/token_/i,
	/api.*key/i,
	/apikey/i,
	/private.*key/i,
	/access.*key/i,
	/secret.*key/i,
	/bearer/i,
	/credential/i,
	/oauth/i,
	/\bjwt\b/i,
	/session.*id/i,
	/sessionid/i,
	/authorization/i,
];

// Constant placeholder for fully-redacted secrets — fixed length, no leakage.
const REDACTED = '[REDACTED]';

// Email pattern for string-based masking
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g;

// Phone pattern for string-based masking (improved to handle various formats)
const PHONE_PATTERN = /\b(?:\+?1[-.\s]?)?\(?(\d{3})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})\b/g;

// Credit card pattern for string-based masking
const CARD_PATTERN = /\b(?:\d{4}[-\s]?){3}\d{4}\b/g;

const KEY_VALUE_PATTERN = /(\w+)=([^;&\s]+)/g; //NOSONAR

/**
 * Masks a value based on its type and content
 * @param {any} value - The value to mask
 * @param {string} key - The key name for context
 * @returns {any} The masked value
 */
function maskValue(value, key = '') {
	if (value === null || value === undefined) {
		return value;
	}

	// Date objects must be stringified before the generic object check below
	// because typeof value === 'object' for Date, but Object.entries(date)
	// returns [] (no own enumerable properties), causing maskObject to return
	// {} and silently dropping the date from the audit trail.
	if (value instanceof Date) {
		// Guard against Invalid Date — though unlikely in practice (Mongoose
		// validates Date fields), toISOString() throws RangeError on Invalid Date.
		return isNaN(value.getTime()) ? String(value) : value.toISOString();
	}

	// Credentials/secrets are fully redacted before any other rule — never
	// preserve length or edge characters for passwords, tokens, secrets, etc.
	const isCredentialKey = CREDENTIAL_FIELD_PATTERNS.some((pattern) => pattern.test(key));
	if (isCredentialKey) {
		return REDACTED;
	}

	// Check if the key matches financial data patterns (for full masking)
	const isFinancialKey = FINANCIAL_FIELD_PATTERNS.some((pattern) => pattern.test(key));

	// Check if the key matches sensitive patterns
	const isSensitiveKey = SENSITIVE_FIELD_PATTERNS.some((pattern) => pattern.test(key));

	if (typeof value === 'string') {
		if (isFinancialKey) {
			return '*'.repeat(value.length || 3); // Dynamic length masking for financial data
		}
		if (isSensitiveKey) {
			return maskString(value);
		}
		// Apply string-based pattern masking even if key is not sensitive
		return maskStringPatterns(value);
	}

	if (typeof value === 'number' && (isFinancialKey || isSensitiveKey)) {
		if (isFinancialKey) {
			return '*'.repeat(value.toString().length); // Dynamic length masking for financial numbers
		}
		return '***';
	}

	if (typeof value === 'object' && value !== null) {
		return maskObject(value);
	}

	return isFinancialKey || isSensitiveKey ? '***' : value;
}

/**
 * Masks string values
 * @param {string} str - The string to mask
 * @returns {string} The masked string
 */
function maskString(str) {
	if (!str || str.length <= 2) {
		return '***';
	}

	if (str.length <= 6) {
		return str.charAt(0) + '*'.repeat(str.length - 2) + str.charAt(str.length - 1);
	}

	return str.substring(0, 2) + '*'.repeat(str.length - 4) + str.substring(str.length - 2);
}

/**
 * Applies pattern-based masking to strings
 * @param {string} str - The string to check and mask
 * @returns {string} The string with masked patterns
 */
function maskStringPatterns(str) {
	return str
		.replace(EMAIL_PATTERN, (match) => {
			const [localPart, domain] = match.split('@');
			const maskedLocal = localPart.length > 2 ? localPart.substring(0, 2) + '*'.repeat(localPart.length - 2) : '***';
			return `${maskedLocal}@${domain}`;
		})
		.replace(PHONE_PATTERN, (match) => {
			return match.replace(/\d/g, '*');
		})
		.replace(CARD_PATTERN, (match) => {
			return match.substring(0, 4) + '*'.repeat(match.length - 8) + match.substring(match.length - 4);
		})
		.replace(KEY_VALUE_PATTERN, (match, key) => {
			// Check if key is sensitive
			const isSensitiveKey = SENSITIVE_FIELD_PATTERNS.some((pattern) => pattern.test(key));
			if (isSensitiveKey) {
				return `${key}=***`;
			}
			return match;
		});
}

/**
 * Recursively masks sensitive data in objects
 * @param {object} obj - The object to mask
 * @returns {object} The object with masked sensitive data
 */
function maskObject(obj) {
	if (Array.isArray(obj)) {
		return obj.map((item) => maskValue(item));
	}

	const maskedObj = {};
	for (const [key, value] of Object.entries(obj)) {
		maskedObj[key] = maskValue(value, key);
	}

	return maskedObj;
}

/**
 * Main function to mask sensitive data in any input
 * @param {any} data - The data to mask (string, object, or other types)
 * @returns {any} The masked data
 */
function maskSensitiveData(data) {
	try {
		if (typeof data === 'string') {
			// Try to parse as JSON first
			try {
				const parsed = JSON.parse(data);
				const masked = maskObject(parsed);
				return JSON.stringify(masked);
			} catch {
				// If not JSON, apply string pattern masking
				return maskStringPatterns(data);
			}
		}

		if (typeof data === 'object' && data !== null) {
			return maskObject(data);
		}

		return data;
	} catch (error) {
		console.error('Error in maskSensitiveData:', error);
		return '[MASKING_ERROR]';
	}
}

module.exports = {
	maskSensitiveData,
	maskValue,
	maskString,
	maskObject,
	SENSITIVE_FIELD_PATTERNS,
	FINANCIAL_FIELD_PATTERNS,
};
