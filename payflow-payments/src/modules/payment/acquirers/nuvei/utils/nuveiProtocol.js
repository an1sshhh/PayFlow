const crypto = require('crypto');

const { FAILURE_SOURCES, FAILURE_STEPS } = require('../../../failureClassifier.js');

// ---------------------------------------------------------------------------
// Nuvei (ex-SafeCharge) protocol layer, shared by the non-seamless (Cashier
// hosted payment page) and seamless (REST Direct API) clients.
//
// Both flows sit on the same gateway: one SHA-256 checksum scheme, one REST
// namespace (`/ppp/api/v1/*.do`), one transaction vocabulary
// (APPROVED / DECLINED / PENDING / ERROR / REDIRECT) and one asynchronous
// notification format (the DMN). That shared surface lives here rather than
// being duplicated in both clients — the same reason
// `ccavenue/utils/ccavenueProtocol.js` exists. Flow-specific behaviour (what
// createOrder posts, how a 3DS step-up is surfaced) stays in each client.
//
// Two distinct checksum rules are in play and they are NOT interchangeable:
//   - REST API  : sha256(<ordered field values> + merchantSecretKey)
//   - Cashier   : sha256(merchantSecretKey + <ordered field values>)
// The secret moves from the tail to the head. `buildApiChecksum` and
// `buildCashierChecksum` below keep the two apart.
//
// TODO(go-live): confirm against the merchant's Nuvei account —
//   - BASE_URL: prod `https://secure.safecharge.com`, sandbox
//     `https://ppp-test.nuvei.com`.
//   - Credential field names: MERCHANT_ID, MERCHANT_SITE_ID, SECRET_KEY.
//   - The exact field order in every checksum below (Nuvei documents one order
//     per endpoint; a wrong order fails with errCode 1001 "Invalid checksum").
//   - Whether the account is provisioned for the Cashier redirect page
//     (`/ppp/purchase.do`, what this integration uses) or for Simply Connect /
//     the Web SDK, which would need an EJS view like `airwallex_checkout.ejs`
//     instead of a redirect.
// ---------------------------------------------------------------------------

// Production gateway. The sandbox is `https://ppp-test.nuvei.com`; both expose
// the same paths, so only the origin changes per environment.
const DEFAULT_BASE_URL = 'https://secure.safecharge.com';
const API_PATH = '/ppp/api/v1';
// Cashier (hosted payment page) entry point — the Nuvei equivalent of a Stripe
// Checkout Session URL. It is a plain GET, so it is handed back as a redirect.
const CASHIER_PATH = '/ppp/purchase.do';
// Cashier protocol version. 4.0.0 is the current documented version and is part
// of the checksum, so it cannot be dropped.
const CASHIER_VERSION = '4.0.0';

// `transactionStatus` (REST) / `Status` (DMN) vocabulary. Both surfaces use the
// same words, which is why one set of constants covers status checks, payments
// and notifications.
const NUVEI_SUCCESS_STATUSES = ['APPROVED'];
const NUVEI_PENDING_STATUSES = ['PENDING', 'REDIRECT', 'IN_PROGRESS'];
const NUVEI_FAILURE_STATUSES = ['DECLINED', 'ERROR', 'FAIL', 'FAILED'];

// Refund (`transactionType: 'Credit'`) statuses. Nuvei answers a refund request
// synchronously with APPROVED/DECLINED/ERROR, but a refund can also be left
// PENDING for asynchronous APMs, which is why refunds are reconciled rather
// than trusted from the create response alone.
const NUVEI_REFUND_SUCCESS_STATUSES = ['APPROVED'];
const NUVEI_REFUND_FAILURE_STATUSES = ['DECLINED', 'ERROR', 'FAIL', 'FAILED'];
const NUVEI_REFUND_PENDING_STATUSES = ['PENDING', 'IN_PROGRESS'];

/**
 * Resolves the gateway origin for a merchant, trailing slash stripped so paths
 * can be concatenated safely.
 * @param {object} [credential] - merchant acquirer credential
 * @returns {string} gateway origin, e.g. `https://ppp-test.nuvei.com`
 */
