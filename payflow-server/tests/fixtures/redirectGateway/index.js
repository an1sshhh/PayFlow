const Gateway = require('../../../src/database/models/gateway.js');
const { GatewayFactory } = require('../../../src/modules/payment/gateways/GatewayFactory.js');
const { buildGatewayResult } = require('../../../src/modules/payment/gateways/gatewayResult.js');
const IGatewayClient = require('../../../src/modules/payment/gateways/IGatewayClient.js');
const { GatewayErrorCode, GatewayOperation, GatewayTxnStatus } = require('../../../src/types/gatewayOutcome.js');

/**
 * TEST FIXTURE: an acquirer that takes the payment on its own page and sends the customer back to
 * PayFlow's return route (AuthorizeRequest.returnUrl). In memory, polling only. The test plays the
 * customer: `gateway.finish(gatewayRef, 'CAPTURED' | 'AUTHORIZED' | 'FAILED' | 'VOIDED')`.
 */
const REDIRECT_GATEWAY_CODE = 'redirect_pay';

const OUTCOMES = Object.freeze({
	[GatewayTxnStatus.PENDING]: 'PENDING',
	[GatewayTxnStatus.AUTHORIZED]: 'SUCCESS',
	[GatewayTxnStatus.CAPTURED]: 'SUCCESS',
	[GatewayTxnStatus.FAILED]: 'FAILED',
	[GatewayTxnStatus.VOIDED]: 'FAILED',
});

class RedirectGatewayClient extends IGatewayClient {
	constructor() {
		super();
		/** gatewayRef -> { request, status } */
		this.payments = new Map();
		this.calls = [];
		this.reachable = true;
		this.nextAction = null; // overrides the answer of authorize
	}

	get code() {
		return REDIRECT_GATEWAY_CODE;
	}

	get supportsCallbacks() {
		return false;
	}

	get autoCaptureAfterAuthorization() {
		return true;
	}

	/** The customer finished on the acquirer's page. */
	finish(gatewayRef, status) {
		this.payments.get(gatewayRef).status = status;
	}

	callsTo(method) {
		return this.calls.filter((call) => call === method).length;
	}

	/** @private */
	answer(operation, gatewayRef, fields = {}) {
		const payment = this.payments.get(gatewayRef);
		if (!this.reachable) return buildGatewayResult({ outcome: 'TIMEOUT', operation, gatewayCode: this.code });
		if (!payment) {
			return buildGatewayResult({
				outcome: 'FAILED',
				operation,
				gatewayCode: this.code,
				error: { code: GatewayErrorCode.TRANSACTION_NOT_FOUND, message: 'unknown payment' },
			});
		}
		return buildGatewayResult({
			outcome: OUTCOMES[payment.status],
			operation,
			gatewayCode: this.code,
			gatewayRef,
			gatewayStatus: payment.status,
			amount: payment.request.amount,
			fee: payment.status === GatewayTxnStatus.CAPTURED ? 100 : null,
			error: { code: GatewayErrorCode.CARD_DECLINED, message: 'declined on the acquirer page' },
			...fields,
		});
	}

	async authorize(reqId, request) {
		this.calls.push('authorize');
		const gatewayRef = `rdr_${this.payments.size + 1}`;
		this.payments.set(gatewayRef, { request, status: GatewayTxnStatus.PENDING });
		return this.answer(GatewayOperation.AUTHORIZE, gatewayRef, {
			nextAction: this.nextAction ?? { type: 'redirect', url: `https://acquirer.example/pay/${gatewayRef}` },
		});
	}

	async capture(reqId, { gatewayRef }) {
		this.calls.push('capture');
		this.finish(gatewayRef, GatewayTxnStatus.CAPTURED);
		return this.answer(GatewayOperation.CAPTURE, gatewayRef);
	}

	async voidPayment(reqId, { gatewayRef }) {
		this.calls.push('voidPayment');
		if (this.reachable) this.finish(gatewayRef, GatewayTxnStatus.VOIDED);
		return this.answer(GatewayOperation.VOID, gatewayRef, this.reachable ? { outcome: 'SUCCESS' } : {});
	}

	async refund(reqId, { gatewayRef }) {
		return this.answer(GatewayOperation.REFUND, gatewayRef);
	}

	async fetchStatus(reqId, { gatewayRef, attemptId }) {
		this.calls.push('fetchStatus');
		const byAttempt = [...this.payments].find(([, payment]) => payment.request.attemptId === attemptId)?.[0];
		return this.answer(GatewayOperation.FETCH_STATUS, gatewayRef ?? byAttempt);
	}

	async fetchRefundStatus(reqId, { gatewayRef }) {
		return this.answer(GatewayOperation.FETCH_REFUND_STATUS, gatewayRef);
	}

	async healthCheck() {
		return { healthy: true, latencyMs: 1, error: null };
	}
}

/** Registers a fresh client and inserts its gateway row (when missing). */
async function registerRedirectGateway() {
	const client = new RedirectGatewayClient();
	GatewayFactory.register(REDIRECT_GATEWAY_CODE, client);
	if (!(await Gateway.exists({ code: REDIRECT_GATEWAY_CODE }))) {
		await Gateway.create({
			code: REDIRECT_GATEWAY_CODE,
			name: 'Redirect Pay',
			enabled: true,
			priority: 1,
			supportedMethods: ['card', 'upi', 'netbanking', 'wallet'],
			supportedCurrencies: ['INR'],
			fees: { card: { percentBps: 100, fixed: 0 } },
			limits: { minAmount: 100, maxAmount: 100000000 },
		});
	}
	return client;
}

module.exports = { REDIRECT_GATEWAY_CODE, RedirectGatewayClient, registerRedirectGateway };
