const { registerRazorpayMock, MOCK_CREDENTIALS } = require('../../../tests/fixtures/razorpayMock');
const {
	useTestDb,
	clearTestDb,
	api,
	asMerchant,
	createAcquirer,
	createMerchantWithTeam,
	createRazorpayGateway,
	restoreGateways,
} = require('../../../tests/helpers');
const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const InboundGatewayEvent = require('../../database/models/inboundGatewayEvent.js');
const LedgerTransaction = require('../../database/models/ledgerTransaction.js');
const Payment = require('../../database/models/payment.js');
const Refund = require('../../database/models/refund.js');
const { queue } = require('../../shared/queue/index.js');
const { invalidateMerchantClient } = require('../payment/gateways/merchantClients.js');

/**
 * POST /webhooks/razorpay/:merchantId (verified with that merchant's own webhook secret): raw-body signature (X-Razorpay-Signature), de-duplication on
 * X-Razorpay-Event-Id, the gateway record written from the webhook, and idempotency with the
 * hosted checkout's completion (whichever arrives second is a no-op).
 */

const CARD = { amount: 200000, currency: 'INR', method: 'card' };

describe('Razorpay webhooks', () => {
	useTestDb('razorpay_webhook');
	let team;
	let mock;

	beforeEach(async () => {
		await clearTestDb();
		team = await createMerchantWithTeam();
		await createRazorpayGateway();
		({ mock } = registerRazorpayMock());
	});
	afterEach(() => restoreGateways());

	async function createPayment(fields = {}) {
		const res = await asMerchant(team.merchant._id, team.apiKeySecret)
			.post('/api/v1/payments')
			.send({ ...CARD, ...fields });
		expect(res.status).toBe(201);
		const token = new URL(res.body.data.nextAction.url).searchParams.get('token');
		return { payment: res.body.data, token };
	}

	const merchantPath = () => `/webhooks/razorpay/${team.merchant._id}`;

	function send(hook, path = merchantPath()) {
		return api().post(path).set(hook.headers).send(hook.rawBody);
	}

	it('payment.captured (account auto-capture): verified, recorded, applied with Razorpay fee', async () => {
		const { payment } = await createPayment();
		const { payment: entity } = mock.customerPays(payment.gatewayRef, { outcome: 'captured' });
		const res = await send(mock.webhook('payment.captured', { payment: mock.payment(entity.id) }));
		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe('PROCESSED');
		const stored = await Payment.findById(payment.id).lean();
		expect(stored).toMatchObject({
			status: 'CAPTURED',
			amountCaptured: 200000,
			fees: { gatewayFee: mock.feeOf(200000).fee },
		});
		expect(await GatewayTransaction.findOne({ gatewayPaymentRef: entity.id }).lean()).toMatchObject({
			status: 'CAPTURED',
			source: 'WEBHOOK',
			tax: mock.feeOf(200000).tax,
		});
		expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(0);
	});

	it('payment.authorized: AUTHORIZED, then PayFlow captures it (auto-capture job)', async () => {
		const { payment } = await createPayment();
		const { payment: entity } = mock.customerPays(payment.gatewayRef);
		const res = await send(mock.webhook('payment.authorized', { payment: mock.payment(entity.id) }));
		expect(res.body.data.status).toBe('PROCESSED');
		expect((await Payment.findById(payment.id).lean()).status).toBe('AUTHORIZED');

		await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.auto_capture'] });
		expect((await Payment.findById(payment.id).lean()).status).toBe('CAPTURED');
		expect(mock.callsTo('POST', `/payments/${entity.id}/capture`)).toHaveLength(1);
		expect(mock.payment(entity.id).status).toBe('captured');
	});

	it('manual capture mode: payment.authorized leaves the payment AUTHORIZED (no capture job)', async () => {
		const { payment } = await createPayment({ captureMode: 'manual' });
		const { payment: entity } = mock.customerPays(payment.gatewayRef);
		await send(mock.webhook('payment.authorized', { payment: mock.payment(entity.id) }));
		await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.auto_capture'] });
		expect((await Payment.findById(payment.id).lean()).status).toBe('AUTHORIZED');
		expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(0);
	});

	it('payment.failed fails the payment with the mapped decline', async () => {
		const { payment } = await createPayment();
		const { payment: entity } = mock.customerPays(payment.gatewayRef, {
			outcome: 'failed',
			errorReason: 'card_expired',
		});
		const res = await send(mock.webhook('payment.failed', { payment: entity }));
		expect(res.body.data.status).toBe('PROCESSED');
		expect(await Payment.findById(payment.id).lean()).toMatchObject({
			status: 'FAILED',
			failure: { code: 'EXPIRED_CARD', retryable: false },
		});
	});

	it('rejects a tampered body, a missing signature, another secret and a merchant without a webhook secret (401)', async () => {
		const { payment } = await createPayment();
		const { payment: entity } = mock.customerPays(payment.gatewayRef, { outcome: 'captured' });
		const hook = mock.webhook('payment.captured', { payment: mock.payment(entity.id) });

		const tampered = await api()
			.post(merchantPath())
			.set(hook.headers)
			.send(hook.rawBody.replace('"amount":200000', '"amount":1'));
		expect(tampered.status).toBe(401);
		expect(tampered.body.error.code).toBe('WEBHOOK_SIGNATURE_INVALID');

		const unsigned = await api()
			.post(merchantPath())
			.set({ 'Content-Type': 'application/json', 'X-Razorpay-Event-Id': hook.eventId })
			.send(hook.rawBody);
		expect(unsigned.status).toBe(401);

		const wrongSecret = mock.webhook('payment.captured', { payment: mock.payment(entity.id) }, { secret: 'another' });
		expect((await send(wrongSecret)).status).toBe(401);

		// An unknown merchant answers exactly like a bad signature.
		const unknown = await send(hook, '/webhooks/razorpay/mer_unknown000000000000001');
		expect(unknown.status).toBe(401);
		expect(unknown.body).toEqual(tampered.body);

		expect(await InboundGatewayEvent.countDocuments()).toBe(0);
		expect((await Payment.findById(payment.id).lean()).status).toBe('PENDING');

		// The merchant's entry has no webhook secret: nothing verifies.
		await createAcquirer(team.merchant._id, 'razorpay', {
			secrets: { keySecret: MOCK_CREDENTIALS.keySecret },
		});
		invalidateMerchantClient(team.merchant._id, 'razorpay');
		const noSecret = await send(hook);
		expect(noSecret.status).toBe(401);
		expect(noSecret.body).toEqual(tampered.body);
	});

	it('the platform URL /webhooks/razorpay is gone without platform keys (404)', async () => {
		const { payment } = await createPayment();
		const { payment: entity } = mock.customerPays(payment.gatewayRef, { outcome: 'captured' });
		const hook = mock.webhook('payment.captured', { payment: mock.payment(entity.id) });
		for (const path of ['/webhooks/razorpay', '/webhooks/gateways/razorpay']) {
			const res = await send(hook, path);
			expect(res.status).toBe(404);
			expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
		}
		expect(await InboundGatewayEvent.countDocuments()).toBe(0);
		expect((await Payment.findById(payment.id).lean()).status).toBe('PENDING');
	});

	it('de-duplicates on X-Razorpay-Event-Id', async () => {
		const { payment } = await createPayment();
		const { payment: entity } = mock.customerPays(payment.gatewayRef, { outcome: 'captured' });
		const hook = mock.webhook('payment.captured', { payment: mock.payment(entity.id) });
		expect((await send(hook)).body.data.status).toBe('PROCESSED');
		const again = await send(hook);
		expect(again.status).toBe(200);
		expect(again.body.data.status).toBe('DUPLICATE');
		// Merchant routes keep event ids per merchant (two accounts may reuse an id).
		const inbound = await InboundGatewayEvent.findOne({ eventId: `${team.merchant._id}:${hook.eventId}` }).lean();
		expect(inbound).toMatchObject({
			gatewayCode: 'razorpay',
			merchantId: team.merchant._id,
			receivedCount: 2,
			status: 'PROCESSED',
			paymentId: payment.id,
		});
		expect(await LedgerTransaction.countDocuments({ paymentId: payment.id, type: 'PAYMENT_CAPTURE' })).toBe(1);
	});

	it('checkout completion first, webhooks second: the webhooks change nothing', async () => {
		const { payment, token } = await createPayment();
		const { checkout, payment: entity } = mock.customerPays(payment.gatewayRef);
		await api()
			.post(`/checkout/${payment.id}/complete`)
			.type('form')
			.send({ token, ...checkout });
		expect((await Payment.findById(payment.id).lean()).status).toBe('CAPTURED');

		const authorized = await send(
			mock.webhook('payment.authorized', { payment: { ...mock.payment(entity.id), status: 'authorized' } })
		);
		const captured = await send(mock.webhook('payment.captured', { payment: mock.payment(entity.id) }));
		const paid = await send(
			mock.webhook('order.paid', { payment: mock.payment(entity.id), order: mock.order(payment.gatewayRef) })
		);
		expect([authorized, captured, paid].map((res) => res.body.data.status)).toEqual(['IGNORED', 'IGNORED', 'IGNORED']);
		expect(await LedgerTransaction.countDocuments({ paymentId: payment.id, type: 'PAYMENT_CAPTURE' })).toBe(1);
		expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(1);
	});

	it('webhook first, checkout completion second: the completion is a no-op redirect', async () => {
		const { payment, token } = await createPayment();
		const { checkout, payment: entity } = mock.customerPays(payment.gatewayRef);
		await send(mock.webhook('payment.authorized', { payment: mock.payment(entity.id) }));
		await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.auto_capture'] });
		// A redelivered, out-of-date payment.authorized after the capture (new event id).
		const late = await send(
			mock.webhook('payment.authorized', { payment: { ...mock.payment(entity.id), status: 'authorized' } })
		);
		expect(late.body.data.status).toBe('IGNORED');

		const res = await api()
			.post(`/checkout/${payment.id}/complete`)
			.type('form')
			.send({ token, ...checkout });
		expect(res.status).toBe(303);
		expect((await Payment.findById(payment.id).lean()).status).toBe('CAPTURED');
		expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(1);
		expect(await LedgerTransaction.countDocuments({ paymentId: payment.id, type: 'PAYMENT_CAPTURE' })).toBe(1);
		// The gateway row never moves backwards, whatever the order of the events.
		expect(await GatewayTransaction.findOne({ gatewayPaymentRef: entity.id }).lean()).toMatchObject({
			status: 'CAPTURED',
		});
	});

	it('refund.processed finishes a PENDING refund (looked up by its PayFlow id in notes)', async () => {
		const { payment } = await createPayment();
		const { payment: entity } = mock.customerPays(payment.gatewayRef, { outcome: 'captured' });
		await send(mock.webhook('payment.captured', { payment: mock.payment(entity.id) }));
		mock.nextRefunds('pending');
		const created = await asMerchant(team.merchant._id, team.apiKeySecret)
			.post(`/api/v1/payments/${payment.id}/refunds`)
			.send({ amount: 50000 });
		expect(created.status).toBe(201);
		expect(created.body.data).toMatchObject({ status: 'PENDING', amount: 50000 });
		const refundEntity = mock.settleRefund(created.body.data.gatewayRefundRef, 'processed');

		const res = await send(
			mock.webhook('refund.processed', { refund: refundEntity, payment: mock.payment(entity.id) })
		);
		expect(res.body.data.status).toBe('PROCESSED');
		expect(await Refund.findById(created.body.data.id).lean()).toMatchObject({ status: 'PROCESSED' });
		expect(await Payment.findById(payment.id).lean()).toMatchObject({
			status: 'PARTIALLY_REFUNDED',
			amountRefunded: 50000,
			amountRefundPending: 0,
		});
		expect(await GatewayTransaction.findOne({ kind: 'REFUND', refundId: created.body.data.id }).lean()).toMatchObject({
			status: 'PROCESSED',
		});
	});

	it('refund.failed releases the reservation', async () => {
		const { payment } = await createPayment();
		const { payment: entity } = mock.customerPays(payment.gatewayRef, { outcome: 'captured' });
		await send(mock.webhook('payment.captured', { payment: mock.payment(entity.id) }));
		mock.nextRefunds('pending');
		const created = await asMerchant(team.merchant._id, team.apiKeySecret)
			.post(`/api/v1/payments/${payment.id}/refunds`)
			.send({});
		const refundEntity = mock.settleRefund(created.body.data.gatewayRefundRef, 'failed');
		await send(mock.webhook('refund.failed', { refund: refundEntity, payment: mock.payment(entity.id) }));
		expect(await Refund.findById(created.body.data.id).lean()).toMatchObject({ status: 'FAILED' });
		expect(await Payment.findById(payment.id).lean()).toMatchObject({ status: 'CAPTURED', amountRefundPending: 0 });
	});

	it('events PayFlow does not act on are stored and answered IGNORED (Razorpay does not redeliver)', async () => {
		const res = await send(mock.webhook('payment.dispute.created', {}));
		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe('IGNORED');
		expect(await InboundGatewayEvent.findOne({}).lean()).toMatchObject({
			type: 'razorpay.payment.dispute.created',
			status: 'IGNORED',
			error: 'UNSUPPORTED_EVENT',
		});
	});

	it('a capture reported after the payment was cancelled is reversed, never resurrected', async () => {
		const { payment, token } = await createPayment();
		await api().post(`/checkout/${payment.id}/cancel`).type('form').send({ token });
		expect((await Payment.findById(payment.id).lean()).status).toBe('CANCELLED');

		const { payment: entity } = mock.customerPays(payment.gatewayRef, { outcome: 'captured' });
		const res = await send(mock.webhook('payment.captured', { payment: mock.payment(entity.id) }));
		expect(res.body.data.status).toBe('IGNORED');
		await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.reverse_late_charge'] });
		expect((await Payment.findById(payment.id).lean()).status).toBe('CANCELLED');
		expect(mock.payment(entity.id)).toMatchObject({ status: 'refunded', amount_refunded: 200000 });
	});

	it('the generic route /webhooks/gateways/razorpay/:merchantId reads the same Razorpay headers', async () => {
		const { payment } = await createPayment();
		const { payment: entity } = mock.customerPays(payment.gatewayRef, { outcome: 'captured' });
		const res = await send(
			mock.webhook('payment.captured', { payment: mock.payment(entity.id) }),
			`/webhooks/gateways/razorpay/${team.merchant._id}`
		);
		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe('PROCESSED');
	});
});
