/**
 * Smart masking utility for PII and sensitive data
 */

const { isIP } = require('node:net');

// Financial Data patterns (separated for full masking)
const FINANCIAL_FIELD_PATTERNS = [
	/card.*number/i,
	/card.*no/i,
	/cvv/i,
	/cvc/i,
	/expiry/i,
	/account.*number/i,
	/routing.*number/i,
	/iban/i,
	/swift/i,
	/pin/i,
	/authcode/i,
	/panmask/i,
	/pan/i,
	/cardholder/i,
	/expirymonth/i,
	/expiryyear/i,
	/expiry/i,
	/expmonth/i,
	/expyear/i,
	/exp_date/i,
	/expdate/i,
	/exp_month/i,
	/exp_year/i,
	/ccnumber/i,
	/ccno/i,
	/ccv/i,
	/cvc2/i,
	/cc_expiry/i,
	/cc_exp_date/i,
	/cc_expiry_month/i,
	/cc_expiry_year/i,
	/month/i,
	/year/i,
	/expdate/i,
	/emonth/i,
	/eyear/i,
	/rrn/i,
	/terminalid/i,
	/cardinfo/i,
	// Card verification value. `cvv` / `cvc` above miss the names the acquirer
	// APIs actually use: Cybersource REST sends `securityCode`, the Simple Order
	// API and several others send `cvn`. A CVV must never be stored, logs
	// included (PCI DSS 3.2), and one was found in the Cybersource request log.
	/security[_\s-]*code/i,
	/securitycode/i,
	/cvn/i,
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
	/contact/i,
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
	// /customparams/i,
	/bankname/i,
	/bankcountrycode/i,
	/client_public_rsa/i,
	/client_private_rsa/i,
	/payflow_private_rsa/i,
	/payflow_public_rsa/i,
	// RSA Keys - camelCase
	/clientPublicRsa/i,
	/clientPrivateRsa/i,
	/payflowPrivateRsa/i,
	/payflowPublicRsa/i,

	// RSA Keys - kebab-case
	/client-public-rsa/i,
	/client-private-rsa/i,
	/payflow-private-rsa/i,
	/payflow-public-rsa/i,

	// RSA Keys - PascalCase
	/ClientPublicRsa/i,
	/ClientPrivateRsa/i,
	/PayFlowPrivateRsa/i,
	/PayFlowPublicRsa/i,

	// General RSA key patterns with flexible separators
	/client[_\s-]*public[_\s-]*rsa/i,
	/client[_\s-]*private[_\s-]*rsa/i,
	/payflow[_\s-]*private[_\s-]*rsa/i,
	/payflow[_\s-]*public[_\s-]*rsa/i,

	/public[_\s-]*key/i,
	/private[_\s-]*key/i,

	/public[_\s-]*rsa/i,
	/private[_\s-]*rsa/i,

	/secret[_\s-]*key/i,
	/secret[_\s-]*rsa/i,

	/privatekey/i,
	/publickey/i,
	/secretkey/i,

	/private_rsa/i,
	/public_rsa/i,
	/secret_rsa/i,

	/iv/i,
	/IV/i,
	/Encryption IV/i,
	/encryption_iv/i,
	/encryptioniv/i,
	/encryption_key/i,
	/encryptionkey/i,
	/encryptionKey/i,
	/encryption-key/i,
	/encryptionKey/i,
	/encrypt_password/i,
	/encryptpassword/i,
	/encryptPassword/i,
	/encrypt-password/i,
	/merchant_aes_key/i,
	/merchantAesKey/i,
	/merchant-aes-key/i,
	/payflow_aes_key/i,
	/payflowAesKey/i,
	/payflow-aes-key/i,

	/passphrase/i,
	// Signing / key-derivation salts are secrets: PayU's `SALT` signs its
	// requests, `aes_salt` is the per-merchant AES IV. Whole merchant records
	// (with every acquirer credential) reach the refund logs, where PayU's SALT
	// was found in clear.
	/salt/i,

	/card_holder_name/i, // Add explicit pattern for card_holder_name
	/cardHolderName/i, // Add camelCase variant
	/card-holder-name/i, // Add kebab-case variant
	/payment_customer_name/i, // Add pattern for payment_customer_name
	/paymentCustomerName/i, // Add camelCase variant
	/payment-customer-name/i, // Add kebab-case variant
	/name/i,
	/hash_payload/i,
	// /^x-initialization-vector$/i,
];

const EXCLUDED_FIELD_PATTERNS = [
	/authenticationStatus/,
	/view_name/,
	/viewName/,
	/view-name/,
	// HyperPay AES-GCM webhook parameters — NOT secrets, needed for decryption debugging.
	// x-authentication-tag is a per-webhook GCM integrity tag (not a key/password).
	// x-initialization-vector is a per-webhook nonce (not a key/password).
	/^x-authentication-tag$/i,
	/^x-initialization-vector$/i,
	// Standard HTTP header (`Keep-Alive: timeout=5`). Its name contains "iv", which the IV pattern
	// would otherwise mask in every response-header log.
	/^keep-alive$/i,
	// Chrome client hint (`Sec-CH-UA-Mobile: ?0`). The "mobile" in its name is a boolean, not a phone number.
	/^sec-ch-ua-mobile$/i,
];

