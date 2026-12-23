const { sha256Hex } = require('../../../../shared/utils/crypto.js');
const {
	GatewayErrorCode,
	GatewayOperation,
	GatewayOutcome,
	GatewayTxnStatus,
	isRetryableGatewayError,
} = require('../../../../types/gatewayOutcome.js');
const { DefaultStatusCode } = require('../../../../types/statusMapping.js');
const { GatewayCallbackTypes } = require('../../../../types/webhookTypes.js');
const { buildGatewayResult } = require('../gatewayResult.js');
const { paidMethodFromPayment } = require('./methods.js');

/**
 * Pure translation between Razorpay's REST vocabulary and PayFlow's normalized one
 * (GatewayResult, NormalizedGatewayEvent, gateway_transactions records). No I/O here, which is
 * what makes every mapping unit-testable (razorpay.test.js).
 *
 * Razorpay facts this file relies on (docs/ACQUIRERS.md lists them with the assumptions):
 *  - amounts are integers in the smallest currency unit (paise) - no conversion, never a float
 *  - payment status: created -> authorized -> captured -> refunded, or failed; a payment that was
 *    authorized but never captured is refunded automatically by Razorpay (status refunded,
 *    captured false)
 *  - refund status: pending | processed | failed
 *  - errors: HTTP 4xx/5xx with { error: { code, description, source, step, reason, field, metadata } },
 *    code BAD_REQUEST_ERROR | GATEWAY_ERROR | SERVER_ERROR
 *  - a captured payment carries `fee` (tax included) and `tax` in paise
 */

const GATEWAY_CODE = 'razorpay';

const RazorpayPaymentStatus = Object.freeze({
	CREATED: 'created',
	AUTHORIZED: 'authorized',
	CAPTURED: 'captured',
	REFUNDED: 'refunded',
	FAILED: 'failed',
});

const RazorpayRefundStatus = Object.freeze({
	PENDING: 'pending',
	PROCESSED: 'processed',
	FAILED: 'failed',
});

/** Razorpay webhook event -> what PayFlow does with it. */
const WEBHOOK_EVENTS = Object.freeze({
	'payment.authorized': GatewayCallbackTypes.PAYMENT_AUTHORIZED,
	'payment.captured': GatewayCallbackTypes.PAYMENT_CAPTURED,
	'payment.failed': GatewayCallbackTypes.PAYMENT_FAILED,
	'order.paid': GatewayCallbackTypes.PAYMENT_CAPTURED,
	'refund.processed': GatewayCallbackTypes.REFUND_PROCESSED,
	'refund.failed': GatewayCallbackTypes.REFUND_FAILED,
});

/** Failure reasons (error.reason / payment.error_reason) -> GatewayErrorCode. */
const REASON_CODES = Object.freeze({
	payment_declined: GatewayErrorCode.CARD_DECLINED,
	card_declined: GatewayErrorCode.CARD_DECLINED,
	bank_declined: GatewayErrorCode.CARD_DECLINED,
	payment_failed: GatewayErrorCode.CARD_DECLINED,
	transaction_declined: GatewayErrorCode.CARD_DECLINED,
	insufficient_funds: GatewayErrorCode.INSUFFICIENT_FUNDS,
	insufficient_balance: GatewayErrorCode.INSUFFICIENT_FUNDS,
	card_expired: GatewayErrorCode.EXPIRED_CARD,
	expired_card: GatewayErrorCode.EXPIRED_CARD,
	incorrect_card_details: GatewayErrorCode.INVALID_CARD,
	invalid_card_number: GatewayErrorCode.INVALID_CARD,
	incorrect_card_number: GatewayErrorCode.INVALID_CARD,
	incorrect_cvv: GatewayErrorCode.INVALID_CARD,
	invalid_cvv: GatewayErrorCode.INVALID_CARD,
	incorrect_expiry_date: GatewayErrorCode.INVALID_CARD,
	invalid_vpa: GatewayErrorCode.INVALID_CARD,
	authentication_failed: GatewayErrorCode.AUTHENTICATION_FAILED,
	payment_authentication_failed: GatewayErrorCode.AUTHENTICATION_FAILED,
	invalid_otp: GatewayErrorCode.AUTHENTICATION_FAILED,
	incorrect_otp: GatewayErrorCode.AUTHENTICATION_FAILED,
	otp_expired: GatewayErrorCode.AUTHENTICATION_FAILED,
	incorrect_pin: GatewayErrorCode.AUTHENTICATION_FAILED,
	payment_cancelled: GatewayErrorCode.AUTHENTICATION_FAILED,
	payment_timed_out: GatewayErrorCode.AUTHENTICATION_FAILED,
	payment_risk_check_failed: GatewayErrorCode.FRAUD_SUSPECTED,
	risk_check_failed: GatewayErrorCode.FRAUD_SUSPECTED,
	suspected_fraud: GatewayErrorCode.FRAUD_SUSPECTED,
	transaction_limit_exceeded: GatewayErrorCode.LIMIT_EXCEEDED,
	amount_exceeds_maximum_limit: GatewayErrorCode.LIMIT_EXCEEDED,
	limit_exceeded: GatewayErrorCode.LIMIT_EXCEEDED,
	bank_technical_error: GatewayErrorCode.GATEWAY_ERROR,
	gateway_technical_error: GatewayErrorCode.GATEWAY_ERROR,
	payment_gateway_error: GatewayErrorCode.GATEWAY_ERROR,
	server_error: GatewayErrorCode.GATEWAY_ERROR,
	network_error: GatewayErrorCode.GATEWAY_ERROR,
	input_validation_failed: GatewayErrorCode.INVALID_REQUEST,
});

