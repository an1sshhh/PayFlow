const { errorHttpStatus, errorMessage } = require('./errorCatalog.js');
const SimulatedGatewayClient = require('./SimulatedGatewayClient.js');
const { GatewayErrorCode, GatewayTxnStatus } = require('../../../src/types/gatewayOutcome.js');
const { PaymentMethod } = require('../../../src/types/paymentMethods.js');
const { GatewayCallbackTypes } = require('../../../src/types/webhookTypes.js');

/**
 * Native vocabulary of the flat-dialect gateway.
 *
 * Flavour: flat, form-style records. Amounts are DECIMAL STRINGS in major units ("5000.00"),
 * timestamps are "YYYY-MM-DD HH:mm:ss" (UTC), the state is a pair of words (`status` +
 * `unmappedstatus`), payment methods are two/three letter modes, errors are numbered `E...`
 * codes, and PayFlow's own ids travel in `txnid` / `udf` fields. An envelope `status` of 0
 * means the call itself was refused.
 */
const NO_ERROR = 'E000';

/** GatewayTxnStatus -> [status, unmappedstatus] of a payment. */
const PAYMENT_STATUS = Object.freeze({
	[GatewayTxnStatus.PENDING]: ['pending', 'in progress'],
	[GatewayTxnStatus.AUTHORIZED]: ['success', 'auth'],
	[GatewayTxnStatus.CAPTURED]: ['success', 'captured'],
	[GatewayTxnStatus.FAILED]: ['failure', 'failed'],
	[GatewayTxnStatus.VOIDED]: ['failure', 'cancelled'],
});

const REFUND_STATUS = Object.freeze({
	[GatewayTxnStatus.PENDING]: 'queued',
	[GatewayTxnStatus.PROCESSED]: 'success',
	[GatewayTxnStatus.FAILED]: 'failure',
});

const MODES = Object.freeze({
	[PaymentMethod.CARD]: 'CC',
	[PaymentMethod.UPI]: 'UPI',
	[PaymentMethod.NETBANKING]: 'NB',
	[PaymentMethod.WALLET]: 'CASH',
});

/** GatewayErrorCode -> the gateway's numbered error. */
const NATIVE_ERRORS = Object.freeze({
	[GatewayErrorCode.CARD_DECLINED]: 'E301',
	[GatewayErrorCode.INSUFFICIENT_FUNDS]: 'E302',
	[GatewayErrorCode.EXPIRED_CARD]: 'E303',
	[GatewayErrorCode.INVALID_CARD]: 'E304',
	[GatewayErrorCode.AUTHENTICATION_FAILED]: 'E305',
	[GatewayErrorCode.FRAUD_SUSPECTED]: 'E306',
	[GatewayErrorCode.LIMIT_EXCEEDED]: 'E307',
	[GatewayErrorCode.INVALID_REQUEST]: 'E400',
	[GatewayErrorCode.TRANSACTION_NOT_FOUND]: 'E404',
	[GatewayErrorCode.INVALID_STATE]: 'E409',
	[GatewayErrorCode.AMOUNT_EXCEEDS_AUTHORIZED]: 'E410',
	[GatewayErrorCode.REFUND_EXCEEDS_CAPTURED]: 'E411',
	[GatewayErrorCode.RATE_LIMITED]: 'E429',
	[GatewayErrorCode.GATEWAY_ERROR]: 'E500',
	[GatewayErrorCode.GATEWAY_UNAVAILABLE]: 'E503',
	[GatewayErrorCode.GATEWAY_TIMEOUT]: 'E504',
});

const EVENT_NAMES = Object.freeze({
	[GatewayCallbackTypes.PAYMENT_AUTHORIZED]: 'payment_authorized',
	[GatewayCallbackTypes.PAYMENT_CAPTURED]: 'payment_success',
	[GatewayCallbackTypes.PAYMENT_FAILED]: 'payment_failed',
	[GatewayCallbackTypes.REFUND_PROCESSED]: 'refund_success',
	[GatewayCallbackTypes.REFUND_FAILED]: 'refund_failed',
});

