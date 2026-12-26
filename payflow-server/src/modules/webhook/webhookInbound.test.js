const webhookService = require('./service.js');
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const { callbackSecret, signPayload } = require('../../../tests/helpers/gatewaySignatures.js');
const {
	useTestDb,
	clearTestDb,
	createMerchantWithTeam,
	createAdmin,
	createPayment,
	api,
	asUser,
	installFakeGateways,
	restoreGateways,
	buildFakeCallback,
} = require('../../../tests/helpers/index.js');
const config = require('../../config.js');
const InboundGatewayEvent = require('../../database/models/inboundGatewayEvent.js');
const { GATEWAY_SIGNATURE_HEADER } = require('../../shared/utils/crypto.js');
const { ok, fail } = require('../../shared/utils/serviceResult.js');
const paymentService = require('../payment/service.js');
const refundService = require('../refund/service.js');

// Load the app (and its real gateway registrations) BEFORE the fakes replace them.
require('../../app.js');

const CALLBACK = (code) => `/webhooks/gateways/${code}`;

/** POSTs a raw callback body exactly as a gateway would. */
function postCallback(code, rawBody, signature) {
	const req = api().post(CALLBACK(code)).set('Content-Type', 'application/json');
	if (signature !== undefined) req.set(GATEWAY_SIGNATURE_HEADER, signature);
	return req.send(rawBody);
}

