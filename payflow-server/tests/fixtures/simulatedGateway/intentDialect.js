const { errorHttpStatus, errorMessage } = require('./errorCatalog.js');
const SimulatedGatewayClient = require('./SimulatedGatewayClient.js');
const { GatewayErrorCode, GatewayTxnStatus } = require('../../../src/types/gatewayOutcome.js');
const { GatewayCallbackTypes } = require('../../../src/types/webhookTypes.js');

/**
 * Native vocabulary of the intent-dialect gateway.
 *
 * Flavour: `object`-typed resources ("payment_intent", "refund", "event"), lower-case currency
 * codes, a payment life cycle told through intent states (`requires_capture`, `succeeded` ...),
 * the fee on a nested balance transaction, and errors as `type` + `code` (+ `decline_code`).
 * PayFlow's own ids travel in `metadata`.
 */
const INTENT_STATUS = Object.freeze({
	[GatewayTxnStatus.PENDING]: 'processing',
	[GatewayTxnStatus.AUTHORIZED]: 'requires_capture',
	[GatewayTxnStatus.CAPTURED]: 'succeeded',
	[GatewayTxnStatus.FAILED]: 'requires_payment_method',
	[GatewayTxnStatus.VOIDED]: 'canceled',
});

const REFUND_STATUS = Object.freeze({
	[GatewayTxnStatus.PENDING]: 'pending',
	[GatewayTxnStatus.PROCESSED]: 'succeeded',
	[GatewayTxnStatus.FAILED]: 'failed',
});

/** GatewayErrorCode -> { type, code, decline_code? } as this gateway words it. */
const NATIVE_ERRORS = Object.freeze({
	[GatewayErrorCode.GATEWAY_UNAVAILABLE]: { type: 'api_connection_error', code: 'service_unavailable' },
	[GatewayErrorCode.GATEWAY_ERROR]: { type: 'api_error', code: 'processing_error' },
	[GatewayErrorCode.GATEWAY_TIMEOUT]: { type: 'api_connection_error', code: 'request_timeout' },
	[GatewayErrorCode.RATE_LIMITED]: { type: 'rate_limit_error', code: 'rate_limit' },
	[GatewayErrorCode.CARD_DECLINED]: { type: 'card_error', code: 'card_declined', decline_code: 'generic_decline' },
	[GatewayErrorCode.INSUFFICIENT_FUNDS]: {
		type: 'card_error',
		code: 'card_declined',
		decline_code: 'insufficient_funds',
	},
	[GatewayErrorCode.EXPIRED_CARD]: { type: 'card_error', code: 'expired_card' },
	[GatewayErrorCode.INVALID_CARD]: { type: 'card_error', code: 'incorrect_number' },
	[GatewayErrorCode.AUTHENTICATION_FAILED]: { type: 'card_error', code: 'authentication_failure' },
	[GatewayErrorCode.FRAUD_SUSPECTED]: { type: 'card_error', code: 'card_declined', decline_code: 'fraudulent' },
	[GatewayErrorCode.LIMIT_EXCEEDED]: { type: 'card_error', code: 'card_declined', decline_code: 'velocity_exceeded' },
	[GatewayErrorCode.INVALID_REQUEST]: { type: 'invalid_request_error', code: 'parameter_invalid' },
	[GatewayErrorCode.INVALID_STATE]: { type: 'invalid_request_error', code: 'intent_unexpected_state' },
	[GatewayErrorCode.TRANSACTION_NOT_FOUND]: { type: 'invalid_request_error', code: 'resource_missing' },
	[GatewayErrorCode.AMOUNT_EXCEEDS_AUTHORIZED]: { type: 'invalid_request_error', code: 'amount_too_large' },
	[GatewayErrorCode.REFUND_EXCEEDS_CAPTURED]: { type: 'invalid_request_error', code: 'refund_exceeds_charge' },
});

const nativeKey = (code, declineCode) => `${code ?? ''}|${declineCode ?? ''}`;

const NATIVE_TO_CODE = Object.freeze(
	Object.fromEntries(
		Object.entries(NATIVE_ERRORS).map(([code, native]) => [nativeKey(native.code, native.decline_code), code])
	)
);

/** Fallback for a code this client has never seen: go by the error type. */
const TYPE_TO_CODE = Object.freeze({
	api_connection_error: GatewayErrorCode.GATEWAY_UNAVAILABLE,
	api_error: GatewayErrorCode.GATEWAY_ERROR,
	rate_limit_error: GatewayErrorCode.RATE_LIMITED,
	card_error: GatewayErrorCode.CARD_DECLINED,
	invalid_request_error: GatewayErrorCode.INVALID_REQUEST,
});

const EVENT_NAMES = Object.freeze({
	[GatewayCallbackTypes.PAYMENT_AUTHORIZED]: 'payment_intent.amount_capturable_updated',
	[GatewayCallbackTypes.PAYMENT_CAPTURED]: 'payment_intent.succeeded',
	[GatewayCallbackTypes.PAYMENT_FAILED]: 'payment_intent.payment_failed',
	[GatewayCallbackTypes.REFUND_PROCESSED]: 'refund.succeeded',
	[GatewayCallbackTypes.REFUND_FAILED]: 'refund.failed',
});

const invert = (map) => Object.fromEntries(Object.entries(map).map(([key, value]) => [value, key]));
const INTENT_STATUS_FROM_NATIVE = Object.freeze(invert(INTENT_STATUS));
const REFUND_STATUS_FROM_NATIVE = Object.freeze(invert(REFUND_STATUS));
const EVENT_FROM_NATIVE = Object.freeze(invert(EVENT_NAMES));