/** API error descriptions that mean something specific for capture / refund calls. */
const DESCRIPTION_CODES = Object.freeze([
	[/does not exist|not found|invalid id/i, GatewayErrorCode.TRANSACTION_NOT_FOUND],
	[
		/already been captured|captured or voided|already been processed|not in authorized state|order is already paid|already done for this order/i,
		GatewayErrorCode.INVALID_STATE,
	],
	[
		/refund amount|fully refunded|has been refunded|exceeds the (amount|payment)/i,
		GatewayErrorCode.REFUND_EXCEEDS_CAPTURED,
	],
	[/capture amount/i, GatewayErrorCode.INVALID_REQUEST],
]);

/** Razorpay API error codes (error.code) the client tells apart. */
const RazorpayApiErrorCode = Object.freeze({
	BAD_REQUEST_ERROR: 'BAD_REQUEST_ERROR',
	GATEWAY_ERROR: 'GATEWAY_ERROR',
	SERVER_ERROR: 'SERVER_ERROR',
});

/** @private 'payment_declined' -> 'Payment declined' */
const humanize = (key) => key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' ');

/**
 * Every raw code this mapper handles, for the gateway status mapping (IGatewayClient
 * acquirerStatusCodes): payment statuses, refund statuses (`failed` is shared with payments),
 * API error codes and the failure reasons REASON_CODES distinguishes. Codes are unique
 * case-insensitively (as acquirer codes are in a status mapping): a failure reason spelled like an
 * API error code (`server_error`) is folded into that entry.
 */
const ACQUIRER_STATUS_CODES = (() => {
	const entries = [
		{ code: RazorpayPaymentStatus.CREATED, description: 'Payment status: created, not completed by the customer yet' },
		{ code: RazorpayPaymentStatus.AUTHORIZED, description: 'Payment status: authorized, not captured yet' },
		{ code: RazorpayPaymentStatus.CAPTURED, description: 'Payment status: captured' },
		{
			code: RazorpayPaymentStatus.REFUNDED,
			description: 'Payment status: refunded (also an authorization released without a capture)',
		},
		{ code: RazorpayPaymentStatus.FAILED, description: 'Payment or refund status: failed' },
		{ code: RazorpayRefundStatus.PENDING, description: 'Refund status: pending' },
		{ code: RazorpayRefundStatus.PROCESSED, description: 'Refund status: processed' },
		{
			code: RazorpayApiErrorCode.BAD_REQUEST_ERROR,
			description: 'API error: the request or the payment was refused (the failure reason says why)',
		},
		{
			code: RazorpayApiErrorCode.GATEWAY_ERROR,
			description: 'API error: the bank or network behind the acquirer failed',
		},
		{ code: RazorpayApiErrorCode.SERVER_ERROR, description: "API error: the acquirer's own server failed" },
	];
	const byKey = new Map(entries.map((entry) => [entry.code.toLowerCase(), entry]));
	for (const [reason, code] of Object.entries(REASON_CODES)) {
		const description = `Failure reason: ${humanize(reason)} (normalized to ${code})`;
		const existing = byKey.get(reason.toLowerCase());
		if (existing) {
			existing.description = `${existing.description}; also a failure reason (normalized to ${code})`;
		} else {
			const entry = { code: reason, description };
			entries.push(entry);
			byKey.set(reason.toLowerCase(), entry);
		}
	}
	return Object.freeze(entries.map((entry) => Object.freeze(entry)));
})();