describe('inbound gateway callbacks (/webhooks/gateways/:gatewayCode)', () => {
	useTestDb();
	beforeAll(() => registerSimulatedGateways());
	let team;
	let payment;
	let applyPayment;
	let applyRefund;

	beforeAll(() => {
		installFakeGateways();
	});
	afterAll(() => restoreGateways());

	beforeEach(async () => {
		await clearTestDb();
		team = await createMerchantWithTeam();
		payment = await createPayment(team.merchant._id, { status: 'PENDING', gatewayRef: 'fake_ref_0001' });
		applyPayment = jest
			.spyOn(paymentService, 'applyGatewayEvent')
			.mockImplementation(async (event) =>
				ok({ applied: true, paymentId: event.paymentId, refundId: null, reason: null }, 'Gateway event applied')
			);
		applyRefund = jest
			.spyOn(refundService, 'applyGatewayEvent')
			.mockImplementation(async (event) =>
				ok({ applied: true, paymentId: event.paymentId, refundId: event.refundId, reason: null })
			);
	});

	const capturedEvent = (overrides = {}) =>
		buildFakeCallback({
			eventId: 'evt_gw_captured_0001',
			type: 'payment.captured',
			gatewayRef: 'fake_ref_0001',
			paymentId: payment._id,
			amount: 500000,
			fee: 10000,
			...overrides,
		});

	it('verifies, stores and hands a payment event to the payment service', async () => {
		const { rawBody, signature } = capturedEvent();

		const res = await postCallback('sim_bravo', rawBody, signature);

		expect(res.status).toBe(200);
		expect(res.body.status).toBe(true);
		expect(res.body.data.status).toBe('PROCESSED');
		expect(res.body.data.inboundEventId).toMatch(/^ige_/);

		expect(applyPayment).toHaveBeenCalledTimes(1);
		const [event, ctx] = applyPayment.mock.calls[0];
		expect(event).toMatchObject({
			gatewayCode: 'sim_bravo',
			eventId: 'evt_gw_captured_0001',
			type: 'payment.captured',
			gatewayRef: 'fake_ref_0001',
			paymentId: payment._id,
			amount: 500000,
			fee: 10000,
		});
		expect(ctx.actor).toEqual({ type: 'gateway', id: 'sim_bravo' });
		expect(applyRefund).not.toHaveBeenCalled();

		const stored = await InboundGatewayEvent.findById(res.body.data.inboundEventId).lean();
		expect(stored).toMatchObject({
			gatewayCode: 'sim_bravo',
			eventId: 'evt_gw_captured_0001',
			type: 'payment.captured',
			status: 'PROCESSED',
			error: null,
			paymentId: payment._id,
			merchantId: team.merchant._id,
			receivedCount: 1,
		});
		expect(stored.processedAt).toBeTruthy();
		expect(stored.payload).toMatchObject({ eventId: 'evt_gw_captured_0001', amount: 500000 });
	});

	it('routes refund events to the refund service', async () => {
		const { rawBody, signature } = buildFakeCallback({
			eventId: 'evt_gw_refund_0001',
			type: 'refund.processed',
			gatewayRef: 'fake_ref_0001',
			gatewayRefundRef: 'fake_rf_0001',
			paymentId: payment._id,
			refundId: 'ref_test000000000000000001',
			amount: 100000,
		});
		const res = await postCallback('sim_alpha', rawBody, signature);

		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe('PROCESSED');
		expect(applyRefund).toHaveBeenCalledTimes(1);
		expect(applyPayment).not.toHaveBeenCalled();
		const stored = await InboundGatewayEvent.findOne({ eventId: 'evt_gw_refund_0001' }).lean();
		expect(stored).toMatchObject({ refundId: 'ref_test000000000000000001', gatewayRefundRef: 'fake_rf_0001' });
	});

	describe('signature check', () => {
		it('rejects a tampered body and stores nothing', async () => {
			const { rawBody, signature } = capturedEvent();
			const tampered = rawBody.replace('500000', '900000');

			const res = await postCallback('sim_bravo', tampered, signature);

			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('WEBHOOK_SIGNATURE_INVALID');
			expect(applyPayment).not.toHaveBeenCalled();
			expect(await InboundGatewayEvent.countDocuments({})).toBe(0);
		});

		it('rejects a missing, malformed, wrongly keyed or stale signature', async () => {
			const { rawBody } = capturedEvent();
			const nowSec = Math.floor(Date.now() / 1000);
			const stale = signPayload(callbackSecret, rawBody, nowSec - 600);
			const future = signPayload(callbackSecret, rawBody, nowSec + 600);
			const wrongKey = signPayload('gwsec_somebody_else', rawBody);

			for (const signature of [undefined, '', 'garbage', 't=abc,v1=00', stale, future, wrongKey]) {
				const res = await postCallback('sim_bravo', rawBody, signature);
				expect({ signature, status: res.status, code: res.body.error?.code }).toEqual({
					signature,
					status: 401,
					code: 'WEBHOOK_SIGNATURE_INVALID',
				});
			}
			expect(applyPayment).not.toHaveBeenCalled();
			expect(await InboundGatewayEvent.countDocuments({})).toBe(0);
		});

		it("rejects a signature made for another gateway's body", async () => {
			const first = capturedEvent();
			const second = capturedEvent({ eventId: 'evt_gw_other_0001' });
			const res = await postCallback('sim_bravo', second.rawBody, first.signature);
			expect(res.status).toBe(401);
		});
	});

	describe('de-duplication', () => {
		it('processes a redelivered event once and answers DUPLICATE afterwards', async () => {
			const { rawBody, signature } = capturedEvent();

			const first = await postCallback('sim_bravo', rawBody, signature);
			const second = await postCallback('sim_bravo', rawBody, signature);
			// The same event re-signed later (a real redelivery carries a new timestamp).
			const resigned = await postCallback('sim_bravo', rawBody, signPayload(callbackSecret, rawBody));

			expect(first.body.data.status).toBe('PROCESSED');
			for (const res of [second, resigned]) {
				expect(res.status).toBe(200);
				expect(res.body.data).toEqual({ status: 'DUPLICATE', inboundEventId: first.body.data.inboundEventId });
			}
			expect(applyPayment).toHaveBeenCalledTimes(1);
			const stored = await InboundGatewayEvent.find({}).lean();
			expect(stored).toHaveLength(1);
			expect(stored[0].receivedCount).toBe(3);
		});

		it('processes an event once when the same callback arrives concurrently', async () => {
			applyPayment.mockImplementation(async (event) => {
				await new Promise((resolve) => setTimeout(resolve, 50));
				return ok({ applied: true, paymentId: event.paymentId, refundId: null, reason: null });
			});
			const { rawBody, signature } = capturedEvent();

			const responses = await Promise.all(
				Array.from({ length: 6 }, () => postCallback('sim_bravo', rawBody, signature))
			);

			expect(responses.every((res) => res.status === 200)).toBe(true);
			const statuses = responses.map((res) => res.body.data.status).sort();
			expect(statuses).toEqual(['DUPLICATE', 'DUPLICATE', 'DUPLICATE', 'DUPLICATE', 'DUPLICATE', 'PROCESSED']);
			expect(applyPayment).toHaveBeenCalledTimes(1);
			const stored = await InboundGatewayEvent.find({}).lean();
			expect(stored).toHaveLength(1);
			expect(stored[0]).toMatchObject({ status: 'PROCESSED', receivedCount: 6 });
		});

		it('keys events per gateway: the same event id from two gateways is two events', async () => {
			const { rawBody, signature } = capturedEvent();
			await postCallback('sim_bravo', rawBody, signature);
			const other = await postCallback('sim_charlie', rawBody, signature);
			expect(other.body.data.status).toBe('PROCESSED');
			expect(applyPayment).toHaveBeenCalledTimes(2);
		});

		it('retries an event whose first processing failed (FAILED -> redelivery continues it)', async () => {
			applyPayment.mockRejectedValueOnce(new Error('ledger unavailable'));
			const { rawBody, signature } = capturedEvent();

			const failed = await postCallback('sim_bravo', rawBody, signature);
			expect(failed.status).toBe(500);
			expect(failed.body.error.code).toBe('INTERNAL_ERROR');
			const afterFailure = await InboundGatewayEvent.findOne({}).lean();
			expect(afterFailure).toMatchObject({ status: 'FAILED', error: 'ledger unavailable' });

			const retried = await postCallback('sim_bravo', rawBody, signature);
			expect(retried.status).toBe(200);
			expect(retried.body.data).toEqual({ status: 'PROCESSED', inboundEventId: afterFailure._id });
			expect(applyPayment).toHaveBeenCalledTimes(2);
			expect(await InboundGatewayEvent.countDocuments({})).toBe(1);
		});

		it('also treats a failed ServiceResult from the payment service as a failure to retry', async () => {
			applyPayment.mockResolvedValueOnce(fail(409, 'Payment is locked', 'RESOURCE_LOCKED'));
			const { rawBody, signature } = capturedEvent();

			const res = await postCallback('sim_bravo', rawBody, signature);
			expect(res.status).toBe(409);
			expect((await InboundGatewayEvent.findOne({}).lean()).status).toBe('FAILED');
		});
	});

	it('marks an event that changed nothing as IGNORED with the reason', async () => {
		applyPayment.mockResolvedValueOnce(
			ok({ applied: false, paymentId: payment._id, refundId: null, reason: 'ALREADY_FINAL' })
		);
		const { rawBody, signature } = capturedEvent();

		const res = await postCallback('sim_bravo', rawBody, signature);

		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe('IGNORED');
		const stored = await InboundGatewayEvent.findOne({}).lean();
		expect(stored).toMatchObject({ status: 'IGNORED', error: 'ALREADY_FINAL', merchantId: team.merchant._id });

		const again = await postCallback('sim_bravo', rawBody, signature);
		expect(again.body.data.status).toBe('DUPLICATE');
		expect(applyPayment).toHaveBeenCalledTimes(1);
	});

	it('answers IGNORED for an event type no module handles', async () => {
		const { rawBody, signature } = capturedEvent({ eventId: 'evt_gw_dispute_0001', type: 'dispute.opened' });
		const res = await postCallback('sim_bravo', rawBody, signature);
		expect(res.body.data.status).toBe('IGNORED');
		expect((await InboundGatewayEvent.findOne({}).lean()).error).toBe('UNSUPPORTED_EVENT');
		expect(applyPayment).not.toHaveBeenCalled();
	});

	it('answers 404 GATEWAY_NOT_FOUND for an unknown gateway', async () => {
		const { rawBody, signature } = capturedEvent();
		const res = await postCallback('unknown_sim', rawBody, signature);
		expect(res.status).toBe(404);
		expect(res.body.error.code).toBe('GATEWAY_NOT_FOUND');
	});

	it('answers 400 VALIDATION_ERROR for a body the gateway client cannot parse', async () => {
		const rawBody = JSON.stringify({ type: 'payment.captured' });
		const res = await postCallback('sim_bravo', rawBody, signPayload(callbackSecret, rawBody));
		expect(res.status).toBe(400);
		expect(res.body.error.code).toBe('VALIDATION_ERROR');
		expect(await InboundGatewayEvent.countDocuments({})).toBe(0);
	});

	it('hands the headers a client declared, and no others, to verifyCallback and parseCallback', async () => {
		const { sim_bravo: client } = installFakeGateways();
		jest.spyOn(client, 'callbackHeaders', 'get').mockReturnValue({
			signature: GATEWAY_SIGNATURE_HEADER,
			extra: ['X-Acquirer-Timestamp', 'X-Not-Sent'],
		});
		const verify = jest.spyOn(client, 'verifyCallback');
		const parse = jest.spyOn(client, 'parseCallback');
		const { rawBody, signature } = capturedEvent();
		const res = await api()
			.post(CALLBACK('sim_bravo'))
			.set({ 'Content-Type': 'application/json', [GATEWAY_SIGNATURE_HEADER]: signature })
			.set({ 'X-Acquirer-Timestamp': '1700000000', 'X-Undeclared': 'x' })
			.send(rawBody);
		expect(res.status).toBe(200);
		const meta = expect.objectContaining({ headers: { 'x-acquirer-timestamp': '1700000000', 'x-not-sent': null } });
		expect(verify).toHaveBeenCalledWith(rawBody, signature, meta);
		expect(parse).toHaveBeenCalledWith(rawBody, meta);
	});

	it('is callable in-process by the simulator job (receiveGatewayCallback without HTTP)', async () => {
		const { rawBody, signature } = capturedEvent({ eventId: 'evt_gw_inprocess_01' });
		const first = await webhookService.receiveGatewayCallback('sim_bravo', rawBody, signature);
		const second = await webhookService.receiveGatewayCallback('SIM_BRAVO', rawBody, signature);

		expect(first).toMatchObject({ success: true, data: { status: 'PROCESSED' } });
		expect(second).toMatchObject({ success: true, data: { status: 'DUPLICATE' } });
		const bad = await webhookService.receiveGatewayCallback('sim_bravo', rawBody, 't=1,v1=00');
		expect(bad).toMatchObject({ success: false, statusCode: 401, code: 'WEBHOOK_SIGNATURE_INVALID' });
	});

	describe('GET /core/webhooks/inbound-events (admin)', () => {
		it('lists received callbacks with filters for admins only', async () => {
			const admin = await createAdmin();
			const a = capturedEvent();
			const b = capturedEvent({ eventId: 'evt_gw_failed_0001', type: 'payment.failed' });
			await postCallback('sim_bravo', a.rawBody, a.signature);
			await postCallback('sim_alpha', b.rawBody, b.signature);

			const all = await asUser(admin).get('/core/webhooks/inbound-events');
			expect(all.status).toBe(200);
			expect(all.body.pagination.totalItems).toBe(2);
			expect(all.body.data[0].eventId).toBe('evt_gw_failed_0001'); // newest first (-receivedAt)

			const byGateway = await asUser(admin).get('/core/webhooks/inbound-events?gatewayCode=sim_bravo');
			expect(byGateway.body.data.map((item) => item.eventId)).toEqual(['evt_gw_captured_0001']);
			const byType = await asUser(admin).get('/core/webhooks/inbound-events?type=payment.failed&status=PROCESSED');
			expect(byType.body.data).toHaveLength(1);
			const byPayment = await asUser(admin).get(`/core/webhooks/inbound-events?paymentId=${payment._id}`);
			expect(byPayment.body.data).toHaveLength(2);

			expect((await asUser(team.user).get('/core/webhooks/inbound-events')).status).toBe(403);
			expect((await asUser(admin).get('/core/webhooks/inbound-events?sort=eventId')).status).toBe(400);
		});
	});
});

