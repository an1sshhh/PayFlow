const { errorHttpStatus, errorMessage } = require('./errorCatalog.js');
const SimulatedGatewayClient = require('./SimulatedGatewayClient.js');
const { GatewayErrorCode, GatewayTxnStatus } = require('../../../src/types/gatewayOutcome.js');
const { GatewayCallbackTypes } = require('../../../src/types/webhookTypes.js');

/**
 * Native vocabulary of the razorpay-like gateway.
 *
 * Flavour: "entity" objects, integer amounts in the smallest currency unit, unix-second
 * timestamps, lower-case status words, and errors as a class (`code`) plus a `reason`.
 * PayFlow's own ids travel in `notes`.
 */
const PAYMENT_STATUS = Object.freeze({
	[GatewayTxnStatus.PENDING]: 'created',
	[GatewayTxnStatus.AUTHORIZED]: 'authorized',
	[GatewayTxnStatus.CAPTURED]: 'captured',
	[GatewayTxnStatus.FAILED]: 'failed',
	[GatewayTxnStatus.VOIDED]: 'cancelled',
});

const REFUND_STATUS = Object.freeze({
	[GatewayTxnStatus.PENDING]: 'pending',
	[GatewayTxnStatus.PROCESSED]: 'processed',
	[GatewayTxnStatus.FAILED]: 'failed',
});

const ERROR_CLASS = Object.freeze({
	BAD_REQUEST: 'BAD_REQUEST_ERROR',
	GATEWAY: 'GATEWAY_ERROR',
	SERVER: 'SERVER_ERROR',
});

/** GatewayErrorCode -> { code, reason, source } as this gateway words it. */
const NATIVE_ERRORS = Object.freeze({
	[GatewayErrorCode.GATEWAY_UNAVAILABLE]: {
		code: ERROR_CLASS.SERVER,
		reason: 'server_unavailable',
		source: 'internal',
	},
	[GatewayErrorCode.GATEWAY_ERROR]: { code: ERROR_CLASS.GATEWAY, reason: 'gateway_technical_error', source: 'gateway' },
	[GatewayErrorCode.GATEWAY_TIMEOUT]: { code: ERROR_CLASS.GATEWAY, reason: 'gateway_timeout', source: 'gateway' },
	[GatewayErrorCode.RATE_LIMITED]: { code: ERROR_CLASS.BAD_REQUEST, reason: 'rate_limit_exceeded', source: 'business' },
	[GatewayErrorCode.CARD_DECLINED]: { code: ERROR_CLASS.BAD_REQUEST, reason: 'payment_declined', source: 'bank' },
	[GatewayErrorCode.INSUFFICIENT_FUNDS]: {
		code: ERROR_CLASS.BAD_REQUEST,
		reason: 'insufficient_funds',
		source: 'customer',
	},
	[GatewayErrorCode.EXPIRED_CARD]: { code: ERROR_CLASS.BAD_REQUEST, reason: 'card_expired', source: 'customer' },
	[GatewayErrorCode.INVALID_CARD]: { code: ERROR_CLASS.BAD_REQUEST, reason: 'invalid_card_number', source: 'customer' },
	[GatewayErrorCode.AUTHENTICATION_FAILED]: {
		code: ERROR_CLASS.BAD_REQUEST,
		reason: 'authentication_failed',
		source: 'customer',
	},
	[GatewayErrorCode.FRAUD_SUSPECTED]: {
		code: ERROR_CLASS.BAD_REQUEST,
		reason: 'payment_risk_check_failed',
		source: 'business',
	},
	[GatewayErrorCode.LIMIT_EXCEEDED]: {
		code: ERROR_CLASS.BAD_REQUEST,
		reason: 'transaction_limit_exceeded',
		source: 'bank',
	},
	[GatewayErrorCode.INVALID_REQUEST]: {
		code: ERROR_CLASS.BAD_REQUEST,
		reason: 'input_validation_failed',
		source: 'business',
	},
	[GatewayErrorCode.INVALID_STATE]: {
		code: ERROR_CLASS.BAD_REQUEST,
		reason: 'invalid_payment_state',
		source: 'business',
	},
	[GatewayErrorCode.TRANSACTION_NOT_FOUND]: {
		code: ERROR_CLASS.BAD_REQUEST,
		reason: 'record_not_found',
		source: 'business',
	},
	[GatewayErrorCode.AMOUNT_EXCEEDS_AUTHORIZED]: {
		code: ERROR_CLASS.BAD_REQUEST,
		reason: 'capture_amount_exceeds_authorized',
		source: 'business',
	},
	[GatewayErrorCode.REFUND_EXCEEDS_CAPTURED]: {
		code: ERROR_CLASS.BAD_REQUEST,
		reason: 'refund_amount_exceeds_captured',
		source: 'business',
	},
});