/**
 * The status mapping seeded for Razorpay (IGatewayClient defaultStatusMapping): every acquirer
 * code onto the default status code that names what the client's own outcome already means, so
 * the seeded mapping changes nothing. `refunded` without a capture is an authorization Razorpay
 * released (CANCELLED); after a capture the payment stays captured, and CANCELLED is then not
 * applied by the payment flow (it is not a transition a captured payment can make).
 */
const DEFAULT_STATUS_MAPPING = Object.freeze(
	ACQUIRER_STATUS_CODES.map(({ code }) => {
		const byCode = {
			[RazorpayPaymentStatus.CREATED]: DefaultStatusCode.PENDING,
			[RazorpayPaymentStatus.AUTHORIZED]: DefaultStatusCode.AUTHORIZED,
			[RazorpayPaymentStatus.CAPTURED]: DefaultStatusCode.CAPTURED,
			[RazorpayPaymentStatus.REFUNDED]: DefaultStatusCode.CANCELLED,
			[RazorpayRefundStatus.PENDING]: DefaultStatusCode.PENDING,
			[RazorpayRefundStatus.PROCESSED]: DefaultStatusCode.PROCESSED,
		};
		return Object.freeze({ acquirerCode: code, statusCode: byCode[code] ?? DefaultStatusCode.FAILED });
	})
);

/** Sources of a payment failure that are a decision about the customer's payment. */
const DECLINE_SOURCES = ['customer', 'bank', 'issuer', 'issuer_bank'];

const DEFAULT_MESSAGES = Object.freeze({
	[GatewayErrorCode.GATEWAY_UNAVAILABLE]: 'Razorpay is temporarily unavailable',
	[GatewayErrorCode.GATEWAY_ERROR]: 'Razorpay could not process the request',
	[GatewayErrorCode.RATE_LIMITED]: 'Razorpay rate limit reached',
	[GatewayErrorCode.TRANSACTION_NOT_FOUND]: 'Razorpay does not know this transaction',
	[GatewayErrorCode.INVALID_STATE]: 'The Razorpay payment is not in a state that allows this operation',
	[GatewayErrorCode.INVALID_REQUEST]: 'Razorpay rejected the request',
	[GatewayErrorCode.CARD_DECLINED]: 'The payment was declined',
});

/* ---------------------------------------------------------------- errors */

/**
 * GatewayErrorCode of a failure reason.
 * @param {string|null|undefined} reason error.reason / error_reason
 * @param {string|null|undefined} source error.source / error_source
 * @param {string} [fallback]
 * @returns {string}
 */
function codeFromReason(reason, source, fallback = GatewayErrorCode.CARD_DECLINED) {
	const key = String(reason ?? '')
		.trim()
		.toLowerCase();
	if (REASON_CODES[key]) return REASON_CODES[key];
	if (/technical|server|network|timeout_at_gateway/.test(key)) return GatewayErrorCode.GATEWAY_ERROR;
	if (key && DECLINE_SOURCES.includes(String(source ?? '').toLowerCase())) return GatewayErrorCode.CARD_DECLINED;
	return fallback;
}

/**
 * Classifies a failed Razorpay API call. Retryable (another gateway may succeed, the job may try
 * again) = Razorpay could not process it: network error, 401 (our credentials), 429, 5xx,
 * GATEWAY_ERROR / SERVER_ERROR. A BAD_REQUEST_ERROR about the payment is a hard decline.
 *
 * @param {{ status: number, body: object|null, networkError?: boolean, error?: string|null }} reply
 * @returns {{ code: string, message: string, retryable: boolean, native: object|null }}
 */
