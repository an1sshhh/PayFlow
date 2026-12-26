const crypto = require('crypto');

const axios = require('../../../../../shared/axios/axiosLogger.js');
const { logType } = require('../../../../../shared/loggers/types.js');
const { extraLogger } = require('../../../../../shared/utils/logger.js');
const { FAILURE_SOURCES, FAILURE_STEPS } = require('../../../failureClassifier.js');
const { AcqName } = require('../../acqNames.js');

// ---------------------------------------------------------------------------
// CCAvenue protocol layer, shared by the non-seamless (hosted redirect) and
// seamless (S2S card) clients.
//
// Everything in here is checkout-flow agnostic: one crypto scheme, one merchant
// API ("DoWebTrans"), one status vocabulary. Both clients speak it identically,
// so it lives here rather than being duplicated — the same reason
// payglocal/utils/jwtHelper.js is shared by its two clients. Flow-specific
// behaviour (what createOrder posts, how a 3DS step-up is surfaced) stays in
// each client.
//
// Every DoWebTrans command is the same envelope: an x-www-form-urlencoded POST
// carrying the AES-encrypted JSON request in `enc_request`. The reply is a
// URL-encoded query string — `status=0` means accepted and `enc_response` holds
// the encrypted JSON result; any other status means `enc_response` is a
// plain-text error instead of ciphertext.
// ---------------------------------------------------------------------------

// Path of the DoWebTrans servlet, appended to a derived API origin. Status and
// refund share the one servlet, so both resolve to the same endpoint.
const API_SERVLET_PATH = '/apis/servlet/DoWebTrans';
// The two order-status commands documented in CCAvenue's integration kit. They
// differ in the accepted lookup key and in the captured-payment word they
// return (see the vocabulary block below):
//   - orderStatusTracker accepts order_no and/or reference_no; the NSL client
//     uses it.
//   - orderLookup (the documented Order Lookup API) keys on order_no — and on
//     reference_no too, verified on the sandbox — and answers 'Shipped' for a
//     captured payment; the SL client uses it.
const COMMAND_ORDER_STATUS = 'orderStatusTracker';
const COMMAND_ORDER_LOOKUP = 'orderLookup';
const COMMAND_REFUND_ORDER = 'refundOrder';
// `status` value that means "request accepted"; anything else is a transport or
// authentication level rejection.
const API_STATUS_OK = '0';
// Result envelope keys CCAvenue wraps each command's payload in.
const ORDER_STATUS_ENVELOPE = 'Order_Status_Result';
const REFUND_ORDER_ENVELOPE = 'Refund_Order_Result';

// ---------------------------------------------------------------------------
// CCAvenue speaks THREE different `order_status` vocabularies for the same
// concept, and conflating them is the single easiest way to break this
// integration. All three were verified against the merchant's sandbox on
// 2026-08-06, and the captured-payment word differs in EVERY one:
//
//   Browser CALLBACK / webhook : Success     (plus Aborted | Failure | Invalid)
//   orderStatusTracker API     : Successful  (plus Initiated | Awaited | Timeout)
//   orderLookup API            : Shipped     (same pending/failure words)
//
// Cross-checked 5 paid orders by reference_no: orderLookup 'Shipped' ⇔
// orderStatusTracker 'Successful', 5/5, each with
// order_bank_response 'Transaction is Successful'. So `order_status ===
// 'Success'` reports every genuinely paid order as unpaid the moment status is
// checked through either API — decide success with isCcavenuePaymentSuccess().
//
// Note `order_capt_amt` exists ONLY on orderLookup; it is undefined on every
// orderStatusTracker reply, so it cannot be used for capture reconciliation on
// the status path. The tracker's field set is also state-dependent — an
// Initiated order omits order_bank_ref_no/order_gtw_id — so assume nothing is
// present.
// ---------------------------------------------------------------------------

// Payment captured, in any of the three vocabularies. 'Shipped' is CCAvenue's
// settled-PAYMENT state, never a refund.
const CCAVENUE_SUCCESS_STATUSES = ['Success', 'Successful', 'Shipped'];

// In flight — never terminal, never a failure.
const CCAVENUE_PENDING_STATUSES = ['Initiated', 'Awaited'];