const toUnix = (date) => (date ? Math.floor(new Date(date).getTime() / 1000) : null);
const fromUnix = (seconds) => (Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null);

/** @returns {object|null} the gateway's error object for a GatewayErrorCode */
function toNativeError(errorCode) {
	if (!errorCode) return null;
	const native = NATIVE_ERRORS[errorCode] ?? NATIVE_ERRORS[GatewayErrorCode.GATEWAY_ERROR];
	return { ...native, message: errorMessage(errorCode) };
}

/** @returns {string} normalized GatewayErrorCode for the gateway's error object */
function toErrorCode(error) {
	return (
		NATIVE_TO_CODE[nativeKey(error.code, error.decline_code)] ??
		NATIVE_TO_CODE[nativeKey(error.code)] ??
		TYPE_TO_CODE[error.type] ??
		GatewayErrorCode.GATEWAY_ERROR
	);
}

/** Simulated intent-dialect gateway (`sim_charlie`). */
class IntentDialectClient extends SimulatedGatewayClient {
	/**
	 * @param {string} code gateway code the fixture is registered under (e.g. 'sim_bravo')
	 * @param {{ refPrefix?: string }} [options] prefix of the references it hands out
	 */
	constructor(code, options = {}) {
		super();
		this.gatewayCode = code;
		this.referencePrefix = options.refPrefix ?? 'simc';
	}

	get code() {
		return this.gatewayCode;
	}

	get refPrefix() {
		return this.referencePrefix;
	}

	encodePayment(row) {
		const captured = row.status === GatewayTxnStatus.CAPTURED;
		return {
			id: row.gatewayRef,
			object: 'payment_intent',
			amount: row.amount,
			amount_capturable: row.status === GatewayTxnStatus.AUTHORIZED ? row.amount : 0,
			amount_received: row.amountCaptured,
			currency: String(row.currency).toLowerCase(),
			status: INTENT_STATUS[row.status],
			payment_method_types: [row.method],
			last_payment_error: toNativeError(row.errorCode),
			latest_charge: captured
				? {
						object: 'charge',
						amount_captured: row.amountCaptured,
						amount_refunded: row.amountRefunded,
						balance_transaction: { fee: row.fee, net: row.amountCaptured - row.fee },
					}
				: null,
			metadata: { payment_id: row.paymentId, attempt_id: row.attemptId, merchant_id: row.merchantId },
			created: toUnix(row.createdAt),
			updated: toUnix(row.capturedAt ?? row.failedAt ?? row.voidedAt ?? row.authorizedAt ?? row.createdAt),
		};
	}

	decodePayment(body) {
		const error = body.last_payment_error;
		return {
			gatewayRef: body.id,
			status: INTENT_STATUS_FROM_NATIVE[body.status] ?? GatewayTxnStatus.FAILED,
			amount: body.amount,
			amountCaptured: body.amount_received ?? 0,
			fee: body.latest_charge?.balance_transaction?.fee ?? 0,
			errorCode: error ? toErrorCode(error) : null,
			errorMessage: error?.message ?? null,
			paymentId: body.metadata?.payment_id ?? null,
			occurredAt: fromUnix(body.updated ?? body.created),
		};
	}

	encodeRefund(row) {
		return {
			id: row.gatewayRefundRef,
			object: 'refund',
			payment_intent: row.gatewayRef,
			amount: row.amount,
			currency: String(row.currency).toLowerCase(),
			status: REFUND_STATUS[row.status],
			failure: toNativeError(row.errorCode),
			metadata: { refund_id: row.refundId, payment_id: row.paymentId },
			created: toUnix(row.createdAt),
			updated: toUnix(row.processedAt ?? row.failedAt ?? row.createdAt),
		};
	}

	decodeRefund(body) {
		return {
			gatewayRef: body.payment_intent,
			gatewayRefundRef: body.id,
			status: REFUND_STATUS_FROM_NATIVE[body.status] ?? GatewayTxnStatus.FAILED,
			amount: body.amount,
			errorCode: body.failure ? toErrorCode(body.failure) : null,
			errorMessage: body.failure?.message ?? null,
			paymentId: body.metadata?.payment_id ?? null,
			refundId: body.metadata?.refund_id ?? null,
			occurredAt: fromUnix(body.updated ?? body.created),
		};
	}

	encodeError(errorCode, context = {}) {
		const error = toNativeError(errorCode);
		if (context.gatewayRef) error.payment_intent = { id: context.gatewayRef, object: 'payment_intent' };
		return { httpStatus: errorHttpStatus(errorCode), body: { error } };
	}

	decodeError(body) {
		const error = body?.error;
		if (!error || typeof error !== 'object') return null;
		const code = toErrorCode(error);
		return { code, message: error.message ?? errorMessage(code) };
	}

	encodeCallback(event) {
		return {
			id: event.eventId,
			object: 'event',
			type: EVENT_NAMES[event.type],
			data: { object: event.refund ? this.encodeRefund(event.refund) : this.encodePayment(event.payment) },
			livemode: false,
			created: toUnix(event.occurredAt),
		};
	}

	decodeCallback(body) {
		const resource = body.data?.object;
		return {
			eventId: body.id,
			type: EVENT_FROM_NATIVE[body.type] ?? null,
			occurredAt: fromUnix(body.created),
			payment: resource?.object === 'payment_intent' ? this.decodePayment(resource) : null,
			refund: resource?.object === 'refund' ? this.decodeRefund(resource) : null,
		};
	}
}

module.exports = IntentDialectClient;