function errorFromResponse(reply) {
	const native = reply?.body?.error && typeof reply.body.error === 'object' ? reply.body.error : null;
	const description = native?.description ? String(native.description) : null;
	let code;

	if (reply?.networkError || !reply?.status) code = GatewayErrorCode.GATEWAY_UNAVAILABLE;
	else if (reply.status === 401) code = GatewayErrorCode.GATEWAY_UNAVAILABLE;
	else if (reply.status === 429) code = GatewayErrorCode.RATE_LIMITED;
	else if (reply.status === 503) code = GatewayErrorCode.GATEWAY_UNAVAILABLE;
	else if (reply.status >= 500) code = GatewayErrorCode.GATEWAY_ERROR;
	else if (native?.code === RazorpayApiErrorCode.SERVER_ERROR || native?.code === RazorpayApiErrorCode.GATEWAY_ERROR)
		code = GatewayErrorCode.GATEWAY_ERROR;
	else if (reply.status === 404) code = GatewayErrorCode.TRANSACTION_NOT_FOUND;
	else if (reply.status >= 200 && reply.status < 300)
		code = GatewayErrorCode.GATEWAY_ERROR; // 2xx without a usable body
	else {
		// API errors: only reasons Razorpay names explicitly (API errors often carry reason "NA").
		const byReason = REASON_CODES[String(native?.reason ?? '').toLowerCase()] ?? null;
		const byDescription = DESCRIPTION_CODES.find(([pattern]) => description && pattern.test(description))?.[1];
		// A specific reason (a decline) wins; a generic validation failure says less than the description.
		code =
			byReason && byReason !== GatewayErrorCode.INVALID_REQUEST
				? byReason
				: (byDescription ?? byReason ?? GatewayErrorCode.INVALID_REQUEST);
	}

	let message = description ?? DEFAULT_MESSAGES[code] ?? 'Razorpay could not process the request';
	if (reply?.status === 401)
		message = 'Razorpay rejected the API credentials (check RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET)';
	if (reply?.networkError) message = `Razorpay could not be reached: ${reply.error ?? 'network error'}`;
	return { code, message, retryable: isRetryableGatewayError(code), native };
}

/* ---------------------------------------------------------- acquirer codes */

/**
 * The raw acquirer code of a payment entity (looked up in the gateway's status mapping): its
 * status, or for a failed payment the failure reason when it is one of the reasons the mapper
 * knows. A payment entity that does not exist yet (an order nobody paid) is `created`.
 * @param {object|null} entity Razorpay payment entity
 * @returns {string|null}
 */
function paymentAcquirerCode(entity) {
	if (!entity) return RazorpayPaymentStatus.CREATED;
	if (entity.status === RazorpayPaymentStatus.FAILED) {
		const reason = String(entity.error_reason ?? '')
			.trim()
			.toLowerCase();
		if (REASON_CODES[reason]) return reason;
	}
	return typeof entity.status === 'string' && entity.status ? entity.status : null;
}

/**
 * The raw acquirer code of an API error body: the failure reason when the mapper knows it, else
 * the API error code (BAD_REQUEST_ERROR ...). null when Razorpay sent no error body.
 * @param {object|null} native body.error
 * @returns {string|null}
 */
function errorAcquirerCode(native) {
	if (!native) return null;
	const reason = String(native.reason ?? '')
		.trim()
		.toLowerCase();
	if (REASON_CODES[reason]) return reason;
	return typeof native.code === 'string' && native.code ? native.code : null;
}

/* --------------------------------------------------------------- statuses */

/** @returns {string} GatewayTxnStatus of a Razorpay payment entity */
function paymentTxnStatus(entity) {
	switch (entity?.status) {
		case RazorpayPaymentStatus.AUTHORIZED:
			return GatewayTxnStatus.AUTHORIZED;
		case RazorpayPaymentStatus.CAPTURED:
			return GatewayTxnStatus.CAPTURED;
		case RazorpayPaymentStatus.REFUNDED:
			// Captured then refunded stays a capture (the refunds are their own records); an
			// authorization Razorpay released without a capture is a void.
			return entity.captured ? GatewayTxnStatus.CAPTURED : GatewayTxnStatus.VOIDED;
		case RazorpayPaymentStatus.FAILED:
			return GatewayTxnStatus.FAILED;
		default:
			return GatewayTxnStatus.PENDING;
	}
}

/** @returns {string} GatewayTxnStatus of a Razorpay refund entity */
function refundTxnStatus(entity) {
	if (entity?.status === RazorpayRefundStatus.PROCESSED) return GatewayTxnStatus.PROCESSED;
	if (entity?.status === RazorpayRefundStatus.FAILED) return GatewayTxnStatus.FAILED;
	return GatewayTxnStatus.PENDING;
}