const invert = (map) => Object.fromEntries(Object.entries(map).map(([key, value]) => [value, key]));
const NATIVE_TO_CODE = Object.freeze(invert(NATIVE_ERRORS));
const REFUND_STATUS_FROM_NATIVE = Object.freeze(invert(REFUND_STATUS));
const EVENT_FROM_NATIVE = Object.freeze(invert(EVENT_NAMES));
const PAYMENT_STATUS_FROM_UNMAPPED = Object.freeze(
	Object.fromEntries(Object.entries(PAYMENT_STATUS).map(([status, [, unmapped]]) => [unmapped, status]))
);

/**
 * Minor units -> the gateway's decimal string: 500000 -> "5000.00". Integer arithmetic only.
 * @param {number} minor non-negative integer
 * @returns {string}
 */
function toMajorString(minor) {
	if (!Number.isSafeInteger(minor) || minor < 0) throw new TypeError(`toMajorString: ${minor} is not a valid amount`);
	return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
}

/**
 * The gateway's decimal string -> minor units: "5000.00" -> 500000. Parsed digit by digit;
 * the value never passes through a float.
 * @param {string|number|null|undefined} value
 * @returns {number} minor units (0 for an empty value)
 */
function toMinorUnits(value) {
	if (value === null || value === undefined || value === '') return 0;
	const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
	if (!match) throw new TypeError(`toMinorUnits: "${value}" is not a decimal amount`);
	const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
	if (!Number.isSafeInteger(minor)) throw new RangeError(`toMinorUnits: "${value}" is out of range`);
	return minor;
}

/** Date -> "YYYY-MM-DD HH:mm:ss" (UTC). */
function toStamp(date) {
	return date ? new Date(date).toISOString().slice(0, 19).replace('T', ' ') : null;
}

/** "YYYY-MM-DD HH:mm:ss" (UTC) -> ISO-8601. */
function fromStamp(stamp) {
	if (typeof stamp !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(stamp)) return null;
	return `${stamp.replace(' ', 'T')}.000Z`;
}

/** @returns {string|null} normalized GatewayErrorCode for a numbered error (null for "no error") */
function toErrorCode(nativeCode) {
	if (!nativeCode || nativeCode === NO_ERROR) return null;
	if (NATIVE_TO_CODE[nativeCode]) return NATIVE_TO_CODE[nativeCode];
	// An unknown number: the hundreds tell whose fault it was.
	return String(nativeCode).startsWith('E5') ? GatewayErrorCode.GATEWAY_ERROR : GatewayErrorCode.CARD_DECLINED;
}

/** Simulated flat-dialect gateway (`sim_alpha`). */
class FlatDialectClient extends SimulatedGatewayClient {
	/**
	 * @param {string} code gateway code the fixture is registered under (e.g. 'sim_bravo')
	 * @param {{ refPrefix?: string }} [options] prefix of the references it hands out
	 */
	constructor(code, options = {}) {
		super();
		this.gatewayCode = code;
		this.referencePrefix = options.refPrefix ?? 'sima';
	}

	get code() {
		return this.gatewayCode;
	}

	get refPrefix() {
		return this.referencePrefix;
	}

	/** @private the flat payment record shared by responses and callbacks */
	paymentRecord(row) {
		const [status, unmappedstatus] = PAYMENT_STATUS[row.status];
		return {
			mihpayid: row.gatewayRef,
			txnid: row.attemptId,
			amount: toMajorString(row.amount),
			net_amount_debit: toMajorString(row.amountCaptured),
			refunded_amount: toMajorString(row.amountRefunded),
			transaction_fee: toMajorString(row.fee),
			currency: row.currency,
			mode: MODES[row.method] ?? null,
			status,
			unmappedstatus,
			error: row.errorCode ? (NATIVE_ERRORS[row.errorCode] ?? NATIVE_ERRORS[GatewayErrorCode.GATEWAY_ERROR]) : NO_ERROR,
			error_Message: row.errorCode ? errorMessage(row.errorCode) : 'No Error',
			udf1: row.paymentId,
			udf2: row.merchantId,
			addedon: toStamp(row.capturedAt ?? row.failedAt ?? row.voidedAt ?? row.authorizedAt ?? row.createdAt),
		};
	}