// CCAvenue terminal failure `order_status` values. 'Aborted' means the customer
// abandoned/cancelled; 'Failure'/'Invalid'/'Timeout' are acquirer-side outcomes.
// Success and pending states never classify.
const CCAVENUE_FAILURE_STATUSES = ['Failure', 'Aborted', 'Invalid', 'Timeout'];

// Inner `status` of a result envelope: 0 = record found, 1 = not found.
const RESULT_STATUS_FOUND = 0;

// refundOrder's `refund_status`: 1 = rejected (with `reason`). 0 = accepted —
// rejection was verified on the sandbox 2026-08-06 (refund_status: 1 with an
// alphanumeric-reference reason) and acceptance was confirmed LIVE on
// 2026-08-10 (an accepted refund returned `{ reason: '', refund_status: 0 }`).
const REFUND_STATUS_REJECTED = 1;

/**
 * True when a decrypted CCAvenue response reports a captured payment, in either
 * vocabulary. Always use this instead of comparing `order_status` to a literal.
 * @param {object} statusResp - Decrypted CCAvenue response.
 * @returns {boolean} True when the payment is captured.
 */
function isCcavenuePaymentSuccess(statusResp = {}) {
	return CCAVENUE_SUCCESS_STATUSES.includes(statusResp.order_status);
}

/**
 * True when CCAvenue reports the payment as still in flight, so the caller must
 * not treat the absence of success as a failure.
 * @param {object} statusResp - Decrypted CCAvenue response.
 * @returns {boolean} True when still pending.
 */
function isCcavenuePaymentPending(statusResp = {}) {
	return CCAVENUE_PENDING_STATUSES.includes(statusResp.order_status);
}

/**
 * CCAvenue's own transaction reference, whichever shape it arrived in.
 *
 * The browser callback calls it `tracking_id`; the orderStatusTracker API has no
 * such field and calls it `reference_no` (a NUMBER). Reading only `tracking_id`
 * means the API path never yields a reference, so `acquirer_transaction_id` is
 * never persisted and refunds — which are keyed on `reference_no` — become
 * impossible. Verified against the sandbox 2026-08-06.
 * @param {object} statusResp - Decrypted CCAvenue response.
 * @returns {string} The reference as a string, or '' when absent.
 */
function resolveTrackingId(statusResp = {}) {
	const reference = statusResp.tracking_id ?? statusResp.reference_no;
	return reference == null || reference === '' ? '' : String(reference);
}

/**
 * Coerces a refund reference into the only format CCAvenue accepts.
 *
 * `refund_ref_no` must be strictly alphanumeric: both `-` and `_` are rejected
 * with `"Refund reference number should be alphanumeric."` (verified against the
 * sandbox 2026-08-06). Our order references routinely contain hyphens, so a
 * reference built by concatenating one fails EVERY refund with a reason that
 * points at the format rather than at the cause.
 * @param {string} candidate - Proposed reference (may contain separators).
 * @param {number} maxLength - Cap applied after stripping, default 30.
 * @returns {string} Alphanumeric reference.
 */
function sanitizeRefundRefNo(candidate, maxLength = 30) {
	return String(candidate || '')
		.replace(/[^A-Za-z0-9]/g, '')
		.slice(0, maxLength);
}

// CCAvenue reports refund state through the order-level `order_status` of
// orderStatusTracker; it has no per-refund read endpoint. These are the values
// seen for refunded orders.
// TODO(go-live): confirm the exact refund-related order_status vocabulary with
// CCAvenue for the live merchant — unknown values deliberately stay pending.
// 'Shipped' is deliberately NOT here. In CCAvenue's vocabulary it means the
// *payment* settled, not that money went back — treating it as a refund success
// fabricates completed refunds and credits `refunded_amount` for a capture. It
// falls through to REFUND_PENDING like any other non-refund status.
const CCAVENUE_REFUND_SUCCESS_STATUSES = ['REFUNDED', '0'];
const CCAVENUE_REFUND_PARTIAL_STATUSES = ['PARTIALLY REFUNDED', 'PARTIAL REFUNDED'];
const CCAVENUE_REFUND_FAILURE_STATUSES = ['REFUND FAILED', 'REFUND DENIED', 'REFUND REJECTED'];

