const { errorMessage } = require('./errorCatalog.js');
const { simulatorEngine } = require('./SimulatorEngine.js');
const config = require('../../../src/config.js');
const { buildGatewayResult } = require('../../../src/modules/payment/gateways/gatewayResult.js');
const IGatewayClient = require('../../../src/modules/payment/gateways/IGatewayClient.js');
const { logType } = require('../../../src/shared/loggers/types.js');
const { extraLogger } = require('../../../src/shared/utils/logger.js');
const {
	GatewayErrorCode,
	GatewayOperation,
	GatewayOutcome,
	GatewayTxnKind,
	GatewayTxnStatus,
} = require('../../../src/types/gatewayOutcome.js');
const { StepStatus } = require('../../../src/types/stepStatus.js');
const { GatewayCallbackTypes } = require('../../../src/types/webhookTypes.js');
const { callbackSecret, verifySignature } = require('../../helpers/gatewaySignatures.js');

const REFUND_OPERATIONS = [GatewayOperation.REFUND, GatewayOperation.FETCH_REFUND_STATUS];
const REFUND_CALLBACK_TYPES = [GatewayCallbackTypes.REFUND_PROCESSED, GatewayCallbackTypes.REFUND_FAILED];

/**
 * @typedef {object} PaymentView
 * A gateway's payment record after its native body was decoded - the neutral middle between
 * a dialect and the normalized GatewayResult.
 * @property {string} gatewayRef
 * @property {string} status           GatewayTxnStatus
 * @property {number} amount           minor units requested
 * @property {number} amountCaptured   minor units
 * @property {number} fee              minor units
 * @property {string|null} errorCode   GatewayErrorCode of a failed payment
 * @property {string|null} errorMessage
 * @property {string|null} paymentId   PayFlow payment id echoed by the gateway
 * @property {string|null} occurredAt  ISO-8601, when the gateway reports one
 */

/**
 * @typedef {object} RefundView
 * @property {string} gatewayRef       the refunded payment
 * @property {string} gatewayRefundRef
 * @property {string} status           GatewayTxnStatus (PENDING | PROCESSED | FAILED)
 * @property {number} amount           minor units
 * @property {string|null} errorCode
 * @property {string|null} errorMessage
 * @property {string|null} paymentId
 * @property {string|null} refundId
 * @property {string|null} occurredAt
 */

/**
 * Base of the three simulated gateway clients. It owns everything the contract fixes
 * (docs/CONTRACT.md 9.1 and 12.1): the call sequence, logging, the mapping of a gateway
 * record to a GatewayResult, callbacks. What differs per gateway - the native response and
 * callback bodies, status words, error codes, how money is written - lives in the subclass:
 *
 *   refPrefix                         prefix of the gateway's references ('sima', 'simb', 'simc')
 *   encodePayment(row) / decodePayment(body)
 *   encodeRefund(row)  / decodeRefund(body)
 *   encodeError(errorCode, context) / decodeError(body)
 *   encodeCallback(event) / decodeCallback(body)
 *
 * Every call takes the same road a real integration would: the simulator decides what happens
 * on the gateway's side, the subclass writes the gateway's native answer, and that native
 * answer - not the simulator's verdict - is what gets normalized.
 */
class SimulatedGatewayClient extends IGatewayClient {
	constructor() {
		super();
		if (this.constructor === SimulatedGatewayClient) {
			throw new Error("Abstract classes can't be instantiated.");
		}
	}

	/** @returns {string} prefix of this gateway's own references */
	get refPrefix() {
		throw new Error('Getter "refPrefix" must be implemented.');
	}

	/** No late-charge watch job on closed payments, so tests can count jobs and gateway calls. */
	get canChargeAfterClose() {
		return false;
	}

	/* ------------------------------------------------------------- dialect */

	/** @param {object} row gateway_transactions PAYMENT row @returns {object} native payment body */
	// eslint-disable-next-line no-unused-vars
	encodePayment(row) {
		throw new Error('Method "encodePayment()" must be implemented.');
	}

	/** @param {object} body native payment body @returns {PaymentView} */
	// eslint-disable-next-line no-unused-vars
	decodePayment(body) {
		throw new Error('Method "decodePayment()" must be implemented.');
	}

	/** @param {object} row gateway_transactions REFUND row @returns {object} native refund body */
	// eslint-disable-next-line no-unused-vars
	encodeRefund(row) {
		throw new Error('Method "encodeRefund()" must be implemented.');
	}