/** @returns {{ code: string, message: string }|null} why a payment entity failed */
function paymentFailure(entity) {
	if (paymentTxnStatus(entity) !== GatewayTxnStatus.FAILED) return null;
	const code = codeFromReason(entity.error_reason, entity.error_source);
	return { code, message: entity.error_description || DEFAULT_MESSAGES[code] || 'The payment failed' };
}

/* ---------------------------------------------------------------- records */

const PAYMENT_PRIORITY = Object.freeze({
	[GatewayTxnStatus.CAPTURED]: 5,
	[GatewayTxnStatus.AUTHORIZED]: 4,
	[GatewayTxnStatus.VOIDED]: 3,
	[GatewayTxnStatus.PENDING]: 2,
	[GatewayTxnStatus.FAILED]: 1,
});

/**
 * The payment of an order that decides the order's state: captured > authorized > released >
 * in progress > failed; the newest among equals.
 * @param {object[]} payments Razorpay payment entities
 * @returns {object|null}
 */
function pickPrimaryPayment(payments) {
	let best = null;
	for (const payment of payments ?? []) {
		if (!payment || typeof payment !== 'object') continue;
		if (!best) {
			best = payment;
			continue;
		}
		const rank = PAYMENT_PRIORITY[paymentTxnStatus(payment)];
		const bestRank = PAYMENT_PRIORITY[paymentTxnStatus(best)];
		if (rank > bestRank || (rank === bestRank && (payment.created_at ?? 0) > (best.created_at ?? 0))) best = payment;
	}
	return best;
}

const int = (value) => (Number.isSafeInteger(value) ? value : 0);

/**
 * @param {object} entity Razorpay payment entity
 * @param {{ source: string, paymentId?: string|null, merchantId?: string|null, demo?: boolean }} extras
 * @returns {import('../../../../database/dbo/gatewayTransactionDBO').GatewayPaymentRecord}
 */
function paymentRecord(entity, extras) {
	const status = paymentTxnStatus(entity);
	return {
		gatewayCode: GATEWAY_CODE,
		gatewayRef: entity.order_id ?? entity.id,
		gatewayPaymentRef: entity.id,
		paymentId: extras.paymentId ?? entity.notes?.payflow_payment_id ?? null,
		merchantId: extras.merchantId ?? entity.notes?.payflow_merchant_id ?? null,
		method: entity.method ?? null,
		currency: entity.currency,
		amount: int(entity.amount),
		amountCaptured: entity.captured ? int(entity.amount) : 0,
		amountRefunded: int(entity.amount_refunded),
		fee: int(entity.fee),
		tax: int(entity.tax),
		status,
		gatewayStatus: entity.status ?? null,
		errorCode: paymentFailure(entity)?.code ?? null,
		source: extras.source,
		demo: extras.demo === true || entity.notes?.demo === 'true',
	};
}

/**
 * @param {object} entity Razorpay refund entity
 * @param {{ source: string, gatewayRef?: string|null, paymentId?: string|null, merchantId?: string|null,
 *           demo?: boolean }} extras merchantId: the merchant whose account reported it
 * @returns {import('../../../../database/dbo/gatewayTransactionDBO').GatewayRefundRecord}
 */
function refundRecord(entity, extras) {
	const receipt = typeof entity.receipt === 'string' ? entity.receipt.replace(/^demo_/, '') : null;
	return {
		gatewayCode: GATEWAY_CODE,
		gatewayRef: extras.gatewayRef ?? null,
		gatewayRefundRef: entity.id,
		gatewayPaymentRef: entity.payment_id ?? null,
		paymentId: extras.paymentId ?? entity.notes?.payflow_payment_id ?? null,
		refundId: entity.notes?.payflow_refund_id ?? (receipt?.startsWith('ref_') ? receipt : null),
		...(extras.merchantId ? { merchantId: extras.merchantId } : {}),
		currency: entity.currency,
		amount: int(entity.amount),
		status: refundTxnStatus(entity),
		gatewayStatus: entity.status ?? null,
		errorCode: refundTxnStatus(entity) === GatewayTxnStatus.FAILED ? GatewayErrorCode.GATEWAY_ERROR : null,
		source: extras.source,
		demo: extras.demo === true || entity.notes?.demo === 'true',
	};
}

/* ---------------------------------------------------------------- results */

/**
 * The normalized result of an operation from the payment entity Razorpay reports after it.
 * @param {string} operation GatewayOperation
 * @param {object|null} entity Razorpay payment entity (null = the order has no payment yet)
 * @param {{ orderId?: string|null, latencyMs?: number, raw?: object, nextAction?: object|null }} [extra]
 * @returns {import('../IGatewayClient').GatewayResult}
 */