/**
 * Serialises a payload into CCAvenue's `key=value&key=value` request string.
 *
 * This is the plaintext format for the *checkout* hand-off (both the hosted
 * redirect and the seamless card post). The DoWebTrans merchant API instead
 * encrypts `JSON.stringify(payload)` — two plaintext formats feeding the same
 * cipher.
 * @param {object} data - Flat key/value payload.
 * @returns {string} `key=value&...` string.
 */
function generateString(data) {
	let str = '';
	for (const key in data) {
		str += `${key}=${data[key]}&`;
	}
	return str.replace(/&$/, '').trim();
}

// CCAvenue's `key=value&...` plaintext has no escaping of its own: an unescaped
// '&' or '=' in a merchant- or shopper-supplied value silently splits into extra
// fields, which at best corrupts the payload and at worst injects a field that
// appears later in the string (e.g. a coupon code carrying '&amount=1'). '%'
// must be escaped first so the substitutions stay reversible.
const CHECKOUT_ESCAPES = Object.freeze([
	['%', '%25'],
	['&', '%26'],
	['=', '%3D'],
]);

/**
 * Escapes a single checkout value so it cannot break `key=value&...` framing.
 * Null/undefined become '' rather than the literal string 'undefined'.
 * @param {*} value - Raw payload value.
 * @returns {string} Escaped value.
 */
function escapeCheckoutValue(value) {
	if (value == null) {
		return '';
	}
	let escaped = String(value);
	for (const [character, replacement] of CHECKOUT_ESCAPES) {
		escaped = escaped.split(character).join(replacement);
	}
	return escaped;
}

/**
 * Serialises a checkout payload into CCAvenue's `key=value&...` plaintext with
 * every value escaped. This is the ONLY safe way to frame a payload that mixes
 * our field names with shopper-supplied values (billing address, description,
 * coupon code) — the seamless client previously serialised raw values, so an
 * '&' inside a billing address split the payload into bogus fields CCAvenue
 * rejected with an HTML error page.
 * @param {object} payload - Flat `{ field: value }` map.
 * @returns {string} Escaped plaintext for encryptAES.
 */
function serializeCheckoutPayload(payload = {}) {
	return Object.keys(payload)
		.map((key) => `${key}=${escapeCheckoutValue(payload[key])}`)
		.join('&');
}

/**
 * Encrypts plaintext with CCAvenue's scheme: MD5(working key) as an AES-128-CBC
 * key under a fixed, hardcoded IV, hex-encoded out.
 *
 * There is no MAC and the IV never varies, so ciphertext this produces (or
 * accepts) is confidential but NOT authenticated — see decryptWithCandidateKeys.
 * @param {string} plainText - Text to encrypt.
 * @param {string} workingKey - Merchant working key.
 * @returns {string|null} Hex ciphertext, or null when encryption fails.
 */
function encryptAES(plainText, workingKey) {
	try {
		const m = crypto.createHash('md5');
		m.update(workingKey);
		const key = m.digest('binary');
		const keyBuffer = Buffer.from(key, 'binary');
		const iv = '\x00\x01\x02\x03\x04\x05\x06\x07\x08\x09\x0a\x0b\x0c\x0d\x0e\x0f';
		const cipher = crypto.createCipheriv('aes-128-cbc', keyBuffer, iv);
		let encoded = cipher.update(plainText, 'utf8', 'hex');
		encoded += cipher.final('hex');
		return encoded;
	} catch (error) {
		console.error('CCAvenue encryption error:', error.message);
		return null;
	}
}

/**
 * Decrypts CCAvenue hex ciphertext. Throws on a bad key or malformed input —
 * callers that try several keys must catch per attempt.
 * @param {string} encText - Hex ciphertext.
 * @param {string} workingKey - Merchant working key.
 * @returns {string} Decrypted UTF-8 plaintext.
 */
function decryptAES(encText, workingKey) {
	const m = crypto.createHash('md5');
	m.update(workingKey);
	const key = m.digest('binary');
	const keyBuffer = Buffer.from(key, 'binary');
	const iv = '\x00\x01\x02\x03\x04\x05\x06\x07\x08\x09\x0a\x0b\x0c\x0d\x0e\x0f';
	const decipher = crypto.createDecipheriv('aes-128-cbc', keyBuffer, iv);
	let decoded = decipher.update(encText, 'hex', 'utf8');
	decoded += decipher.final('utf8');
	return decoded;
}

