/**
 * Cross-module concurrency guarantees, through the merchant API with the real simulated gateways,
 * the real ledger and the real webhook dispatch:
 *  - 20 simultaneous identical payment requests (same Idempotency-Key) create exactly one payment
 *  - simultaneous refunds never refund more than was captured, on PayFlow's side, the gateway's
 *    side or in the ledger
 *  - simultaneous captures of one authorization capture it once
 */
const { registerSimulatedGateways } = require('./fixtures/simulatedGateway');
const { asMerchantStored, clearTestDb, createGateways, createMerchantWithTeam, useTestDb } = require('./helpers');
const GatewayTransaction = require('../src/database/models/gatewayTransaction.js');
const LedgerTransaction = require('../src/database/models/ledgerTransaction.js');
const Payment = require('../src/database/models/payment.js');
const PaymentAttempt = require('../src/database/models/paymentAttempt.js');
const Refund = require('../src/database/models/refund.js');
const ledgerService = require('../src/modules/ledger/service.js');

const CARD = { method: 'card', methodDetails: { cardNetwork: 'mastercard', cardLast4: '5100' } };

describe('concurrency across modules', () => {
	useTestDb('concurrency');
	beforeAll(() => registerSimulatedGateways());
	let team;
	let client;

	beforeEach(async () => {
		await clearTestDb();
		await createGateways();
		team = await createMerchantWithTeam();
		client = asMerchantStored(team.merchant._id, team.apiKeySecret);
	});

	/** A captured payment made through the API (gateway row + ledger posting exist). */
	async function capturedPayment(amount) {
		const res = await client
			.post('/api/v1/payments')
			.send({ amount, ...CARD, simulate: { outcome: 'SUCCESS' }, routing: { preferredGateway: 'sim_bravo' } });
		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe('CAPTURED');
		return res.body.data;
	}

	it('20 identical payment requests with one Idempotency-Key create exactly one payment', async () => {
		const body = { amount: 432100, ...CARD, orderId: 'race-1', simulate: { outcome: 'SUCCESS' } };
		const responses = await Promise.all(
			Array.from({ length: 20 }, () => client.post('/api/v1/payments').set('Idempotency-Key', 'race-key-1').send(body))
		);

		const created = responses.filter((res) => res.status === 200);
		const inProgress = responses.filter((res) => res.status === 409);
		expect(created.length + inProgress.length).toBe(20);
		expect(created.length).toBeGreaterThanOrEqual(1);
		for (const res of inProgress) expect(res.body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS');
		const ids = new Set(created.map((res) => res.body.data.id));
		expect(ids.size).toBe(1);

		expect(await Payment.countDocuments({ merchantId: team.merchant._id })).toBe(1);
		const [paymentId] = ids;
		expect(await PaymentAttempt.countDocuments({ paymentId })).toBe(1);
		expect(await GatewayTransaction.countDocuments({ paymentId, kind: 'PAYMENT' })).toBe(1);
		expect(await LedgerTransaction.countDocuments({ paymentId, type: 'PAYMENT_CAPTURE' })).toBe(1);

		// Once the first request has finished, a retry is a replay of the stored answer.
		const retry = await client.post('/api/v1/payments').set('Idempotency-Key', 'race-key-1').send(body);
		expect(retry.status).toBe(200);
		expect(retry.headers['idempotent-replayed']).toBe('true');
		expect(retry.body.data.id).toBe(paymentId);
	});

	it('concurrent refunds never refund more than was captured', async () => {
		const payment = await capturedPayment(500000);

		const responses = await Promise.all(
			Array.from({ length: 8 }, (_, index) =>
				client
					.post(`/api/v1/payments/${payment.id}/refunds`)
					.set('Idempotency-Key', `refund-race-${index}`)
					.send({ amount: 100000, simulate: { outcome: 'SUCCESS' } })
			)
		);

		const processed = responses.filter((res) => res.status === 200 && res.body.data.status === 'PROCESSED');
		const refused = responses.filter((res) => res.status !== 200);
		expect(processed.length + refused.length).toBe(8);
		expect(processed.length).toBeLessThanOrEqual(5);
		for (const res of refused) {
			expect(['REFUND_AMOUNT_EXCEEDS_AVAILABLE', 'REFUND_NOT_ALLOWED', 'RESOURCE_LOCKED']).toContain(
				res.body.error.code
			);
		}

		const refundedTotal = processed.length * 100000;
		const stored = await Payment.findById(payment.id).lean();
		expect(stored.amountRefunded).toBe(refundedTotal);
		expect(stored.amountRefundPending).toBe(0);
		expect(stored.amountRefunded).toBeLessThanOrEqual(stored.amountCaptured);
		expect(stored.status).toBe(refundedTotal === 500000 ? 'REFUNDED' : 'PARTIALLY_REFUNDED');

		const refunds = await Refund.find({ paymentId: payment.id, status: 'PROCESSED' }).lean();
		expect(refunds).toHaveLength(processed.length);

		const gatewayRow = await GatewayTransaction.findOne({ paymentId: payment.id, kind: 'PAYMENT' }).lean();
		expect(gatewayRow.amountRefunded).toBe(refundedTotal);
		const gatewayRefunds = await GatewayTransaction.find({ paymentId: payment.id, kind: 'REFUND' }).lean();
		expect(gatewayRefunds.reduce((sum, row) => sum + row.amount, 0)).toBe(refundedTotal);

		const ledgerRefunds = await LedgerTransaction.find({ paymentId: payment.id, type: 'REFUND' }).lean();
		expect(ledgerRefunds.reduce((sum, txn) => sum + txn.totalAmount, 0)).toBe(refundedTotal);

		const integrity = await ledgerService.verifyBalances({});
		expect(integrity.data).toMatchObject({ consistent: true, balanced: true });
	});

	it('concurrent refunds without an amount refund the payment exactly once in full', async () => {
		const payment = await capturedPayment(300000);

		const responses = await Promise.all(
			Array.from({ length: 6 }, () =>
				client.post(`/api/v1/payments/${payment.id}/refunds`).send({ simulate: { outcome: 'SUCCESS' } })
			)
		);

		const processed = responses.filter((res) => res.status === 200 && res.body.data.status === 'PROCESSED');
		expect(processed).toHaveLength(1);
		expect(processed[0].body.data.amount).toBe(300000);
		const stored = await Payment.findById(payment.id).lean();
		expect(stored).toMatchObject({ status: 'REFUNDED', amountRefunded: 300000, amountRefundPending: 0 });
	});

	it('concurrent captures of one authorization capture it once', async () => {
		const res = await client
			.post('/api/v1/payments')
			.send({ amount: 210000, ...CARD, captureMode: 'manual', simulate: { outcome: 'SUCCESS' } });
		expect(res.body.data.status).toBe('AUTHORIZED');
		const paymentId = res.body.data.id;

		const captures = await Promise.all(
			Array.from({ length: 5 }, () => client.post(`/api/v1/payments/${paymentId}/capture`).send({}))
		);
		const succeeded = captures.filter((capture) => capture.status === 200);
		expect(succeeded).toHaveLength(1);
		for (const capture of captures.filter((item) => item.status !== 200)) {
			expect(['INVALID_PAYMENT_STATE', 'RESOURCE_LOCKED']).toContain(capture.body.error.code);
		}
		expect(await LedgerTransaction.countDocuments({ paymentId, type: 'PAYMENT_CAPTURE' })).toBe(1);
		const stored = await Payment.findById(paymentId).lean();
		expect(stored).toMatchObject({ status: 'CAPTURED', amountCaptured: 210000 });
	});
});