const REASON_TO_CODE = Object.freeze(
	Object.fromEntries(Object.entries(NATIVE_ERRORS).map(([code, native]) => [native.reason, code]))
);

/** Fallback when the gateway sends a reason this client has never seen: go by the error class. */
const CLASS_TO_CODE = Object.freeze({
	[ERROR_CLASS.SERVER]: GatewayErrorCode.GATEWAY_UNAVAILABLE,
	[ERROR_CLASS.GATEWAY]: GatewayErrorCode.GATEWAY_ERROR,
	[ERROR_CLASS.BAD_REQUEST]: GatewayErrorCode.INVALID_REQUEST,
});

const EVENT_NAMES = Object.freeze({
	[GatewayCallbackTypes.PAYMENT_AUTHORIZED]: 'payment.authorized',
	[GatewayCallbackTypes.PAYMENT_CAPTURED]: 'payment.captured',
	[GatewayCallbackTypes.PAYMENT_FAILED]: 'payment.failed',
	[GatewayCallbackTypes.REFUND_PROCESSED]: 'refund.processed',
	[GatewayCallbackTypes.REFUND_FAILED]: 'refund.failed',
});

const invert = (map) => Object.fromEntries(Object.entries(map).map(([key, value]) => [value, key]));
const PAYMENT_STATUS_FROM_NATIVE = Object.freeze(invert(PAYMENT_STATUS));
const REFUND_STATUS_FROM_NATIVE = Object.freeze(invert(REFUND_STATUS));
const EVENT_FROM_NATIVE = Object.freeze(invert(EVENT_NAMES));

const toUnix = (date) => (date ? Math.floor(new Date(date).getTime() / 1000) : null);
const fromUnix = (seconds) => (Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null);

/** @returns {string} normalized GatewayErrorCode for a native (code, reason) pair */
function toErrorCode(nativeCode, reason) {
	return REASON_TO_CODE[reason] ?? CLASS_TO_CODE[nativeCode] ?? GatewayErrorCode.GATEWAY_ERROR;
}

/** Simulated razorpay-like gateway (`razorpay_sim`). */
class EntityDialectClient extends SimulatedGatewayClient {
	/**
	 * @param {string} code gateway code the fixture is registered under (e.g. 'sim_bravo')
	 * @param {{ refPrefix?: string }} [options] prefix of the references it hands out
	 */
	constructor(code, options = {}) {
		super();
		this.gatewayCode = code;
		this.referencePrefix = options.refPrefix ?? 'rzp';
	}

	get code() {
		return this.gatewayCode;
	}

	get refPrefix() {
		return this.referencePrefix;
	}

	encodePayment(row) {
		const native = row.errorCode ? NATIVE_ERRORS[row.errorCode] : null;
		return {
			id: row.gatewayRef,
			entity: 'payment',
			amount: row.amount,
			amount_captured: row.amountCaptured,
			amount_refunded: row.amountRefunded,
			currency: row.currency,
			status: PAYMENT_STATUS[row.status],
			method: row.method,
			captured: row.status === GatewayTxnStatus.CAPTURED,
			fee: row.fee,
			error_code: native ? native.code : null,
			error_reason: native ? native.reason : null,
			error_description: native ? errorMessage(row.errorCode) : null,
			notes: {
				payflow_payment_id: row.paymentId,
				payflow_attempt_id: row.attemptId,
				payflow_merchant_id: row.merchantId,
			},
			created_at: toUnix(row.createdAt),
			updated_at: toUnix(row.capturedAt ?? row.failedAt ?? row.voidedAt ?? row.authorizedAt ?? row.createdAt),
		};
	}

