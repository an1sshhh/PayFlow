/**
 * PayFlow without Razorpay keys (the state of a fresh install until the owner adds them to .env):
 * the API boots, /health says so, payments are refused with 503 GATEWAY_NOT_CONFIGURED instead
 * of crashing, routing skips the gateway and nothing reaches the network.
 */
const {
	useTestDb,
	clearTestDb,
	api,
	asMerchant,
	asUser,
	createSuperAdmin,
	createMerchantWithTeam,
	createRazorpayGateway,
} = require('./helpers');
const Payment = require('../src/database/models/payment.js');
const PaymentAttempt = require('../src/database/models/paymentAttempt.js');
const { GatewayFactory } = require('../src/modules/payment/gateways/GatewayFactory.js');
const routingService = require('../src/modules/routing/service.js');
const { systemContext } = require('../src/shared/utils/context.js');

describe('Razorpay not configured', () => {
	useTestDb('razorpay_not_configured');
	let team;
	let admin;
	let fetchSpy;

	beforeAll(() => require('../src/app.js'));

	beforeEach(async () => {
		await clearTestDb();
		[team, admin] = await Promise.all([createMerchantWithTeam(), createSuperAdmin()]);
		await createRazorpayGateway();
		fetchSpy = jest.spyOn(global, 'fetch');
	});

	it('the only registered acquirer is Razorpay, and it has no keys under test', () => {
		expect(GatewayFactory.listCodes()).toEqual(['razorpay']);
		expect(GatewayFactory.isConfigured('razorpay')).toBe(false);
		expect(GatewayFactory.listConfiguredCodes()).toEqual([]);
	});

	it('GET /health stays healthy and reports razorpay "not configured" (no secret, no key id)', async () => {
		const res = await api().get('/health');
		expect(res.status).toBe(200);
		expect(res.body.data.checks.gateways).toEqual({
			registered: ['razorpay'],
			configured: [],
			razorpay: {
				configured: false,
				status: 'not configured',
				mode: 'test',
				reason: 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not set',
				webhookSecretSet: false,
			},
		});
	});

	it('POST /api/v1/payments answers 503 GATEWAY_NOT_CONFIGURED in the envelope and stores nothing', async () => {
		const res = await asMerchant(team.merchant._id, team.apiKeySecret)
			.post('/api/v1/payments')
			.set('Idempotency-Key', 'not-configured-1')
			.send({ amount: 50000, method: 'upi' });
		expect(res.status).toBe(503);
		expect(res.body).toMatchObject({
			status: false,
			data: null,
			error: {
				code: 'GATEWAY_NOT_CONFIGURED',
				type: 'SERVICE_UNAVAILABLE',
				details: { gateways: { razorpay: 'not configured' } },
			},
		});
		expect(res.body.message).toMatch(/RAZORPAY_KEY_ID/);
		expect(await Payment.countDocuments()).toBe(0);
		expect(await PaymentAttempt.countDocuments()).toBe(0);
		expect(fetchSpy).not.toHaveBeenCalled();

		const panel = await asUser(team.user2).post('/core/payments').send({ amount: 50000, method: 'card' });
		expect(panel.status).toBe(503);
	});

	it('routing reports the gateway as not configured (never a candidate)', async () => {
		const decision = await routingService.rankGateways(
			{ merchantId: team.merchant._id, amount: 50000, currency: 'INR', method: 'card', dryRun: true },
			systemContext('test')
		);
		expect(decision.data.candidates).toEqual([]);
		expect(decision.data.rejected).toEqual([
			{ gatewayCode: 'razorpay', reason: 'GATEWAY_NOT_CONFIGURED', detail: 'Not usable: not configured' },
		]);
		const simulate = await asUser(admin, { merchantId: team.merchant._id })
			.post('/core/routing/simulate')
			.send({ amount: 50000, method: 'card' });
		expect(simulate.body.data.rejected[0]).toMatchObject({ gatewayCode: 'razorpay', reason: 'GATEWAY_NOT_CONFIGURED' });
	});

	it('the gateway list shows it; a health check does not mark it down; webhooks are refused', async () => {
		const gateways = await asUser(admin).get('/core/gateways');
		expect(gateways.body.data).toEqual([
			expect.objectContaining({ code: 'razorpay', configuration: expect.objectContaining({ configured: false }) }),
		]);
		const probe = await asUser(admin).post('/core/gateways/razorpay/health-check');
		expect(probe.status).toBe(200);
		expect(probe.body.data.probe).toMatchObject({ healthy: false, error: 'Razorpay is not configured' });

		const hook = await api()
			.post('/webhooks/razorpay')
			.set({ 'Content-Type': 'application/json', 'X-Razorpay-Signature': 'a'.repeat(64) })
			.send('{"event":"payment.captured","payload":{}}');
		expect(hook.status).toBe(401);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('a reconciliation sync skips it instead of failing', async () => {
		const res = await asUser(admin).post('/core/reconciliation/sync').send({});
		expect(res.status).toBe(200);
		expect(res.body.data.results).toEqual([{ gatewayCode: 'razorpay', status: 'SKIPPED', reason: 'not configured' }]);
	});
});