/**
 * Parses a CCAvenue `key=value&...` reply into an object.
 * @param {string} queryString - Reply body.
 * @returns {object} Parsed key/value pairs.
 */
function queryStringToObject(queryString) {
	const result = {};
	if (!queryString) {
		return result;
	}
	for (const pair of String(queryString).split('&')) {
		if (!pair) {
			continue;
		}
		const separator = pair.indexOf('=');
		if (separator === -1) {
			result[pair] = '';
			continue;
		}
		const key = pair.slice(0, separator);
		result[key] = decodeURIComponent(pair.slice(separator + 1) || '');
	}
	return result;
}

/**
 * Decrypts a payload against candidate working keys, returning the parsed object
 * from the first key that yields a readable CCAvenue response.
 *
 * AES-CBC decryption under a wrong key usually throws on the padding check but
 * can occasionally produce bytes, so a result only counts when it looks like a
 * CCAvenue response (it carries `order_status` or `order_id`). Because the
 * scheme has no MAC, a successful decrypt proves key *selection*, not
 * authenticity — never treat it as proof the payload is genuine.
 * @param {string} encResp - Hex ciphertext from CCAvenue.
 * @param {string[]} candidateKeys - Working keys to try, in priority order.
 * @returns {object|null} Parsed payload, or null when no key fits.
 */
function decryptWithCandidateKeys(encResp, candidateKeys) {
	for (const key of candidateKeys) {
		try {
			const parsed = queryStringToObject(decryptAES(encResp, key));
			if (parsed && (parsed.order_status || parsed.order_id)) {
				return parsed;
			}
		} catch (_decryptErr) {
			// Wrong key for this payload — try the next one.
		}
	}
	return null;
}

/**
 * Resolves the DoWebTrans endpoint for a merchant.
 *
 * **The API host is not the checkout host.** Checkout `test.ccavenue.com` is
 * served by `apitest.ccavenue.com`, and `secure.ccavenue.com` by
 * `api.ccavenue.com`; posting a command to the checkout host 404s. Credentials
 * historically carried only the checkout `URL`, so the host is derived by
 * swapping the leading label when an explicit endpoint is absent — never
 * defaulted to `api.ccavenue.com`, which would send a sandbox or non-India
 * merchant's commands to India production.
 *
 * Note `STATUS_URL` only reaches orders created after it was configured:
 * statusCheck receives `order.acquirer_info`, a snapshot of the credential
 * copied onto the order at creation, so pre-existing orders fall through to
 * host derivation.
 * @param {object} credential - Contains { STATUS_URL, API_URL, URL } and
 *   optionally the seamless-only fields { SEAMLESS_URL, TRANSACTION_URL }.
 * @returns {string} Absolute DoWebTrans endpoint, or '' when underivable.
 */
function resolveApiUrl(credential = {}) {
	const explicit = credential.STATUS_URL || credential.API_URL;
	if (explicit) {
		return explicit;
	}

	try {
		// Seamless credentials may carry only SEAMLESS_URL / TRANSACTION_URL and no
		// plain `URL` (the seamless client's _resolveTransactionUrl accepts all
		// three), and all of them live on the same host family as the checkout
		// host, so each is a valid derivation base. Without the fallback the
		// DoWebTrans endpoint is underivable and the refund / status POST dies with
		// an invalid-URL transport error before it ever leaves this process.
		const checkout = new URL(credential.URL || credential.SEAMLESS_URL || credential.TRANSACTION_URL);
		const [label, ...rest] = checkout.hostname.split('.');
		const apiHost = [label === 'test' ? 'apitest' : 'api', ...rest].join('.');
		return `${checkout.protocol}//${apiHost}${API_SERVLET_PATH}`;
	} catch (_urlErr) {
		// No usable checkout URL to derive from. Returning '' makes the caller's
		// POST fail loudly as a transport error rather than silently addressing the
		// wrong CCAvenue region.
		return '';
	}
}

/**
 * CCAvenue's `reference_no` — its own transaction reference, returned as
 * `tracking_id` on the payment response and persisted as
 * `acquirer_transaction_id`. Required by refundOrder and (optionally)
 * orderStatusTracker.
 * @param {object} order - Order document.
 * @returns {string} reference_no, or '' when the payment response never landed.
 */