function resolveBaseUrl(credential = {}) {
	return String(credential.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
}

/**
 * Builds a REST endpoint URL, honouring a per-endpoint credential override.
 * @param {object} credential - merchant acquirer credential
 * @param {string} endpoint - endpoint file name, e.g. `payment.do`
 * @param {string} [overrideKey] - credential key that overrides the full URL
 * @returns {string} absolute endpoint URL
 */
function apiUrl(credential = {}, endpoint, overrideKey) {
	if (overrideKey && credential[overrideKey]) {
		return credential[overrideKey];
	}
	return `${resolveBaseUrl(credential)}${API_PATH}/${endpoint}`;
}

/**
 * Nuvei timestamps are `YYYY-MM-DD.HH:mm:ss` in UTC and are part of most
 * checksums, so the value sent and the value hashed must be the same string.
 * @param {Date} [date] - instant to format; defaults to now
 * @returns {string} formatted timestamp
 */
function nuveiTimestamp(date = new Date()) {
	const pad = (n) => String(n).padStart(2, '0');
	return (
		`${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}.` +
		`${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
	);
}

/**
 * SHA-256 hex digest — the only digest Nuvei uses for checksums.
 * @param {string} value - string to hash
 * @returns {string} lower-case hex digest
 */
function sha256(value) {
	return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/**
 * REST API checksum: `sha256(<values in the documented order> + secretKey)`.
 * Null/undefined members are hashed as the empty string, matching Nuvei's rule
 * that an omitted optional field contributes nothing to the concatenation.
 * @param {Array<string|number|null|undefined>} values - ordered field values
 * @param {string} secretKey - merchant secret key
 * @returns {string} checksum
 */
function buildApiChecksum(values, secretKey) {
	return sha256(`${values.map((value) => (value == null ? '' : String(value))).join('')}${secretKey}`);
}

/**
 * Cashier checksum: `sha256(secretKey + <values in the order they are sent>)`.
 * Note the secret is the PREFIX here, unlike the REST rule above.
 * @param {string} secretKey - merchant secret key
 * @param {Array<string|number|null|undefined>} values - ordered request values
 * @returns {string} checksum
 */
function buildCashierChecksum(secretKey, values) {
	return sha256(`${secretKey}${values.map((value) => (value == null ? '' : String(value))).join('')}`);
}

/**
 * Formats an amount the way Nuvei expects it: a MAJOR-unit decimal string with
 * two places (`"49.90"`), never minor units.
 *
 * Zero-decimal (JPY) and three-decimal (KWD/BHD) currencies are deliberately
 * NOT special-cased — `toFixed(2)` is what Nuvei documents for the currencies
 * this integration was built against.
 * TODO(go-live): confirm the decimal precision Nuvei expects per settlement
 * currency before enabling a zero- or three-decimal currency.
 * @param {number|string} amount - amount in major units
 * @returns {string} two-decimal amount string
 */
function formatAmount(amount) {
	return Number(amount || 0).toFixed(2);
}

/**
 * Parses `"MM/YY"` or `"MM/YYYY"` into Nuvei's `expirationMonth` /
 * `expirationYear` pair. A two-digit year is expanded in the current century,
 * rolling forward when that would place the card more than 20 years in the past.
 * @param {string} expDate - expiry as collected on the host page
 * @returns {{ expirationMonth: string, expirationYear: string }}
 */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate || '')
		.replace(/\s+/g, '')
		.split('/');
	let year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const fullYear = currentCentury + parseInt(yearStr, 10);
		year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		year = parseInt(yearStr, 10);
	}
	return {
		expirationMonth: String(parseInt(month, 10)).padStart(2, '0'),
		expirationYear: String(year),
	};
}

/**
 * True when Nuvei reported the transaction as approved.
 * @param {string|null|undefined} status - transactionStatus / DMN Status
 * @returns {boolean}
 */
function isSuccessStatus(status) {
	return NUVEI_SUCCESS_STATUSES.includes(String(status || '').toUpperCase());
}

/**
 * True when Nuvei reported a terminal failure (declined or gateway error).
 * @param {string|null|undefined} status - transactionStatus / DMN Status
 * @returns {boolean}
 */
function isFailureStatus(status) {
	return NUVEI_FAILURE_STATUSES.includes(String(status || '').toUpperCase());
}

/**
 * Maps a Nuvei refund `transactionStatus` onto the app-level status stored on
 * the refund record. An unrecognised status reports as still pending rather
 * than failed, so a new Nuvei status cannot silently mark a good refund failed.
 * @param {string|null|undefined} status - Nuvei refund transactionStatus
 * @returns {string} REFUNDED | REFUND_FAILED | REFUND_PENDING
 */
function mapNuveiRefundStatus(status) {
	const normalised = String(status || '').toUpperCase();
	if (NUVEI_REFUND_SUCCESS_STATUSES.includes(normalised)) {
		return 'REFUNDED';
	}
	if (NUVEI_REFUND_FAILURE_STATUSES.includes(normalised)) {
		return 'REFUND_FAILED';
	}
	return 'REFUND_PENDING';
}

/**
 * Classifies a non-success Nuvei response into the shared failure_reason shape.
 *
 * Nuvei separates two error planes and they mean very different things:
 *   - `status: 'ERROR'` with `errCode`/`reason` — the REQUEST was rejected
 *     (bad checksum, unknown merchant site, malformed field). That is our bug
 *     or our configuration, hence OUR_END.
 *   - `transactionStatus: 'DECLINED'` with `gwErrorReason`/`paymentOption` detail
 *     — the issuer or the gateway declined a well-formed request, hence ACQUIRER.
 * `transactionStatus: 'ERROR'` sits in between: it is a gateway-side processing
 * error on an accepted request, so it is reported as ACQUIRER too.
 *
 * Nuvei's codes are proprietary (not ISO 8583), so an explicit message is always
 * passed — `describeIso8583` must not be allowed to guess at them.
 * @param {object} [payload] - Nuvei REST response or DMN body
 * @param {string} [defaultStep] - step recorded when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyNuveiFailure(payload = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const threeD = payload.paymentOption?.card?.threeD || {};
	const isRequestError = String(payload.status || '').toUpperCase() === 'ERROR' && !payload.transactionStatus;
	const code =
		payload.gwErrorCode ??
		payload.gwExtendedErrorCode ??
		payload.errCode ??
		payload.ErrCode ??
		payload.ExErrCode ??
		payload.transactionStatus ??
		payload.Status ??
		null;
	const message =
		payload.gwErrorReason ||
		payload.reason ||
		payload.Reason ||
		payload.errorDescription ||
		payload.paymentOption?.card?.threeD?.errorDescription ||
		threeD.result ||
		'Payment failed at Nuvei';

	// A 3DS failure is identifiable either from the authentication result Nuvei
	// echoes back (`threeD.result` is N/U/R for not-authenticated / unavailable /
	// rejected) or from an authentication-shaped message.
	const threeDResult = String(threeD.result || '').toUpperCase();
	const is3ds =
		['N', 'U', 'R'].includes(threeDResult) || /3-?d(s|\s?secure)|authenticat|acs|otp/i.test(String(message));

	let source = FAILURE_SOURCES.ACQUIRER;
	if (isRequestError) {
		source = FAILURE_SOURCES.OUR_END;
	} else if (/fraud|risk|blocked|blacklist/i.test(String(message))) {
		source = FAILURE_SOURCES.RISK;
	}

	return {
		source,
		code: code != null ? String(code) : null,
		message: String(message),
		step: is3ds ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

/**
 * Verifies a DMN (Direct Merchant Notification) against `advanceResponseChecksum`:
 * `sha256(secretKey + totalAmount + currency + responseTimeStamp +
 * PPP_TransactionID + Status + productId)`.
 *
 * Returns `false` — never throws — when the secret or the checksum is absent, so
 * an unsigned notification is reported as unverified rather than crashing the
 * webhook route. The length guard before `timingSafeEqual` is required: it
 * throws on unequal buffer lengths.
 *
 * TODO(go-live): confirm whether the merchant's DMN is configured to send
 * `advanceResponseChecksum` (the default) or only the legacy `responsechecksum`,
 * which hashes every response field in order instead.
 * @param {object} [params] - DMN parameters as posted by Nuvei
 * @param {string} [secretKey] - merchant secret key
 * @returns {boolean} true only when the checksum is present and matches
 */
function verifyDmnChecksum(params = {}, secretKey) {
	const received = params.advanceResponseChecksum || params.advanceresponsechecksum;
	if (!secretKey || !received) {
		return false;
	}
	const expected = sha256(
		`${secretKey}${params.totalAmount ?? ''}${params.currency ?? ''}${params.responseTimeStamp ?? ''}` +
			`${params.PPP_TransactionID ?? ''}${params.Status ?? ''}${params.productId ?? ''}`
	);
	const receivedStr = String(received).toLowerCase();
	if (expected.length !== receivedStr.length) {
		return false;
	}
	return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(receivedStr));
}

module.exports = {
	API_PATH,
	CASHIER_PATH,
	CASHIER_VERSION,
	DEFAULT_BASE_URL,
	NUVEI_FAILURE_STATUSES,
	NUVEI_PENDING_STATUSES,
	NUVEI_REFUND_FAILURE_STATUSES,
	NUVEI_REFUND_PENDING_STATUSES,
	NUVEI_REFUND_SUCCESS_STATUSES,
	NUVEI_SUCCESS_STATUSES,
	apiUrl,
	buildApiChecksum,
	buildCashierChecksum,
	classifyNuveiFailure,
	formatAmount,
	isFailureStatus,
	isSuccessStatus,
	mapNuveiRefundStatus,
	nuveiTimestamp,
	parseExpiry,
	resolveBaseUrl,
	sha256,
	verifyDmnChecksum,
};