describe('development webhook sink (/webhooks/sink/:behavior)', () => {
	const sink = (behavior, attempt) => {
		const req = api().post(`/webhooks/sink/${behavior}`).set('X-PayFlow-Event-Id', 'evt_sink0001');
		if (attempt) req.set('X-PayFlow-Attempt', String(attempt));
		return req.send({ id: 'evt_sink0001' });
	};

	it('ok answers 200 with a receipt', async () => {
		const res = await sink('ok', 1);
		expect(res.status).toBe(200);
		expect(res.body.data).toEqual({ received: true, eventId: 'evt_sink0001', attempt: 1 });
	});

	it('fail answers 500', async () => {
		expect((await sink('fail', 1)).status).toBe(500);
	});

	it('flaky fails attempts 1 and 2 and then answers 200', async () => {
		expect((await sink('flaky', 1)).status).toBe(500);
		expect((await sink('flaky', 2)).status).toBe(500);
		const third = await sink('flaky', 3);
		expect(third.status).toBe(200);
		expect(third.body.data.attempt).toBe(3);
	});

	it('slow answers after twice the delivery timeout', async () => {
		const started = Date.now();
		const res = await sink('slow', 1);
		expect(res.status).toBe(200);
		expect(Date.now() - started).toBeGreaterThanOrEqual(2 * config.webhooks.timeoutMs - 20);
	});

	it('an unknown behaviour is 404 ROUTE_NOT_FOUND', async () => {
		const res = await sink('explode', 1);
		expect(res.status).toBe(404);
		expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
	});
});
