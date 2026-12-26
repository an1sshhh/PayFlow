/**
 * Shared failure_reason classifier for payment acquirers.
 *
 * Standardises the acquirer failure classification (previously done inline in
 * the NGenius client) into the canonical `failure_reason` shape defined on the
 * orders model (`src/database/models/order.js`):
 * `{ source, code, message, action, step, raw }`.
 *
 * Two consumption sites:
 * 1. Direct `Order.updateOne({ failure_reason })` writes inside an acquirer
 *    client — build the object with `normalizeFailure()`.
 * 2. `statusCheck` / `createOrder` return objects — spread
 *    `toStatusFailureFields()` into their `data` so the generic persistence
 *    layer (`modules/payment/service.js` and `modules/order/service.js`) can
 *    read `failure_source` / `failure_code` / `failure_message` /
 *    `failure_action` / `failure_step` and write `failure_reason` itself.
 */

/**
 * Maps ISO 8583 bank response codes to human-readable decline reasons.
 * Acquirers do not always include a detailed error message — this fills the gap.
 * Source: https://docs.ngenius-payments.com/reference/error-codes-details
 * All keys are strings — acquirers return the result code as a string.
 * @type {Object<string, string>}
 */
const ISO_8583_MESSAGES = {
	'01': 'Refer to card issuer — customer should contact their bank or use another card',
	'02': 'Refer to card issuer (special condition) — customer should contact their bank',
	'03': 'Invalid merchant ID — merchant should verify their account number with their bank',
	'04': 'Pick up card — card reported lost or stolen, customer should use a different card',
	'05': 'Do not honour — security check failure, funds frozen or depleted',
	'06': 'General card error — customer should contact their bank or try an alternate card',
	'07': 'Pick up card (special condition) — card reported lost or stolen',
	'09': 'Request in progress — customer should retry later or contact their bank',
	12: 'Invalid transaction — check transaction details and retry',
	13: 'Invalid amount — amount field contains invalid characters',
	14: 'Invalid card number — card number does not exist',
	15: 'No issuer — card issuer does not exist, customer should use another card',
	19: 'Re-enter last transaction — transaction not processed, customer should retry',
	21: 'No action taken — customer should contact their bank or use a different card',
	22: 'Suspected malfunction — issuer could not be contacted, retry or use another card',
	23: 'Unacceptable transaction fee — customer should retry or use a different card',
	25: 'Unable to locate record — bank does not recognise card details, check and re-enter',
	30: 'Format error — invalid transaction format',
	31: 'Bank not supported by switch — issuer does not allow online transactions',
	33: 'Expired card — card expired or expiry date incorrect',
	34: 'Suspected fraud — customer should contact their bank immediately',
	35: 'Card acceptor contact acquirer — card may be lost or stolen',
	36: 'Restricted card — card reported lost or stolen, customer should contact their bank',
	37: 'Contact acquirer security — card may be lost or stolen',
	38: 'PIN tries exceeded — card blocked, customer should contact their bank',
	39: 'No credit account — card is not a credit account, customer should use a credit card',
	40: 'Function not supported — transaction type not supported by this card',
	41: 'Lost card — customer should use a different card and contact their bank',
	42: 'No universal account — account type mismatch, customer should use a different card',
	43: 'Stolen card — customer should use a different card and contact their bank',
	44: 'No investment account — invalid account type, customer should use another card',
	51: 'Insufficient funds — not enough funds, customer should use another card or top up',
	52: 'No cheque account — cheque account does not exist',
	53: 'No savings account — savings account does not exist',
	54: 'Expired card — card has expired, customer should use another card',
	55: 'Incorrect PIN — wrong PIN entered, customer should retry or use another card',
	56: 'No card record — card number does not exist, customer should verify card details',
	57: 'Function not permitted to cardholder — card not valid for this transaction',
	58: 'Function not permitted to terminal — transaction type not supported',
	59: 'Suspected fraud — customer should contact their bank',
	60: 'Acceptor contact acquirer — issuer declined, customer should contact their bank',
	61: 'Exceeds withdrawal limit — card limit exceeded, customer should use another card',
	62: 'Restricted card — card has restrictions, customer should contact their bank',
	63: 'Security violation — customer should use another card',
	64: 'Original amount incorrect — transaction amount mismatch',
	65: 'Exceeds withdrawal frequency limit — customer should try later or use another card',
	66: 'Acceptor contact acquirer security — security issue, merchant should contact acquirer',
	67: 'Capture card — suspected counterfeit card, customer should contact their bank',
	70: 'Contact card issuer',
	75: 'PIN tries exceeded — customer should contact their bank and use another card',
	76: 'Invalid or non-existent account — do not retry',
	78: 'Blocked card — first use not permitted without activation',
	82: 'CVV validation error — incorrect CVV, customer should check and re-enter',
	83: 'Invalid transaction — OTP authentication failed',
	85: 'No reason to decline',
	90: 'Cutoff in progress — temporary issuer issue, customer should retry later',
	91: 'Card issuer unavailable — issuer could not be contacted, customer should retry later',
	92: 'Unable to route transaction — routing issue, customer should retry or use another card',
	93: 'Transaction not permitted — possible legal or compliance violation',
	94: 'Duplicate transaction detected',
	96: 'System error — general system issue, customer should retry or use another card',
	N3: 'Cash service not available',
	N4: 'Cash request exceeds issuer limit',
	N7: 'CVV2 failure',
	T0: '3DS authentication failed',
	T2: '3DS authentication unavailable',
};