function resultFromPayment(operation, entity, extra = {}) {
	const common = {
		operation,
		gatewayCode: GATEWAY_CODE,
		latencyMs: extra.latencyMs ?? 0,
		raw: extra.raw ?? (entity ? { payment: entity } : {}),
		acquirerCode: paymentAcquirerCode(entity),
		acquirerMessage: entity?.error_description ? String(entity.error_description) : null,
		paidMethod: paidMethodFromPayment(entity),
	};
	if (!entity) {
		return buildGatewayResult({
			...common,
			outcome: GatewayOutcome.PENDING,
			gatewayRef: extra.orderId ?? null,
			gatewayStatus: GatewayTxnStatus.PENDING,
			nextAction: extra.nextAction ?? null,
		});
	}

	const status = paymentTxnStatus(entity);
	const fields = {
		...common,
		gatewayRef: entity.order_id ?? extra.orderId ?? entity.id,
		gatewayStatus: status,
		amount: int(entity.amount),
		fee: status === GatewayTxnStatus.CAPTURED ? int(entity.fee) : null,
	};
	const failed = (code, message) =>
		buildGatewayResult({ ...fields, outcome: GatewayOutcome.FAILED, retryable: false, error: { code, message } });

	if (status === GatewayTxnStatus.FAILED) {
		const failure = paymentFailure(entity);
		return buildGatewayResult({ ...fields, outcome: GatewayOutcome.FAILED, error: failure });
	}
	if (status === GatewayTxnStatus.VOIDED) {
		return failed(GatewayErrorCode.INVALID_STATE, 'Razorpay released the authorization without a capture');
	}
	if (operation === GatewayOperation.CAPTURE) {
		return status === GatewayTxnStatus.CAPTURED
			? buildGatewayResult({ ...fields, outcome: GatewayOutcome.SUCCESS })
			: failed(GatewayErrorCode.INVALID_STATE, `The Razorpay payment is ${entity.status}, not captured`);
	}
	if (status === GatewayTxnStatus.PENDING) {
		return buildGatewayResult({ ...fields, outcome: GatewayOutcome.PENDING, nextAction: extra.nextAction ?? null });
	}
	return buildGatewayResult({ ...fields, outcome: GatewayOutcome.SUCCESS });
}

/**
 * The normalized result of a refund call / lookup from the refund entity.
 * @param {string} operation REFUND | FETCH_REFUND_STATUS
 * @param {object} entity Razorpay refund entity
 * @param {{ gatewayRef?: string|null, latencyMs?: number }} [extra]
 */
function resultFromRefund(operation, entity, extra = {}) {
	const status = refundTxnStatus(entity);
	const fields = {
		operation,
		gatewayCode: GATEWAY_CODE,
		gatewayRef: extra.gatewayRef ?? null,
		gatewayRefundRef: entity.id,
		gatewayStatus: status,
		acquirerCode: typeof entity?.status === 'string' && entity.status ? entity.status : null,
		amount: int(entity.amount),
		fee: status === GatewayTxnStatus.PROCESSED ? 0 : null,
		latencyMs: extra.latencyMs ?? 0,
		raw: { refund: entity },
	};
	if (status === GatewayTxnStatus.PROCESSED) return buildGatewayResult({ ...fields, outcome: GatewayOutcome.SUCCESS });
	if (status === GatewayTxnStatus.PENDING) return buildGatewayResult({ ...fields, outcome: GatewayOutcome.PENDING });
	return buildGatewayResult({
		...fields,
		outcome: GatewayOutcome.FAILED,
		retryable: false,
		error: { code: GatewayErrorCode.GATEWAY_ERROR, message: 'Razorpay could not process the refund' },
	});
}

/** The normalized FAILED / TIMEOUT result of a call that did not produce an entity. */
function resultFromFailure(operation, reply, extra = {}) {
	const common = {
		operation,
		gatewayCode: GATEWAY_CODE,
		latencyMs: reply?.latencyMs ?? 0,
		gatewayRef: extra.gatewayRef ?? null,
		gatewayRefundRef: extra.gatewayRefundRef ?? null,
		amount: extra.amount ?? null,
	};
	if (reply?.timedOut) {
		return buildGatewayResult({
			...common,
			outcome: GatewayOutcome.TIMEOUT,
			error: { code: GatewayErrorCode.GATEWAY_TIMEOUT, message: `Razorpay did not answer: ${reply.error}` },
			raw: { timedOut: true },
		});
	}
	const error = errorFromResponse(reply);
	return buildGatewayResult({
		...common,
		outcome: GatewayOutcome.FAILED,
		retryable: error.retryable,
		acquirerCode: errorAcquirerCode(error.native),
		acquirerMessage: error.native?.description ? String(error.native.description) : null,
		error: { code: error.code, message: error.message },
		raw: { status: reply?.status ?? 0, error: error.native },
	});
}

