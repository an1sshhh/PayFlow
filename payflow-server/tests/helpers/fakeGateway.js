const { callbackSecret, signPayload, verifySignature } = require('./gatewaySignatures.js');
const { GatewayFactory } = require('../../src/modules/payment/gateways/GatewayFactory.js');
const { buildGatewayResult } = require('../../src/modules/payment/gateways/gatewayResult.js');
const IGatewayClient = require('../../src/modules/payment/gateways/IGatewayClient.js');
const { randomString } = require('../../src/shared/utils/ids.js');
const { calcFee } = require('../../src/shared/utils/money.js');
const { GatewayOperation, GatewayOutcome, GatewayTxnStatus } = require('../../src/types/gatewayOutcome.js');
const { SimGatewayCodes } = require('../fixtures/simulatedGateway/constants.js');

/**
 * A scriptable in-memory gateway client for tests of modules that CALL gateways (payment,
 * refund, webhook) - no simulator, no database, fully deterministic.
 *
 *   const { sim_bravo: gateway } = installFakeGateways();
 *   gateway.script('authorize', { outcome: 'TIMEOUT' }, { outcome: 'SUCCESS' });   // 1st call, 2nd call
 *   ...
 *   expect(gateway.calls.authorize).toHaveLength(2);
 *
 * Unscripted calls succeed. Scripted fields are merged into the default successful result and
 * passed through buildGatewayResult(), so results always have the contract shape.
 */
class FakeGatewayClient extends IGatewayClient {
	/** @param {string} code @param {{ feeBps?: number }} [options] */
	constructor(code, options = {}) {
		super();
		this.gatewayCode = code;
		this.feeBps = options.feeBps ?? 200;
		this.reset();
	}

	get code() {
		return this.gatewayCode;
	}

	/** No late-charge watch job on closed payments, so tests can count jobs and gateway calls. */
	get canChargeAfterClose() {
		return false;
	}

	/** Forgets scripts and recorded calls. */
	reset() {
		this.scripts = { authorize: [], capture: [], voidPayment: [], refund: [], fetchStatus: [], fetchRefundStatus: [] };
		this.calls = { authorize: [], capture: [], voidPayment: [], refund: [], fetchStatus: [], fetchRefundStatus: [] };
		this.healthy = true;
	}

	/**
	 * Queues results for the next calls of one method (one entry per call, in order).
	 * @param {'authorize'|'capture'|'voidPayment'|'refund'|'fetchStatus'|'fetchRefundStatus'} method
	 * @param {...object} results partial GatewayResult fields, e.g. { outcome: 'FAILED', error: { code: 'CARD_DECLINED' } }
	 */
	script(method, ...results) {
		this.scripts[method].push(...results);
		return this;
	}

	/** @private */
	respond(method, operation, request, defaults) {
		this.calls[method].push(request);
		const scripted = this.scripts[method].shift() || {};
		const outcome = scripted.outcome ?? GatewayOutcome.SUCCESS;
		const base = outcome === GatewayOutcome.SUCCESS ? defaults : { amount: defaults.amount ?? null };
		return buildGatewayResult({
			latencyMs: 1,
			raw: { fake: true },
			...base,
			...scripted,
			outcome,
			operation,
			gatewayCode: this.gatewayCode,
		});
	}

	async authorize(reqId, request) {
		return this.respond('authorize', GatewayOperation.AUTHORIZE, request, {
			gatewayRef: `fake_${randomString(16)}`,
			gatewayStatus: request.capture ? GatewayTxnStatus.CAPTURED : GatewayTxnStatus.AUTHORIZED,
			amount: request.amount,
			fee: request.capture ? calcFee(request.amount, { percentBps: this.feeBps, fixed: 0 }) : null,
		});
	}

	async capture(reqId, request) {
		return this.respond('capture', GatewayOperation.CAPTURE, request, {
			gatewayRef: request.gatewayRef,
			gatewayStatus: GatewayTxnStatus.CAPTURED,
			amount: request.amount,
			fee: calcFee(request.amount, { percentBps: this.feeBps, fixed: 0 }),
		});
	}