	decodePayment(body) {
		const failed = body.error_code || body.error_reason;
		return {
			gatewayRef: body.id,
			status: PAYMENT_STATUS_FROM_NATIVE[body.status] ?? GatewayTxnStatus.FAILED,
			amount: body.amount,
			amountCaptured: body.amount_captured ?? (body.captured ? body.amount : 0),
			fee: body.fee ?? 0,
			errorCode: failed ? toErrorCode(body.error_code, body.error_reason) : null,
			errorMessage: body.error_description ?? null,
			paymentId: body.notes?.payflow_payment_id ?? null,
			occurredAt: fromUnix(body.updated_at ?? body.created_at),
		};
	}

	encodeRefund(row) {
		const native = row.errorCode ? NATIVE_ERRORS[row.errorCode] : null;
		return {
			id: row.gatewayRefundRef,
			entity: 'refund',
			payment_id: row.gatewayRef,
			amount: row.amount,
			currency: row.currency,
			status: REFUND_STATUS[row.status],
			speed_processed: 'normal',
			error_code: native ? native.code : null,
			error_reason: native ? native.reason : null,
			error_description: native ? errorMessage(row.errorCode) : null,
			notes: { payflow_refund_id: row.refundId, payflow_payment_id: row.paymentId },
			created_at: toUnix(row.createdAt),
			updated_at: toUnix(row.processedAt ?? row.failedAt ?? row.createdAt),
		};
	}

	decodeRefund(body) {
		const failed = body.error_code || body.error_reason;
		return {
			gatewayRef: body.payment_id,
			gatewayRefundRef: body.id,
			status: REFUND_STATUS_FROM_NATIVE[body.status] ?? GatewayTxnStatus.FAILED,
			amount: body.amount,
			errorCode: failed ? toErrorCode(body.error_code, body.error_reason) : null,
			errorMessage: body.error_description ?? null,
			paymentId: body.notes?.payflow_payment_id ?? null,
			refundId: body.notes?.payflow_refund_id ?? null,
			occurredAt: fromUnix(body.updated_at ?? body.created_at),
		};
	}

	encodeError(errorCode, context = {}) {
		const native = NATIVE_ERRORS[errorCode] ?? NATIVE_ERRORS[GatewayErrorCode.GATEWAY_ERROR];
		return {
			httpStatus: errorHttpStatus(errorCode),
			body: {
				error: {
					code: native.code,
					description: errorMessage(errorCode),
					reason: native.reason,
					source: native.source,
					step: 'payment_processing',
					metadata: context.gatewayRef ? { payment_id: context.gatewayRef } : {},
				},
			},
		};
	}

	decodeError(body) {
		const error = body?.error;
		if (!error || typeof error !== 'object') return null;
		const code = toErrorCode(error.code, error.reason);
		return { code, message: error.description ?? errorMessage(code) };
	}

	encodeCallback(event) {
		const isRefund = Boolean(event.refund);
		return {
			id: event.eventId,
			entity: 'event',
			event: EVENT_NAMES[event.type],
			contains: [isRefund ? 'refund' : 'payment'],
			payload: isRefund
				? { refund: { entity: this.encodeRefund(event.refund) } }
				: { payment: { entity: this.encodePayment(event.payment) } },
			created_at: toUnix(event.occurredAt),
		};
	}

	decodeCallback(body) {
		const paymentEntity = body.payload?.payment?.entity;
		const refundEntity = body.payload?.refund?.entity;
		return {
			eventId: body.id,
			type: EVENT_FROM_NATIVE[body.event] ?? null,
			occurredAt: fromUnix(body.created_at),
			payment: paymentEntity ? this.decodePayment(paymentEntity) : null,
			refund: refundEntity ? this.decodeRefund(refundEntity) : null,
		};
	}
}

module.exports = EntityDialectClient;