/* ---------------------------------------------------------------- webhooks */

/**
 * Parses a Razorpay webhook body into a NormalizedGatewayEvent. Events PayFlow does not act on
 * keep a type outside GatewayCallbackTypes (`razorpay.<event>`), so they are stored and ignored.
 *
 * @param {object} body parsed webhook body { entity: 'event', event, payload, created_at }
 * @param {string} rawBody the exact bytes (used for a stable event id when the header is missing)
 * @param {{ eventId?: string|null }} [meta] X-Razorpay-Event-Id
 * @returns {import('../IGatewayClient').NormalizedGatewayEvent}
 */
function eventFromWebhook(body, rawBody, meta = {}) {
	if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.event !== 'string') {
		throw new Error('razorpay: webhook body is not a Razorpay event');
	}
	const payment = body.payload?.payment?.entity ?? null;
	const refund = body.payload?.refund?.entity ?? null;
	const order = body.payload?.order?.entity ?? null;
	const type = WEBHOOK_EVENTS[body.event] ?? `razorpay.${body.event}`;
	const isRefund = type === GatewayCallbackTypes.REFUND_PROCESSED || type === GatewayCallbackTypes.REFUND_FAILED;
	const isPayment = Object.values(GatewayCallbackTypes).includes(type) && !isRefund;

	if (isPayment && !payment) throw new Error(`razorpay: ${body.event} without a payment entity`);
	if (isRefund && !refund) throw new Error(`razorpay: ${body.event} without a refund entity`);

	const failure = type === GatewayCallbackTypes.PAYMENT_FAILED ? paymentFailure(payment) : null;
	const eventId =
		(typeof meta.eventId === 'string' && meta.eventId.trim()) || `sha256:${sha256Hex(String(rawBody ?? ''))}`;
	const occurredAt = Number.isFinite(body.created_at) ? new Date(body.created_at * 1000).toISOString() : null;

	return {
		gatewayCode: GATEWAY_CODE,
		eventId,
		type,
		gatewayRef: payment?.order_id ?? order?.id ?? payment?.id ?? null,
		gatewayRefundRef: isRefund ? refund.id : null,
		paymentId: (isRefund ? refund?.notes?.payflow_payment_id : null) ?? payment?.notes?.payflow_payment_id ?? null,
		refundId: isRefund ? (refund.notes?.payflow_refund_id ?? null) : null,
		amount: isRefund ? int(refund.amount) : int(payment?.amount),
		fee: type === GatewayCallbackTypes.PAYMENT_CAPTURED ? int(payment?.fee) : null,
		acquirerCode: isRefund ? (refund.status ?? null) : isPayment ? paymentAcquirerCode(payment) : null,
		acquirerMessage: !isRefund && payment?.error_description ? String(payment.error_description) : null,
		paidMethod: isPayment ? paidMethodFromPayment(payment) : null,
		error:
			failure ??
			(type === GatewayCallbackTypes.REFUND_FAILED
				? { code: GatewayErrorCode.GATEWAY_ERROR, message: 'Razorpay could not process the refund' }
				: null),
		occurredAt: occurredAt ?? new Date().toISOString(),
		raw: body,
	};
}

module.exports = {
	GATEWAY_CODE,
	RazorpayPaymentStatus,
	RazorpayRefundStatus,
	RazorpayApiErrorCode,
	ACQUIRER_STATUS_CODES,
	DEFAULT_STATUS_MAPPING,
	WEBHOOK_EVENTS,
	REASON_CODES,
	codeFromReason,
	errorFromResponse,
	paymentAcquirerCode,
	errorAcquirerCode,
	paymentTxnStatus,
	refundTxnStatus,
	paymentFailure,
	pickPrimaryPayment,
	paymentRecord,
	refundRecord,
	resultFromPayment,
	resultFromRefund,
	resultFromFailure,
	eventFromWebhook,
};