	/** @private */
	refundRecord(row) {
		return {
			request_id: row.gatewayRefundRef,
			mihpayid: row.gatewayRef,
			token: row.refundId,
			amt: toMajorString(row.amount),
			currency: row.currency,
			refund_status: REFUND_STATUS[row.status],
			error: row.errorCode ? (NATIVE_ERRORS[row.errorCode] ?? NATIVE_ERRORS[GatewayErrorCode.GATEWAY_ERROR]) : NO_ERROR,
			error_Message: row.errorCode ? errorMessage(row.errorCode) : 'No Error',
			udf1: row.paymentId,
			addedon: toStamp(row.processedAt ?? row.failedAt ?? row.createdAt),
		};
	}

	/** @private */
	paymentView(record) {
		const errorCode = toErrorCode(record.error);
		return {
			gatewayRef: record.mihpayid,
			status: PAYMENT_STATUS_FROM_UNMAPPED[record.unmappedstatus] ?? GatewayTxnStatus.FAILED,
			amount: toMinorUnits(record.amount),
			amountCaptured: toMinorUnits(record.net_amount_debit),
			fee: toMinorUnits(record.transaction_fee),
			errorCode,
			errorMessage: errorCode ? (record.error_Message ?? null) : null,
			paymentId: record.udf1 ?? null,
			occurredAt: fromStamp(record.addedon),
		};
	}

	/** @private */
	refundView(record) {
		const errorCode = toErrorCode(record.error);
		return {
			gatewayRef: record.mihpayid,
			gatewayRefundRef: record.request_id,
			status: REFUND_STATUS_FROM_NATIVE[record.refund_status] ?? GatewayTxnStatus.FAILED,
			amount: toMinorUnits(record.amt),
			errorCode,
			errorMessage: errorCode ? (record.error_Message ?? null) : null,
			paymentId: record.udf1 ?? null,
			refundId: record.token ?? null,
			occurredAt: fromStamp(record.addedon),
		};
	}

	encodePayment(row) {
		return { status: 1, msg: 'Transaction details', result: this.paymentRecord(row) };
	}

	decodePayment(body) {
		return this.paymentView(body.result ?? {});
	}

	encodeRefund(row) {
		const messages = {
			[GatewayTxnStatus.PENDING]: 'Refund request queued',
			[GatewayTxnStatus.PROCESSED]: 'Refund processed',
			[GatewayTxnStatus.FAILED]: 'Refund failed',
		};
		return { status: 1, msg: messages[row.status] ?? 'Refund details', ...this.refundRecord(row) };
	}

	decodeRefund(body) {
		return this.refundView(body);
	}

	encodeError(errorCode, context = {}) {
		return {
			httpStatus: errorHttpStatus(errorCode),
			body: {
				status: 0,
				msg: errorMessage(errorCode),
				error_code: NATIVE_ERRORS[errorCode] ?? NATIVE_ERRORS[GatewayErrorCode.GATEWAY_ERROR],
				mihpayid: context.gatewayRef ?? null,
			},
		};
	}

	decodeError(body) {
		if (!body || body.status !== 0) return null;
		const code = toErrorCode(body.error_code) ?? GatewayErrorCode.GATEWAY_ERROR;
		return { code, message: body.msg ?? errorMessage(code) };
	}

	encodeCallback(event) {
		const record = event.refund ? this.refundRecord(event.refund) : this.paymentRecord(event.payment);
		return {
			notification_id: event.eventId,
			event: EVENT_NAMES[event.type],
			notified_on: toStamp(event.occurredAt),
			...record,
		};
	}

	decodeCallback(body) {
		const type = EVENT_FROM_NATIVE[body.event] ?? null;
		const isRefund = typeof body.event === 'string' && body.event.startsWith('refund_');
		return {
			eventId: body.notification_id,
			type,
			occurredAt: fromStamp(body.notified_on),
			payment: isRefund ? null : this.paymentView(body),
			refund: isRefund ? this.refundView(body) : null,
		};
	}
}

module.exports = FlatDialectClient;
module.exports.toMajorString = toMajorString;
module.exports.toMinorUnits = toMinorUnits;
