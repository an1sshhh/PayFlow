const {
	asUser,
	clearTestDb,
	createAdmin,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	createSuperAdmin,
	useTestDb,
} = require('./helpers');
const Refund = require('../src/database/models/refund.js');
const WebhookDelivery = require('../src/database/models/webhookDelivery.js');
const ledgerService = require('../src/modules/ledger/service.js');
const { newId } = require('../src/shared/utils/ids.js');

/** Merchant A's user must never reach merchant B: lists, by-id reads and X-Merchant-Id (docs/CONTRACT.md 13). */
describe('merchant isolation', () => {
	useTestDb('isolation');
	let a;
	let b;
	let admin;
	let superAdmin;
	const ids = { a: {}, b: {} };

	async function seed(team, target, paymentCount) {
		const merchantId = team.merchant._id;
		const payments = [];
		for (let i = 0; i < paymentCount; i++) payments.push(await createPayment(merchantId));
		target.payment = payments[0]._id;
		const refund = await Refund.create({
			paymentId: payments[0]._id,
			merchantId,
			gatewayCode: 'sim_bravo',
			gatewayRef: payments[0].gatewayRef,
			amount: 1000,
			currency: 'INR',
			status: 'PROCESSED',
			createdBy: { type: 'system', id: 'test' },
		});
		target.refund = refund._id;
		const endpoint = await asUser(team.user)
			.post('/core/webhooks/endpoints')
			.send({ url: 'https://merchant.example/webhooks/payflow', events: ['*'] });
		expect(endpoint.status).toBe(201);
		target.endpoint = endpoint.body.data.id;
		const delivery = await WebhookDelivery.create({
			merchantId,
			endpointId: target.endpoint,
			url: 'https://merchant.example/webhooks/payflow',
			eventId: newId('event'),
			eventType: 'payment.captured',
			payload: { id: 'evt' },
			maxAttempts: 3,
		});
		target.delivery = delivery._id;
		const posted = await ledgerService.postCapture({
			paymentId: payments[0]._id,
			merchantId,
			gatewayCode: 'sim_bravo',
			currency: 'INR',
			amount: 500000,
			gatewayFee: 10000,
			platformFee: 1250,
		});
		expect(posted.success).toBe(true);
		target.transaction = posted.data.capture._id;
	}

	beforeAll(async () => {
		await clearTestDb();
		await createGateways();
		[a, b, admin, superAdmin] = await Promise.all([
			createMerchantWithTeam(),
			createMerchantWithTeam(),
			createAdmin(),
			createSuperAdmin(),
		]);
		await seed(a, ids.a, 1);
		await seed(b, ids.b, 2);
	});

	const asA = () => asUser(a.user);
	const bId = () => b.merchant._id;
	const idsIn = (res) => (res.body.data ?? []).map((row) => row.id);

	describe('lists contain nothing of the other merchant', () => {
		it.each([
			['payments', '/core/payments', 'payment'],
			['refunds', '/core/refunds', 'refund'],
			['webhook endpoints', '/core/webhooks/endpoints', 'endpoint'],
			['webhook deliveries', '/core/webhooks/deliveries', 'delivery'],
			['ledger transactions', '/core/ledger/transactions', 'transaction'],
		])('%s', async (_name, url, key) => {
			const res = await asA().get(url);
			expect(res.status).toBe(200);
			expect(idsIn(res)).toContain(ids.a[key]);
			expect(idsIn(res)).not.toContain(ids.b[key]);
		});

		it('ledger accounts: none owned by the other merchant', async () => {
			const res = await asA().get('/core/ledger/accounts');
			expect(res.status).toBe(200);
			expect(JSON.stringify(res.body.data)).not.toContain(bId());
		});

		it('dashboard overview counts only own payments', async () => {
			const res = await asA().get('/core/dashboard/overview');
			expect(res.status).toBe(200);
			expect(JSON.stringify(res.body.data)).not.toContain(bId());
			const staff = await asUser(admin).get('/core/dashboard/overview');
			expect(JSON.stringify(res.body.data)).not.toBe(JSON.stringify(staff.body.data));
		});

		it('dashboard gateways counts only own payments', async () => {
			const res = await asA().get('/core/dashboard/gateways');
			expect(res.status).toBe(200);
			const bravo = res.body.data.find((row) => row.gatewayCode === 'sim_bravo');
			expect(bravo.payments).toBe(1);
			const staff = await asUser(admin).get('/core/dashboard/gateways');
			expect(staff.body.data.find((row) => row.gatewayCode === 'sim_bravo').payments).toBe(3);
		});
	});

	describe("fetching the other merchant's id answers 404", () => {
		it.each([
			['payment', (i) => `/core/payments/${i.payment}`],
			['payment events', (i) => `/core/payments/${i.payment}/events`],
			['refund', (i) => `/core/refunds/${i.refund}`],
			['webhook endpoint', (i) => `/core/webhooks/endpoints/${i.endpoint}`],
			['webhook delivery', (i) => `/core/webhooks/deliveries/${i.delivery}`],
			['ledger transaction', (i) => `/core/ledger/transactions/${i.transaction}`],
		])('%s', async (_name, path) => {
			expect((await asA().get(path(ids.a))).status).toBe(200);
			expect((await asA().get(path(ids.b))).status).toBe(404);
		});
	});

	describe('merchant GET /:id and settings', () => {
		it('own merchant is readable, the other is 403', async () => {
			expect((await asA().get(`/core/merchants/${a.merchant._id}`)).status).toBe(200);
			expect((await asA().get(`/core/merchants/${a.merchant._id}/settings`)).status).toBe(200);
			expect((await asA().get(`/core/merchants/${bId()}`)).status).toBe(403);
			expect((await asA().get(`/core/merchants/${bId()}/settings`)).status).toBe(403);
		});
	});

	describe('naming the other merchant with X-Merchant-Id answers 403', () => {
		it.each([
			'/core/payments',
			'/core/refunds',
			'/core/webhooks/endpoints',
			'/core/webhooks/deliveries',
			'/core/ledger/accounts',
			'/core/ledger/transactions',
			'/core/dashboard/overview',
			'/core/dashboard/gateways',
		])('%s', async (url) => {
			expect((await asUser(a.user, { merchantId: bId() }).get(url)).status).toBe(403);
			expect((await asUser(a.user, { merchantId: a.merchant._id }).get(url)).status).toBe(200);
		});

		it('?merchantId= is refused the same way', async () => {
			expect((await asA().get(`/core/payments?merchantId=${bId()}`)).status).toBe(403);
		});
	});

	describe('staff-only routes are 403 for a merchant user', () => {
		it.each([
			'/core/routing/rules',
			'/core/gateways',
			'/core/gateways/razorpay',
			'/core/settlements',
			'/core/reconciliation/reports',
			'/core/activity-logs',
			'/core/users',
			'/core/merchants',
			'/core/dashboard/system',
			'/core/webhooks/inbound-events',
			'/core/ledger/trial-balance',
		])('GET %s', async (url) => {
			expect((await asA().get(url)).status).toBe(403);
		});
	});

	describe('GET /core/gateways/options', () => {
		it('is open to a merchant user and exposes only code, name and enabled', async () => {
			const res = await asA().get('/core/gateways/options');
			expect(res.status).toBe(200);
			expect(res.body.data.length).toBeGreaterThan(0);
			for (const item of res.body.data) {
				expect(Object.keys(item).sort()).toEqual(['code', 'enabled', 'name']);
			}
		});

		it('is open to staff too', async () => {
			expect((await asUser(admin).get('/core/gateways/options')).status).toBe(200);
		});
	});

	describe('super-admin-only writes', () => {
		const calls = [
			['PATCH', '/core/gateways/sim_bravo', (r) => r.patch('/core/gateways/sim_bravo').send({ priority: 5 })],
			['POST', '/core/settlements/generate', (r) => r.post('/core/settlements/generate').send({})],
			['POST', '/core/reconciliation/run', (r) => r.post('/core/reconciliation/run').send({})],
		];

		it.each(calls)('admin is refused %s %s', async (_method, _url, call) => {
			expect((await call(asUser(admin))).status).toBe(403);
		});

		it.each(calls)('super admin is not refused %s %s', async (_method, _url, call) => {
			expect((await call(asUser(superAdmin))).status).not.toBe(403);
		});
	});
});