function resolveReferenceNo(order) {
	return order.acquirer_transaction_id || order.callbackdata?.tracking_id || order.temp_order_id || '';
}

/**
 * Maps a CCAvenue order-level status onto the app-level status stored on a
 * refund record. Anything unrecognised is reported as still pending rather than
 * failed, so a new CCAvenue status can never silently mark a good refund failed.
 * @param {string} status - Raw CCAvenue order_status.
 * @returns {string} REFUNDED | PARTIAL_REFUNDED | REFUND_FAILED | REFUND_PENDING
 */
function mapCcavenueRefundStatus(status) {
	const normalised = String(status ?? '')
		.toUpperCase()
		.trim();
	if (CCAVENUE_REFUND_SUCCESS_STATUSES.includes(normalised)) {
		return 'REFUNDED';
	}
	if (CCAVENUE_REFUND_PARTIAL_STATUSES.includes(normalised)) {
		return 'PARTIAL_REFUNDED';
	}
	if (CCAVENUE_REFUND_FAILURE_STATUSES.includes(normalised)) {
		return 'REFUND_FAILED';
	}
	return 'REFUND_PENDING';
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * CCAvenue decrypted response. CCAvenue's `status_code` is the bank response
 * code (often ISO 8583), so the shared classifier can backfill a description
 * when CCAvenue sends no `failure_message`/`status_message`. 'Aborted' is a
 * customer-side abandonment (USER); everything else is ACQUIRER. Step is '3DS'
 * when the failure is authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} statusResp - Decrypted CCAvenue response object.
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyCcavenueFailure(statusResp = {}) {
	const isAborted = statusResp.order_status === 'Aborted';
	const code = statusResp.status_code || null;
	const message =
		statusResp.failure_message ||
		statusResp.status_message ||
		(isAborted && code == null ? 'Transaction aborted by customer' : null);
	const is3dsFailure = ['T0', 'T2'].includes(String(code)) || /3-?d(s|\s?secure)|authenticat|otp/i.test(message || '');
	return {
		source: isAborted ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

/**
 * Parses a DoWebTrans HTTP body into the decrypted command result.
 * @param {string|object} responseData - Raw axios response body.
 * @param {string} envelopeKey - Result envelope key (e.g. Order_Status_Result).
 * @param {string} workingKey - Merchant working key for decryption.
 * @returns {object} { success, result, error, code, raw }
 */
function parseApiResponse(responseData, envelopeKey, workingKey) {
	if (responseData == null || responseData === '') {
		return { success: false, error: 'Empty response from CCAvenue', code: 'EMPTY_RESPONSE' };
	}

	// A well-formed reply is a query string; some error paths return JSON directly.
	const outer = typeof responseData === 'string' ? queryStringToObject(responseData) : responseData;
	const status = String(outer.status ?? '');
	const encResponse = outer.enc_response;

	if (status !== API_STATUS_OK) {
		return {
			success: false,
			// On a non-zero status enc_response is a plain-text reason, not ciphertext.
			error: encResponse || outer.enc_error_desc || `CCAvenue API returned status ${status || 'unknown'}`,
			code: outer.enc_error_code || `API_STATUS_${status || 'UNKNOWN'}`,
			raw: outer,
		};
	}

	if (!encResponse) {
		return {
			success: false,
			error: 'CCAvenue response contained no enc_response',
			code: 'NO_ENC_RESPONSE',
			raw: outer,
		};
	}

	let decoded;
	try {
		decoded = JSON.parse(decryptAES(encResponse, workingKey));
	} catch (error) {
		return { success: false, error: `Unable to read CCAvenue response: ${error.message}`, code: 'DECRYPT_FAILED' };
	}

	// CCAvenue wraps the payload in a per-command envelope; tolerate its absence.
	const result = decoded?.[envelopeKey] ?? decoded;
	return { success: true, result, raw: decoded };
}

/**
 * Calls a DoWebTrans command and returns the decrypted result envelope.
 *
 * `mode` only tags the axios logger metadata (Type.nonseamless / Type.seamless);
 * the endpoint, envelope and crypto are identical for both flows, because
 * DoWebTrans is an account-level merchant API and not part of either checkout.
 * @param {string} reqId - Request id for logging.
 * @param {object} order - Order document (for the axios logger's metadata).
 * @param {object} credential - Contains { WORKING_KEY, ACCESS_CODE, STATUS_URL }.
 * @param {object} options - { command, envelopeKey, step, payload, mode, evaluateResponse }.
 * @returns {Promise<object>} { success, result, error, code, raw, source }
 */
async function callDoWebTrans(
	reqId,
	order,
	credential,
	{ command, envelopeKey, step, payload, mode, evaluateResponse }
) {
	const { WORKING_KEY, ACCESS_CODE } = credential;
	if (!WORKING_KEY || !ACCESS_CODE) {
		return { success: false, error: 'Missing required CCAvenue credentials', code: 'MISSING_CREDENTIALS' };
	}

	const encRequest = encryptAES(JSON.stringify(payload), WORKING_KEY);
	if (!encRequest) {
		return { success: false, error: 'CCAvenue request encryption failed', code: 'ENCRYPTION_FAILED' };
	}

	// Log the plaintext request payload BEFORE encryption so it's visible in Kibana
	await extraLogger(
		reqId,
		order,
		{ command, payload },
		`ACQ_CCAVENUE_${(mode || '').toUpperCase()}_${step}_PlainReq`,
		logType.info
	);

	// Exactly five fields — CCAvenue rejects the request when a `version` field is
	// sent, verified against the sandbox.
	const form = new URLSearchParams({
		request_type: 'JSON',
		response_type: 'JSON',
		command,
		access_code: ACCESS_CODE,
		enc_request: encRequest,
	});

	// The axios logger's step classifier sees the raw body, so it is handed the
	// decrypted result rather than the ciphertext.
	const metadata = {
		reqId,
		order,
		name: AcqName.ccavenue,
		type: mode,
		steps: step,
	};
	if (evaluateResponse) {
		metadata.evaluateResponse = (responseData) =>
			evaluateResponse(parseApiResponse(responseData, envelopeKey, WORKING_KEY).result);
	}

	const response = await axios.post(resolveApiUrl(credential), form.toString(), {
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		metadata,
	});

	const parsed = parseApiResponse(response.data, envelopeKey, WORKING_KEY);

	// Log the decrypted response payload so it's visible in Kibana
	await extraLogger(
		reqId,
		order,
		{ command, decryptedResponse: parsed.result || parsed.raw },
		`ACQ_CCAVENUE_${(mode || '').toUpperCase()}_${step}_PlainRes`,
		logType.info
	);

	if (!parsed.success) {
		return {
			success: false,
			error: parsed.error,
			code: parsed.code || 'API_ERROR',
			raw: parsed.raw,
			source: FAILURE_SOURCES.ACQUIRER,
		};
	}
	return { success: true, result: parsed.result, raw: parsed.raw };
}

module.exports = {
	API_SERVLET_PATH,
	API_STATUS_OK,
	CCAVENUE_FAILURE_STATUSES,
	CCAVENUE_PENDING_STATUSES,
	CCAVENUE_SUCCESS_STATUSES,
	REFUND_STATUS_REJECTED,
	RESULT_STATUS_FOUND,
	isCcavenuePaymentPending,
	isCcavenuePaymentSuccess,
	resolveTrackingId,
	sanitizeRefundRefNo,
	CCAVENUE_REFUND_FAILURE_STATUSES,
	CCAVENUE_REFUND_PARTIAL_STATUSES,
	CCAVENUE_REFUND_SUCCESS_STATUSES,
	COMMAND_ORDER_LOOKUP,
	COMMAND_ORDER_STATUS,
	COMMAND_REFUND_ORDER,
	ORDER_STATUS_ENVELOPE,
	REFUND_ORDER_ENVELOPE,
	callDoWebTrans,
	classifyCcavenueFailure,
	decryptAES,
	decryptWithCandidateKeys,
	encryptAES,
	escapeCheckoutValue,
	generateString,
	mapCcavenueRefundStatus,
	serializeCheckoutPayload,
	parseApiResponse,
	queryStringToObject,
	resolveApiUrl,
	resolveReferenceNo,
};
