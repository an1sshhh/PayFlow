const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	asUser,
} = require('../../../tests/helpers');
const Gateway = require('../../database/models/gateway.js');
const Payment = require('../../database/models/payment.js');
const PaymentAttempt = require('../../database/models/paymentAttempt.js');
const ReconciliationDiscrepancy = require('../../database/models/reconciliationDiscrepancy.js');
const Refund = require('../../database/models/refund.js');
const WebhookDelivery = require('../../database/models/webhookDelivery.js');
const { queue } = require('../../shared/queue/index.js');
const { newId } = require('../../shared/utils/ids.js');
const ledgerService = require('../ledger/service.js');

// A fixed window so that buckets are deterministic: 2026-03-10 00:00 - 06:00 UTC.
const FROM = new Date('2026-03-10T00:00:00.000Z');
const TO = new Date('2026-03-10T06:00:00.000Z');
const at = (hour, minute = 0) => new Date(Date.UTC(2026, 2, 10, hour, minute));
const windowQuery = `from=${FROM.toISOString()}&to=${TO.toISOString()}`;

/** Inserts a payment and moves its createdAt into the fixed window (timestamps are managed by Mongoose). */
async function paymentAt(merchantId, createdAt, overrides = {}) {
	const payment = await createPayment(merchantId, overrides);
	await Payment.collection.updateOne({ _id: payment._id }, { $set: { createdAt } });
	return { ...payment, createdAt };
}

async function attempt(payment, sequence, gatewayCode, status, { latencyMs = 200, retryable = false } = {}) {
	const doc = await PaymentAttempt.create({
		paymentId: payment._id,
		merchantId: payment.merchantId,
		gatewayCode,
		sequence,
		isFallback: sequence > 1,
		status,
		amount: payment.amount,
		currency: 'INR',
		method: payment.method,
		latencyMs,
		error: status === 'FAILED' || status === 'TIMEOUT' ? { code: 'GATEWAY_ERROR', message: 'x', retryable } : null,
	});
	await PaymentAttempt.collection.updateOne({ _id: doc._id }, { $set: { createdAt: payment.createdAt } });
}