/**
 * Allowed values for `failure_reason.source` — mirrors the enum on the orders
 * model. Use these constants instead of raw strings in acquirer clients.
 * @type {Readonly<Object<string, string>>}
 */
const FAILURE_SOURCES = Object.freeze({
	ACQUIRER: 'ACQUIRER',
	OUR_END: 'OUR_END',
	RISK: 'RISK',
	USER: 'USER',
	UNKNOWN: 'UNKNOWN',
});

/**
 * Common pipeline steps used as `failure_reason.step` values. These are plain
 * strings (not a Mongoose enum) — keep new steps consistent with this list.
 * @type {Readonly<Object<string, string>>}
 */
const FAILURE_STEPS = Object.freeze({
	CREATE_ORDER: 'CREATE_ORDER',
	AUTHORIZATION: 'AUTHORIZATION',
	THREE_DS: '3DS',
	CAPTURE: 'CAPTURE',
	PAYMENT_RESPONSE: 'PAYMENT_RESPONSE',
	STATUS_CHECK: 'STATUS_CHECK',
	WEBHOOK: 'WEBHOOK',
	REDEEM_POINTS: 'REDEEM_POINTS',
	CANCEL_REDEEM: 'CANCEL_REDEEM',
});

/**
 * Describes a bank response code. Looks up `String(code)` first in the
 * optional per-acquirer `codeMap` override (for proprietary codes), then in
 * the shared ISO 8583 map. Never throws on null/undefined code.
 * @param {string|number|null|undefined} code - Bank/acquirer response code
 * @param {Object<string, string>} [codeMap] - Optional per-acquirer code map that takes precedence over ISO_8583_MESSAGES
 * @returns {{ message: string|null, action: string|null }} `action` is always null when the message comes from a map — the mapped strings already embed guidance
 */
function describeIso8583(code, codeMap) {
	if (code == null) {
		return { message: null, action: null };
	}
	const key = String(code);
	const message = (codeMap && codeMap[key]) || ISO_8583_MESSAGES[key] || null;
	return { message, action: null };
}

/**
 * Normalises a partial failure description into the canonical
 * `failure_reason` object stored on the orders model. Use this when an
 * acquirer client writes `failure_reason` directly via `Order.updateOne`.
 * @param {{ source?: string, code?: string|number, message?: string, action?: string, step?: string, raw?: object }} [input] - Partial failure details
 * @param {{ codeMap?: Object<string, string> }} [options] - Optional per-acquirer code map passed to describeIso8583
 * @returns {{ source: string, code: string|null, message: string|null, action: string|null, step: string|null, raw: object|null }}
 */
function normalizeFailure(input = {}, options = {}) {
	const validSources = Object.values(FAILURE_SOURCES);
	const source = validSources.includes(input.source) ? input.source : FAILURE_SOURCES.ACQUIRER;
	const code = input.code != null ? String(input.code) : null;
	const described = code != null ? describeIso8583(code, options.codeMap) : { message: null, action: null };
	return {
		source,
		code,
		message: input.message || described.message,
		action: input.action || described.action,
		step: input.step || null,
		raw: input.raw !== undefined ? input.raw : null,
	};
}

/**
 * Maps a partial failure description to the flat snake_case fields the
 * generic persistence layer consumes (`modules/payment/service.js` and
 * `modules/order/service.js` read these off `statusCheck`/`createOrder`
 * return `data` and build the stored `failure_reason` themselves — `raw` is
 * intentionally omitted, the generic layer sets it to null).
 * @param {{ source?: string, code?: string|number, message?: string, action?: string, step?: string, raw?: object }} [input] - Partial failure details
 * @param {{ codeMap?: Object<string, string> }} [options] - Optional per-acquirer code map passed to describeIso8583
 * @returns {{ failure_source: string, failure_code: string|null, failure_message: string|null, failure_action: string|null, failure_step: string|null }}
 */
function toStatusFailureFields(input = {}, options = {}) {
	const normalized = normalizeFailure(input, options);
	return {
		failure_source: normalized.source,
		failure_code: normalized.code,
		failure_message: normalized.message,
		failure_action: normalized.action,
		failure_step: normalized.step,
	};
}

module.exports = {
	ISO_8583_MESSAGES,
	FAILURE_SOURCES,
	FAILURE_STEPS,
	describeIso8583,
	normalizeFailure,
	toStatusFailureFields,
};
