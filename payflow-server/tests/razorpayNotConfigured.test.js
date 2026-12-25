/**
 * PayFlow with Razorpay registered but NO credentials anywhere (a fresh install: no platform keys
 * in .env, and the merchant has no Razorpay acquirer entry yet). Payments never use platform keys:
 * the gateway counts as configured (each merchant brings its own account), the merchant without
 * an entry gets a FAILED payment (routing: NO_MERCHANT_ACQUIRER), /health says what is missing,
 * the health probe and the transaction sync have nothing to run with (no outage is recorded),
 * the legacy platform webhook URL is gone, and nothing reaches the network.
 */
const {
	useTestDb,
	clearTestDb,
	api,
	asMerchantStored,
	asUser,
	createSuperAdmin,
	createMerchantWithTeam,
	createRazorpayGateway,
} = require('./helpers');
const Gateway = require('../src/database/models/gateway.js');
const PaymentAttempt = require('../src/database/models/paymentAttempt.js');
const { GatewayFactory } = require('../src/modules/payment/gateways/GatewayFactory.js');
const routingService = require('../src/modules/routing/service.js');
const { syncGatewayTransactions } = require('../src/modules/settlement/transactionSync.js');
const { systemContext } = require('../src/shared/utils/context.js');

describe('Razorpay without platform keys and without merchant credentials', () => {
	useTestDb('razorpay_not_configured');
	let team;
	let admin;
	let fetchSpy;

	beforeAll(() => require('../src/app.js'));

	beforeEach(async () => {
		await clearTestDb();
		[team, admin] = await Promise.all([createMerchantWithTeam({ acquirers: [] }), createSuperAdmin()]);
		await createRazorpayGateway();
		fetchSpy = jest.spyOn(global, 'fetch');
	});

	it('the only registered acquirer is Razorpay; usable with merchant credentials, no platform keys under test', () => {
		expect(GatewayFactory.listCodes()).toEqual(['razorpay']);
		expect(GatewayFactory.isConfigured('razorpay')).toBe(true);
		expect(GatewayFactory.listConfiguredCodes()).toEqual(['razorpay']);
		const client = GatewayFactory.getClient('razorpay');
		expect(client.usesMerchantCredentials).toBe(true);
		expect(client.isConfigured()).toBe(false); // the platform keys
		expect(client.supportsCallbacks).toBe(false);
	});

	it('GET /health stays healthy and reports razorpay on merchant credentials (no secret, no key id)', async () => {
		const res = await api().get('/health');
		expect(res.status).toBe(200);
		expect(res.body.data.checks.gateways).toEqual({
			registered: ['razorpay'],
			configured: ['razorpay'],
			razorpay: {
				configured: true,
				status: 'merchant credentials',
				mode: 'test',
				reason: null,
				platformKeys: 'not configured',
			},
		});
	});

	it('a merchant without a Razorpay entry gets a FAILED payment (NO_MERCHANT_ACQUIRER); nothing on the network', async () => {
		const res = await asMerchantStored(team.merchant._id, team.apiKeySecret)
			.post('/api/v1/payments')
			.set('Idempotency-Key', 'no-credentials-1')
			.send({ amount: 50000, method: 'upi' });
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ status: 'FAILED', failure: { code: 'NO_GATEWAY_AVAILABLE' } });
		expect(res.body.data.routing.rejected).toEqual([
			expect.objectContaining({ gatewayCode: 'razorpay', reason: 'NO_MERCHANT_ACQUIRER' }),
		]);
		expect(await PaymentAttempt.countDocuments()).toBe(0);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('routing rejects the gateway for that merchant (NO_MERCHANT_ACQUIRER), not as unconfigured', async () => {
		const decision = await routingService.rankGateways(
			{ merchantId: team.merchant._id, amount: 50000, currency: 'INR', method: 'card', dryRun: true },
			systemContext('test')
		);
		expect(decision.data.candidates).toEqual([]);
		expect(decision.data.rejected).toEqual([
			expect.objectContaining({ gatewayCode: 'razorpay', reason: 'NO_MERCHANT_ACQUIRER' }),
		]);
	});

	it('the health check has nothing to probe with: health untouched; webhooks refused; no network', async () => {
		const gateways = await asUser(admin).get('/core/gateways');
		expect(gateways.body.data).toEqual([
			expect.objectContaining({ code: 'razorpay', configuration: expect.objectContaining({ configured: true }) }),
		]);
		for (let round = 0; round < 3; round++) {
			const probe = await asUser(admin).post('/core/gateways/razorpay/health-check');
			expect(probe.status).toBe(200);
			expect(probe.body.data.probe).toMatchObject({ healthy: false, error: 'no merchant credentials' });
		}
		const row = await Gateway.findOne({ code: 'razorpay' }).lean();
		expect(row.health).toMatchObject({ status: 'UP', consecutiveFailures: 0, lastCheckedAt: null });

		const legacy = await api()
			.post('/webhooks/razorpay')
			.set({ 'Content-Type': 'application/json' })
			.send('{"event":"payment.captured","payload":{}}');
		expect(legacy.status).toBe(404);
		expect(legacy.body.error.code).toBe('ROUTE_NOT_FOUND');
		const own = await api()
			.post(`/webhooks/razorpay/${team.merchant._id}`)
			.set({ 'Content-Type': 'application/json' })
			.send('{"event":"payment.captured","payload":{}}');
		expect(own.status).toBe(404);
		for (const path of ['/webhooks/gateways/razorpay', '/webhooks/gateways/razorpay/' + team.merchant._id]) {
			expect((await api().post(path).send({ event: 'payment.captured' })).status).toBe(404);
		}
		expect(own.body.error.code).toBe('ROUTE_NOT_FOUND');
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('the transaction sync skips it instead of failing', async () => {
		const res = await syncGatewayTransactions({}, systemContext('test'));
		expect(res.success).toBe(true);
		expect(res.data.results).toEqual([
			{ gatewayCode: 'razorpay', status: 'SKIPPED', reason: 'no merchant credentials' },
		]);
	});
});