describe('dashboard', () => {
	useTestDb();
	beforeAll(() => registerSimulatedGateways());
	let team;
	let other;
	let admin;

	/**
	 * Merchant A (team), inside the window:
	 *   p1 card  CAPTURED 500000 on sim_bravo, 1 attempt, fees 10000 + 1250, refund 100000 processed   (hour 0)
	 *   p2 upi   CAPTURED 300000 on sim_charlie, 2 attempts (sim_bravo timeout, sim_charlie success)       (hour 1)
	 *   p3 card  FAILED CARD_DECLINED on sim_bravo                                                     (hour 1)
	 *   p4 card  FAILED ALL_GATEWAYS_FAILED                                                               (hour 3)
	 *   p5 card  PENDING on sim_alpha                                                                      (hour 3)
	 *   p6 card  AUTHORIZED 200000 on sim_bravo                                                        (hour 5)
	 * Merchant B (other): one card payment CAPTURED 999900 on sim_bravo (hour 2).
	 * Outside the window: one more CAPTURED payment of A (must never be counted).
	 */
	beforeEach(async () => {
		await clearTestDb();
		await createGateways();
		[team, other, admin] = await Promise.all([createMerchantWithTeam(), createMerchantWithTeam(), createAdmin()]);
		const a = team.merchant._id;

		const p1 = await paymentAt(a, at(0, 10), {
			amount: 500000,
			attemptCount: 1,
			fees: { gatewayFee: 10000, platformFee: 1250, totalFee: 11250 },
			amountRefunded: 100000,
			status: 'PARTIALLY_REFUNDED',
		});
		const p2 = await paymentAt(a, at(1, 5), {
			amount: 300000,
			method: 'upi',
			gatewayCode: 'sim_charlie',
			attemptCount: 2,
			fees: { gatewayFee: 1500, platformFee: 750, totalFee: 2250 },
		});
		const p3 = await paymentAt(a, at(1, 40), {
			status: 'FAILED',
			attemptCount: 1,
			failure: { code: 'CARD_DECLINED', message: 'declined', gatewayCode: 'sim_bravo', retryable: false },
		});
		await paymentAt(a, at(3, 0), {
			status: 'FAILED',
			attemptCount: 0,
			gatewayCode: null,
			failure: { code: 'ALL_GATEWAYS_FAILED', message: 'no luck', gatewayCode: null, retryable: true },
		});
		const p5 = await paymentAt(a, at(3, 30), { status: 'PENDING', gatewayCode: 'sim_alpha', attemptCount: 1 });
		await paymentAt(a, at(5, 59), { status: 'AUTHORIZED', amount: 200000, attemptCount: 1 });
		await paymentAt(a, new Date('2026-03-11T12:00:00.000Z'), { amount: 777700 });
		await paymentAt(other.merchant._id, at(2, 0), { amount: 999900, attemptCount: 1 });

		await attempt(p1, 1, 'sim_bravo', 'SUCCESS', { latencyMs: 100 });
		await attempt(p2, 1, 'sim_bravo', 'TIMEOUT', { latencyMs: 3000, retryable: true });
		await attempt(p2, 2, 'sim_charlie', 'SUCCESS', { latencyMs: 400 });
		await attempt(p3, 1, 'sim_bravo', 'FAILED', { latencyMs: 200, retryable: false });
		await attempt(p5, 1, 'sim_alpha', 'PENDING', { latencyMs: 600 });

		const refund = await Refund.create({
			paymentId: p1._id,
			merchantId: a,
			gatewayCode: 'sim_bravo',
			gatewayRef: p1.gatewayRef,
			amount: 100000,
			currency: 'INR',
			status: 'PROCESSED',
			createdBy: { type: 'system', id: 'test' },
		});
		await Refund.collection.updateOne({ _id: refund._id }, { $set: { createdAt: at(4, 0) } });
		const pendingRefund = await Refund.create({
			paymentId: p2._id,
			merchantId: a,
			gatewayCode: 'sim_charlie',
			gatewayRef: p2.gatewayRef,
			amount: 5000,
			currency: 'INR',
			status: 'PENDING',
			createdBy: { type: 'system', id: 'test' },
		});
		await Refund.collection.updateOne({ _id: pendingRefund._id }, { $set: { createdAt: at(4, 30) } });

		await ledgerService.postCapture({
			paymentId: p1._id,
			merchantId: a,
			gatewayCode: 'sim_bravo',
			currency: 'INR',
			amount: 500000,
			gatewayFee: 10000,
			platformFee: 1250,
		});
		await ledgerService.postRefund({
			refundId: refund._id,
			paymentId: p1._id,
			merchantId: a,
			gatewayCode: 'sim_bravo',
			currency: 'INR',
			amount: 100000,
		});
		await ledgerService.postCapture({
			paymentId: newId('payment'),
			merchantId: other.merchant._id,
			gatewayCode: 'sim_bravo',
			currency: 'INR',
			amount: 999900,
			gatewayFee: 0,
			platformFee: 0,
		});
	});

	describe('GET /core/dashboard/overview', () => {
		it('summarises the merchant window', async () => {
			const res = await asUser(team.analyst).get(`/core/dashboard/overview?${windowQuery}`);

			expect(res.status).toBe(200);
			expect(res.body.data).toEqual({
				period: { from: FROM.toISOString(), to: TO.toISOString() },
				currency: 'INR',
				payments: { total: 6, captured: 2, authorized: 1, pending: 1, failed: 2, cancelled: 0, successRate: 0.6 },
				volume: { capturedAmount: 800000, refundedAmount: 100000, netAmount: 700000, averageTicket: 400000 },
				fees: { gatewayFee: 11500, platformFee: 2000 },
				refunds: { total: 2, processed: 1, pending: 1, failed: 0 },
				routing: { fallbackPayments: 1, fallbackRecovered: 1, averageAttempts: 1.2 },
				balance: { merchantPayable: 388750 },
			});
		});

		it('gives an admin the whole platform, or one merchant when selected', async () => {
			const platform = await asUser(admin).get(`/core/dashboard/overview?${windowQuery}`);
			expect(platform.body.data.payments.total).toBe(7);
			expect(platform.body.data.volume.capturedAmount).toBe(1799900);
			expect(platform.body.data.balance.merchantPayable).toBe(388750 + 999900);

			const selected = await asUser(admin, { merchantId: other.merchant._id }).get(
				`/core/dashboard/overview?${windowQuery}`
			);
			expect(selected.body.data.payments).toMatchObject({ total: 1, captured: 1, successRate: 1 });
			expect(selected.body.data.balance.merchantPayable).toBe(999900);
		});

		it('never shows another merchant to a merchant user', async () => {
			const res = await asUser(team.owner).get(
				`/core/dashboard/overview?${windowQuery}&merchantId=${other.merchant._id}`
			);
			expect(res.status).toBe(403);
		});

		it('defaults to the last 24 hours and answers zeros for an empty window', async () => {
			const res = await asUser(team.owner).get('/core/dashboard/overview');
			expect(res.status).toBe(200);
			const { from, to } = res.body.data.period;
			expect(new Date(to) - new Date(from)).toBe(24 * 3600000);
			expect(res.body.data.payments).toMatchObject({ total: 0, successRate: 0 });
			expect(res.body.data.volume.averageTicket).toBe(0);
		});

		it('validates the window and the currency', async () => {
			expect(
				(await asUser(team.owner).get(`/core/dashboard/overview?from=${TO.toISOString()}&to=${FROM.toISOString()}`))
					.status
			).toBe(400);
			expect(
				(await asUser(team.owner).get('/core/dashboard/overview?from=2026-01-01T00:00:00Z&to=2026-06-01T00:00:00Z'))
					.status
			).toBe(400);
			expect((await asUser(team.owner).get('/core/dashboard/overview?currency=XYZ')).status).toBe(400);
			expect(
				(
					await asUser(team.owner).get(
						`/core/dashboard/overview?to=${new Date(Date.now() - 3 * 86400000).toISOString()}&from=${new Date().toISOString()}`
					)
				).status
			).toBe(400);
		});

		it('requires authentication', async () => {
			const { api } = require('../../../tests/helpers');
			expect((await api().get('/core/dashboard/overview')).status).toBe(401);
		});
	});

	describe('GET /core/dashboard/timeseries', () => {
		it('returns hourly buckets including empty ones', async () => {
			const res = await asUser(team.owner).get(`/core/dashboard/timeseries?${windowQuery}`);

			expect(res.status).toBe(200);
			expect(res.body.data.map((bucket) => bucket.bucketStart)).toEqual(
				[0, 1, 2, 3, 4, 5].map((hour) => at(hour).toISOString())
			);
			expect(res.body.data[0]).toEqual({
				bucketStart: at(0).toISOString(),
				payments: 1,
				captured: 1,
				failed: 0,
				capturedAmount: 500000,
				refundedAmount: 0,
				successRate: 1,
			});
			expect(res.body.data[1]).toMatchObject({
				payments: 2,
				captured: 1,
				failed: 1,
				capturedAmount: 300000,
				successRate: 0.5,
			});
			expect(res.body.data[2]).toMatchObject({ payments: 0, successRate: 0 });
			expect(res.body.data[3]).toMatchObject({ payments: 2, failed: 1, successRate: 0 });
			expect(res.body.data[4]).toMatchObject({ payments: 0, refundedAmount: 100000 });
			expect(res.body.data[5]).toMatchObject({ payments: 1, captured: 0, successRate: 1 });
		});

		it('returns daily buckets aligned to UTC midnight', async () => {
			const res = await asUser(team.owner).get(
				'/core/dashboard/timeseries?interval=day&from=2026-03-09T12:00:00.000Z&to=2026-03-12T00:00:00.000Z'
			);
			expect(res.status).toBe(200);
			expect(res.body.data.map((bucket) => [bucket.bucketStart, bucket.payments])).toEqual([
				['2026-03-09T00:00:00.000Z', 0],
				['2026-03-10T00:00:00.000Z', 6],
				['2026-03-11T00:00:00.000Z', 1],
			]);
			expect((await asUser(team.owner).get('/core/dashboard/timeseries?interval=week')).status).toBe(400);
		});
	});

	describe('GET /core/dashboard/gateways', () => {
		it('reports per-gateway performance, traffic share and fallbacks', async () => {
			const res = await asUser(team.owner).get(`/core/dashboard/gateways?${windowQuery}`);

			expect(res.status).toBe(200);
			const byCode = Object.fromEntries(res.body.data.map((row) => [row.gatewayCode, row]));
			expect(res.body.data.map((row) => row.gatewayCode)).toEqual(['sim_bravo', 'sim_charlie', 'sim_alpha']);
			expect(byCode.sim_bravo).toMatchObject({
				name: 'Sim Bravo',
				healthStatus: 'UP',
				circuitState: 'CLOSED',
				payments: 3,
				captured: 1,
				failed: 1,
				successRate: 0.6667,
				capturedAmount: 500000,
				avgLatencyMs: 1100,
				fallbackWins: 0,
				attempts: 3,
				trafficShare: 0.6,
				fallbackRate: 0.3333,
			});
			expect(byCode.sim_charlie).toMatchObject({
				payments: 1,
				captured: 1,
				successRate: 1,
				avgLatencyMs: 400,
				fallbackWins: 1,
				attempts: 1,
				trafficShare: 0.2,
				fallbackRate: 0,
			});
			expect(byCode.sim_alpha).toMatchObject({ payments: 1, captured: 0, successRate: 0, avgLatencyMs: 600 });
		});
	});

	describe('GET /core/dashboard/methods and /failures', () => {
		it('breaks payments down by method', async () => {
			const res = await asUser(team.developer).get(`/core/dashboard/methods?${windowQuery}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toEqual([
				{ method: 'card', payments: 5, captured: 1, successRate: 0.5, capturedAmount: 500000 },
				{ method: 'upi', payments: 1, captured: 1, successRate: 1, capturedAmount: 300000 },
			]);
		});

		it('ranks failure codes', async () => {
			await paymentAt(team.merchant._id, at(2, 30), {
				status: 'FAILED',
				failure: { code: 'CARD_DECLINED', message: 'declined', gatewayCode: 'sim_bravo', retryable: false },
			});
			const res = await asUser(team.owner).get(`/core/dashboard/failures?${windowQuery}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toEqual([
				{ code: 'CARD_DECLINED', count: 2, share: 0.6667 },
				{ code: 'ALL_GATEWAYS_FAILED', count: 1, share: 0.3333 },
			]);
		});
	});

	describe('GET /core/dashboard/system', () => {
		it('reports jobs, webhook backlog, open discrepancies and unavailable gateways to admins only', async () => {
			const delivery = (merchantId, status, createdAt) => ({
				merchantId,
				endpointId: newId('webhookEndpoint'),
				url: 'http://localhost/sink',
				eventId: newId('event'),
				eventType: 'payment.captured',
				payload: {},
				status,
				maxAttempts: 6,
				...(createdAt ? { createdAt } : {}),
			});
			await WebhookDelivery.create([
				delivery(team.merchant._id, 'PENDING'),
				delivery(team.merchant._id, 'RETRYING'),
				delivery(team.merchant._id, 'FAILED'),
				delivery(other.merchant._id, 'DELIVERING'),
			]);
			await ReconciliationDiscrepancy.create({
				reportId: newId('reconciliationReport'),
				gatewayCode: 'sim_bravo',
				type: 'FEE_MISMATCH',
				severity: 'LOW',
				entityType: 'PAYMENT',
				merchantId: team.merchant._id,
			});
			await Gateway.updateOne({ code: 'sim_alpha' }, { $set: { 'health.status': 'DOWN' } });
			await Gateway.updateOne({ code: 'sim_charlie' }, { $set: { 'circuit.state': 'OPEN' } });
			await queue.enqueue('test.noop', {}, { delayMs: 60000 });

			const res = await asUser(admin).get('/core/dashboard/system');
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				webhooks: { pending: 2, retrying: 1, failedLast24h: 1 },
				openDiscrepancies: 1,
				gatewaysDown: ['sim_alpha', 'sim_charlie'],
			});
			expect(res.body.data.jobs).toMatchObject({ byStatus: { QUEUED: 1 }, delayed: 1 });

			const scoped = await asUser(admin, { merchantId: other.merchant._id }).get('/core/dashboard/system');
			expect(scoped.body.data.webhooks).toEqual({ pending: 1, retrying: 0, failedLast24h: 0 });

			expect((await asUser(team.owner).get('/core/dashboard/system')).status).toBe(403);
		});
	});
});