	/** @param {object} body native refund body @returns {RefundView} */
	// eslint-disable-next-line no-unused-vars
	decodeRefund(body) {
		throw new Error('Method "decodeRefund()" must be implemented.');
	}

	/**
	 * @param {string} errorCode GatewayErrorCode
	 * @param {{ gatewayRef?: string|null }} [context]
	 * @returns {{ httpStatus: number, body: object }} the gateway's native error answer
	 */
	// eslint-disable-next-line no-unused-vars
	encodeError(errorCode, context) {
		throw new Error('Method "encodeError()" must be implemented.');
	}

	/** @param {object} body @returns {{ code: string, message: string }|null} null when `body` is not an error body */
	// eslint-disable-next-line no-unused-vars
	decodeError(body) {
		throw new Error('Method "decodeError()" must be implemented.');
	}

	/**
	 * @param {{ eventId: string, type: string, occurredAt: Date, payment: object|null, refund: object|null }} event
	 * @returns {object} native callback body
	 */
	// eslint-disable-next-line no-unused-vars
	encodeCallback(event) {
		throw new Error('Method "encodeCallback()" must be implemented.');
	}

	/**
	 * @param {object} body parsed native callback body
	 * @returns {{ eventId: string, type: string, occurredAt: string|null, payment: PaymentView|null, refund: RefundView|null }}
	 */
	// eslint-disable-next-line no-unused-vars
	decodeCallback(body) {
		throw new Error('Method "decodeCallback()" must be implemented.');
	}

	/* ------------------------------------------------------- normalization */

	/**
	 * The gateway's native answer to a call.
	 * @param {import('./SimulatorEngine').SimReply} reply
	 * @param {object} [request]
	 * @returns {{ httpStatus: number, body: object }}
	 */
	toNative(reply, request = {}) {
		if (reply.entity === 'refund') return { httpStatus: 200, body: this.encodeRefund(reply.refund) };
		if (reply.entity === 'payment') return { httpStatus: 200, body: this.encodePayment(reply.payment) };
		return this.encodeError(reply.errorCode ?? GatewayErrorCode.GATEWAY_ERROR, {
			gatewayRef: reply.payment?.gatewayRef ?? request.gatewayRef ?? null,
		});
	}

	/**
	 * Normalizes a native answer into the contract's GatewayResult.
	 * @param {string} operation GatewayOperation
	 * @param {{ httpStatus: number, body: object }} native
	 * @param {{ latencyMs?: number, request?: object }} [context]
	 * @returns {import('../../../src/modules/payment/gateways/IGatewayClient').GatewayResult}
	 */
	normalize(operation, native, context = {}) {
		const request = context.request ?? {};
		const common = { operation, gatewayCode: this.code, latencyMs: context.latencyMs ?? 0, raw: native };

		const error = this.decodeError(native.body);
		if (error) {
			return buildGatewayResult({
				...common,
				outcome: GatewayOutcome.FAILED,
				// An error body means the call changed nothing; the reference is the one that was asked about.
				gatewayRef: request.gatewayRef ?? null,
				gatewayRefundRef: request.gatewayRefundRef ?? null,
				amount: request.amount ?? null,
				error,
			});
		}
		if (REFUND_OPERATIONS.includes(operation)) {
			return buildGatewayResult({ ...common, ...this.refundFields(this.decodeRefund(native.body)) });
		}
		return buildGatewayResult({ ...common, ...this.paymentFields(operation, this.decodePayment(native.body)) });
	}

	/** @private outcome of a call from the state the gateway reports for the payment */
	paymentFields(operation, view) {
		const captured = view.status === GatewayTxnStatus.CAPTURED;
		const fields = {
			gatewayRef: view.gatewayRef,
			gatewayStatus: view.status,
			amount: captured ? view.amountCaptured : view.amount,
			fee: captured ? view.fee : null,
		};
		const failed = (code, message) => ({
			...fields,
			outcome: GatewayOutcome.FAILED,
			error: { code, message: message ?? errorMessage(code) },
		});

		if (view.status === GatewayTxnStatus.FAILED) {
			return failed(view.errorCode ?? GatewayErrorCode.GATEWAY_ERROR, view.errorMessage);
		}
		if (operation === GatewayOperation.VOID) {
			return view.status === GatewayTxnStatus.VOIDED
				? { ...fields, outcome: GatewayOutcome.SUCCESS }
				: failed(GatewayErrorCode.INVALID_STATE);
		}
		if (operation === GatewayOperation.CAPTURE) {
			return captured ? { ...fields, outcome: GatewayOutcome.SUCCESS } : failed(GatewayErrorCode.INVALID_STATE);
		}
		// AUTHORIZE and FETCH_STATUS read the state the same way.
		if (view.status === GatewayTxnStatus.PENDING) return { ...fields, outcome: GatewayOutcome.PENDING };
		if (captured || view.status === GatewayTxnStatus.AUTHORIZED) return { ...fields, outcome: GatewayOutcome.SUCCESS };
		return failed(GatewayErrorCode.INVALID_STATE);
	}