	async voidPayment(reqId, request) {
		return this.respond('voidPayment', GatewayOperation.VOID, request, {
			gatewayRef: request.gatewayRef,
			gatewayStatus: GatewayTxnStatus.VOIDED,
		});
	}

	async refund(reqId, request) {
		return this.respond('refund', GatewayOperation.REFUND, request, {
			gatewayRef: request.gatewayRef,
			gatewayRefundRef: `fake_rf_${randomString(12)}`,
			gatewayStatus: GatewayTxnStatus.PROCESSED,
			amount: request.amount,
			fee: 0,
		});
	}

	async fetchStatus(reqId, request) {
		return this.respond('fetchStatus', GatewayOperation.FETCH_STATUS, request, {
			gatewayRef: request.gatewayRef ?? null,
			gatewayStatus: GatewayTxnStatus.CAPTURED,
		});
	}

	async fetchRefundStatus(reqId, request) {
		return this.respond('fetchRefundStatus', GatewayOperation.FETCH_REFUND_STATUS, request, {
			gatewayRefundRef: request.gatewayRefundRef ?? null,
			gatewayStatus: GatewayTxnStatus.PROCESSED,
		});
	}

	async healthCheck() {
		return { healthy: this.healthy, latencyMs: 1, error: this.healthy ? null : 'Gateway is not responding' };
	}

	verifyCallback(rawBody, signatureHeader) {
		return verifySignature(callbackSecret, rawBody, signatureHeader).valid;
	}

	/** The fake's native callback body IS a JSON NormalizedGatewayEvent (without gatewayCode / raw). */
	parseCallback(rawBody) {
		const body = JSON.parse(rawBody);
		return {
			gatewayCode: this.gatewayCode,
			eventId: body.eventId,
			type: body.type,
			gatewayRef: body.gatewayRef,
			gatewayRefundRef: body.gatewayRefundRef ?? null,
			paymentId: body.paymentId ?? null,
			refundId: body.refundId ?? null,
			amount: body.amount,
			fee: body.fee ?? null,
			error: body.error ?? null,
			occurredAt: body.occurredAt ?? new Date().toISOString(),
			raw: body,
		};
	}
}

/**
 * Replaces the registered gateway clients with fakes (the three simulated-gateway codes of the
 * test fixture unless given - the gateway rows createGateways() inserts).
 * Call in beforeAll / beforeEach; pair with restoreGateways() in afterAll when other tests in
 * the file need the real clients.
 * @param {string[]} [codes]
 * @returns {Record<string, FakeGatewayClient>} fakes by gateway code
 */
function installFakeGateways(codes = SimGatewayCodes) {
	const fakes = {};
	for (const code of codes) {
		fakes[code] = new FakeGatewayClient(code);
		GatewayFactory.register(code, fakes[code]);
	}
	return fakes;
}

/**
 * Puts the file's own gateway clients back: the production registration (Razorpay) plus the
 * simulated gateways when this test file registered them (registerSimulatedGateways()).
 */
function restoreGateways() {
	GatewayFactory.clear();
	require('../../src/modules/payment/gateways/RegisterGateways.js').registerGateways();
	const simulated = require('../fixtures/simulatedGateway/index.js');
	const codes = simulated.activeSimulatedCodes();
	if (codes) simulated.registerSimulatedGateways(codes);
}

/**
 * Builds a signed callback of a fake gateway: `{ rawBody, signature }` ready for
 * `POST /webhooks/gateways/:gatewayCode` (header X-Gateway-Signature) or
 * webhookService.receiveGatewayCallback(code, rawBody, signature).
 * @param {object} event fields of the NormalizedGatewayEvent (eventId, type, gatewayRef, paymentId, amount ...)
 */
function buildFakeCallback(event) {
	const rawBody = JSON.stringify({
		eventId: `fake_evt_${randomString(12)}`,
		occurredAt: new Date().toISOString(),
		...event,
	});
	return { rawBody, signature: signPayload(callbackSecret, rawBody) };
}

module.exports = { FakeGatewayClient, installFakeGateways, restoreGateways, buildFakeCallback };