// Headers that stay readable while every value in them is an IP, and are masked like any other `address` key otherwise.
// The IP a merchant reports in X-Client-Ip-Address must be readable to trace requests rejected on IP (no order exists
// for those), but the header is caller-controlled, so a value that is not an IP (a card number, an email) is still masked.
// Anchored on purpose: every other `address` key stays masked.
const READABLE_WHEN_IP_FIELD_PATTERNS = [/^x-client-ip-address$/i];

/**
 * True when a comma-separated header value holds only IP addresses.
 * @param {string} value - The header value
 * @returns {boolean}
 */
function isIpList(value) {
	return value.split(',').every((part) => isIP(part.trim()) !== 0);
}

// Email pattern for string-based masking
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g;

// Phone pattern for string-based masking (improved to handle various formats)
const PHONE_PATTERN = /\b(?:\+?1[-.\s]?)?\(?(\d{3})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})\b/g;

// Credit card pattern for string-based masking
const CARD_PATTERN = /\b(?:\d{4}[-\s]?){3}\d{4}\b/g;

// URL pattern for masking sensitive URLs
// const URL_PATTERN = /(https?:\/\/[^\s;]+)/g;

// Key-value pair pattern for masking in query strings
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

	if (
		typeof value === 'string' &&
		READABLE_WHEN_IP_FIELD_PATTERNS.some((pattern) => pattern.test(key)) &&
		isIpList(value)
	) {
		return value;
	}

	// Check if the key should be excluded from masking (whitelist check first)
	const isExcludedKey = EXCLUDED_FIELD_PATTERNS.some((pattern) => pattern.test(key));
	if (isExcludedKey) {
		// If it's an object, still process nested values
		if (typeof value === 'object' && value !== null) {
			return maskObject(value);
		}
		return value;
	}

	// Check if the key matches financial data patterns (for full masking)
	const isFinancialKey = FINANCIAL_FIELD_PATTERNS.some((pattern) => pattern.test(key));

	// Check if the key matches sensitive patterns
	const isSensitiveKey = SENSITIVE_FIELD_PATTERNS.some((pattern) => pattern.test(key));

	if (typeof value === 'string') {
		if (isFinancialKey) {
			return maskString(value); // Use smart masking instead of full asterisks
		}
		if (isSensitiveKey) {
			return maskString(value);
		}
		// A serialised JSON payload nested under a non-sensitive key (e.g. a
		// webhook's `rawBody`) would otherwise only get regex masking, leaking
		// every field inside it — NGenius' authResponse.authorizationCode was
		// found in clear this way. Parse it and mask it key-by-key.
		const maskedJson = maskJsonString(value);
		if (maskedJson !== undefined) {
			return maskedJson;
		}
		// Apply string-based pattern masking even if key is not sensitive
		return maskStringPatterns(value);
	}

	if (typeof value === 'number' && (isFinancialKey || isSensitiveKey)) {
		const numStr = value.toString();
		return maskString(numStr);
	}

	if (typeof value === 'object' && value !== null) {
		return maskObject(value);
	}

	return isFinancialKey || isSensitiveKey ? '***' : value;
}

/**
 * Masks a string holding a serialised JSON object or array.
 * @param {string} str - The candidate JSON string
 * @returns {string|undefined} The masked, re-serialised JSON, or undefined when
 * the string is not a JSON object/array
 */
function maskJsonString(str) {
	const trimmed = str.trim();
	if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
		return undefined;
	}
	try {
		const parsed = JSON.parse(trimmed);
		if (typeof parsed !== 'object' || parsed === null) {
			return undefined;
		}
		return JSON.stringify(maskObject(parsed));
	} catch {
		return undefined;
	}
}

/**
 * Masks string values with smart length handling
 * @param {string} str - The string to mask
 * @returns {string} The masked string
 */
function maskString(str) {
	if (!str || str.length <= 4) {
		return '*'.repeat(str.length || 0);
	}

	if (str.length <= 6) {
		return str.charAt(0) + '*'.repeat(str.length - 2) + str.charAt(str.length - 1);
	}

	// For strings longer than 10 characters, use first3********last3 format
	if (str.length > 10) {
		return str.substring(0, 3) + '********' + str.substring(str.length - 3);
	}

	// For strings 7-10 characters, use first2****last2 format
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
			const maskedLocal = maskString(localPart); // Use smart masking
			return `${maskedLocal}@${domain}`;
		})
		.replace(PHONE_PATTERN, (match) => {
			// Keep format but mask digits smartly
			if (match.length > 10) {
				const digitsOnly = match.replace(/\D/g, '');
				const maskedDigits = maskString(digitsOnly);
				return match.replace(/\d/g, () => maskedDigits.charAt(0) || '*');
			}
			return match.replace(/\d/g, '*');
		})
		.replace(CARD_PATTERN, (match) => {
			// For card numbers, always show first 4 and last 4
			const cleanCard = match.replace(/[-\s]/g, '');
			if (cleanCard.length >= 8) {
				return cleanCard.substring(0, 4) + '********' + cleanCard.substring(cleanCard.length - 4);
			}
			return maskString(match);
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
	EXCLUDED_FIELD_PATTERNS,
};