	/** @private outcome of a call from the state the gateway reports for the refund */
	refundFields(view) {
		const fields = {
			gatewayRef: view.gatewayRef,
			gatewayRefundRef: view.gatewayRefundRef,
			gatewayStatus: view.status,
			amount: view.amount,
			fee: view.status === GatewayTxnStatus.PROCESSED ? 0 : null,
		};
		if (view.status === GatewayTxnStatus.PROCESSED) return { ...fields, outcome: GatewayOutcome.SUCCESS };
		if (view.status === GatewayTxnStatus.PENDING) return { ...fields, outcome: GatewayOutcome.PENDING };
		const code = view.errorCode ?? GatewayErrorCode.GATEWAY_ERROR;
		return {
			...fields,
			outcome: GatewayOutcome.FAILED,
			error: { code, message: view.errorMessage ?? errorMessage(code) },
		};
	}

	/**
	 * @private One gateway call: log, let the simulator act, speak native, normalize, log.
	 * Never throws: an unexpected problem becomes a retryable GATEWAY_ERROR result.
	 */
	async execute(operation, reqId, request, call) {
		const context = {
			merchantId: request?.merchantId,
			paymentId: request?.paymentId,
			refundId: request?.refundId,
			amount: request?.amount,
			currency: request?.currency,
			gatewayCode: this.code,
		};
		extraLogger(
			reqId,
			context,
			{
				operation,
				gatewayCode: this.code,
				attemptId: request?.attemptId,
				gatewayRef: request?.gatewayRef,
				gatewayRefundRef: request?.gatewayRefundRef,
				method: request?.method,
				capture: request?.capture,
			},
			StepStatus.GATEWAY_REQUEST
		);

		let result;
		try {
			const reply = await call();
			if (!reply.answered) {
				result = buildGatewayResult({
					outcome: GatewayOutcome.TIMEOUT,
					operation,
					gatewayCode: this.code,
					amount: request?.amount ?? null,
					error: {
						code: GatewayErrorCode.GATEWAY_TIMEOUT,
						message: `${this.code} did not answer within ${config.gateways.timeoutMs} ms`,
					},
					latencyMs: reply.latencyMs,
					raw: { timedOut: true, waitedMs: reply.latencyMs },
				});
			} else {
				result = this.normalize(operation, this.toNative(reply, request), { latencyMs: reply.latencyMs, request });
			}
		} catch (error) {
			result = buildGatewayResult({
				outcome: GatewayOutcome.FAILED,
				operation,
				gatewayCode: this.code,
				retryable: true,
				amount: request?.amount ?? null,
				error: { code: GatewayErrorCode.GATEWAY_ERROR, message: `${this.code} could not be reached` },
				raw: { clientError: error?.message ?? String(error) },
			});
		}

		extraLogger(
			reqId,
			{ ...context, status: result.gatewayStatus ?? undefined },
			{
				operation,
				gatewayCode: this.code,
				outcome: result.outcome,
				retryable: result.retryable,
				gatewayRef: result.gatewayRef,
				gatewayRefundRef: result.gatewayRefundRef,
				gatewayStatus: result.gatewayStatus,
				errorCode: result.error?.code ?? null,
				latencyMs: result.latencyMs,
				clientError: result.raw?.clientError,
			},
			StepStatus.GATEWAY_RESPONSE,
			result.outcome === GatewayOutcome.SUCCESS || result.outcome === GatewayOutcome.PENDING
				? logType.info
				: logType.warn
		);
		return result;
	}

	/* ------------------------------------------------------ IGatewayClient */

	async authorize(reqId, request) {
		return this.execute(GatewayOperation.AUTHORIZE, reqId, request, () =>
			simulatorEngine.authorize(this.code, request, { refPrefix: this.refPrefix })
		);
	}

	async capture(reqId, request) {
		return this.execute(GatewayOperation.CAPTURE, reqId, request, () => simulatorEngine.capture(this.code, request));
	}

	async voidPayment(reqId, request) {
		return this.execute(GatewayOperation.VOID, reqId, request, () => simulatorEngine.voidPayment(this.code, request));
	}

	async refund(reqId, request) {
		return this.execute(GatewayOperation.REFUND, reqId, request, () =>
			simulatorEngine.refund(this.code, request, { refPrefix: this.refPrefix })
		);
	}

	async fetchStatus(reqId, request) {
		return this.execute(GatewayOperation.FETCH_STATUS, reqId, request, () =>
			simulatorEngine.fetchStatus(this.code, request)
		);
	}

	async fetchRefundStatus(reqId, request) {
		return this.execute(GatewayOperation.FETCH_REFUND_STATUS, reqId, request, () =>
			simulatorEngine.fetchRefundStatus(this.code, request)
		);
	}

	// eslint-disable-next-line no-unused-vars
	async healthCheck(reqId) {
		try {
			return await simulatorEngine.healthCheck(this.code);
		} catch (error) {
			return { healthy: false, latencyMs: 0, error: error?.message ?? 'health check failed' };
		}
	}

	verifyCallback(rawBody, signatureHeader) {
		if (typeof rawBody !== 'string' || rawBody === '') return false;
		return verifySignature(callbackSecret, rawBody, signatureHeader).valid;
	}

	parseCallback(rawBody) {
		let body;
		try {
			body = JSON.parse(rawBody);
		} catch {
			throw new Error(`${this.code}: callback body is not valid JSON`);
		}
		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			throw new Error(`${this.code}: callback body must be a JSON object`);
		}

		const decoded = this.decodeCallback(body);
		if (!Object.values(GatewayCallbackTypes).includes(decoded.type)) {
			throw new Error(`${this.code}: unsupported callback event`);
		}
		const isRefund = REFUND_CALLBACK_TYPES.includes(decoded.type);
		const view = isRefund ? decoded.refund : decoded.payment;
		if (!decoded.eventId || !view?.gatewayRef || (isRefund && !view.gatewayRefundRef)) {
			throw new Error(`${this.code}: callback is missing its event id or transaction reference`);
		}

		const failed = [GatewayCallbackTypes.PAYMENT_FAILED, GatewayCallbackTypes.REFUND_FAILED].includes(decoded.type);
		const captured = decoded.type === GatewayCallbackTypes.PAYMENT_CAPTURED;
		const errorCode = view.errorCode ?? GatewayErrorCode.GATEWAY_ERROR;
		return {
			gatewayCode: this.code,
			eventId: decoded.eventId,
			type: decoded.type,
			gatewayRef: view.gatewayRef,
			gatewayRefundRef: isRefund ? view.gatewayRefundRef : null,
			paymentId: view.paymentId ?? null,
			refundId: isRefund ? (view.refundId ?? null) : null,
			amount: captured ? view.amountCaptured : view.amount,
			fee: captured ? view.fee : null,
			error: failed ? { code: errorCode, message: view.errorMessage ?? errorMessage(errorCode) } : null,
			occurredAt: decoded.occurredAt ?? view.occurredAt ?? new Date().toISOString(),
			raw: body,
		};
	}

	/**
	 * Builds the native callback this gateway sends when one of its records resolved. The event
	 * id is deterministic (`<reference>:<type>`), so a redelivery is recognised as a duplicate.
	 * @param {object} row gateway_transactions row (PAYMENT or REFUND)
	 * @param {string} type GatewayCallbackTypes value
	 * @returns {{ eventId: string, type: string, rawBody: string }}
	 */
	buildCallback(row, type) {
		const isRefund = row.kind === GatewayTxnKind.REFUND;
		const eventId = `${isRefund ? row.gatewayRefundRef : row.gatewayRef}:${type}`;
		const occurredAt =
			row.processedAt ?? row.capturedAt ?? row.failedAt ?? row.authorizedAt ?? row.updatedAt ?? new Date();
		const body = this.encodeCallback({
			eventId,
			type,
			occurredAt: new Date(occurredAt),
			payment: isRefund ? null : row,
			refund: isRefund ? row : null,
		});
		return { eventId, type, rawBody: JSON.stringify(body) };
	}
}

module.exports = SimulatedGatewayClient;
