const { getMerchantPaymentMethods } = require('./paymentMethods.js');
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	asMerchantStored,
	createGateways,
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchantWithTeam,
	createPaymentMethodMasters,
	asUser,
	api,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const PaymentMethod = require('../../database/models/paymentMethod.js');
const { ActivityActions } = require('../../types/activityActions.js');

const DEFAULTS = {
	card: { enabled: true },
	upi: { enabled: true },
	netbanking: { enabled: true, banks: 'all' },
	wallet: { enabled: true, wallets: 'all' },
	updatedAt: null,
};

const body = (overrides = {}) => ({
	card: { enabled: true },
	upi: { enabled: false },
	netbanking: { enabled: true, banks: ['HDFC', 'sbi'] },
	wallet: { enabled: true, wallets: 'all' },
	...overrides,
});

describe('merchant payment methods (/core/merchants/:merchantId/payment-methods)', () => {
	useTestDb();
	beforeAll(() => registerSimulatedGateways());
	let admin;
	let superAdmin;
	let team;
	let url;

	beforeEach(async () => {
		await clearTestDb();
		await createPaymentMethodMasters();
		[admin, superAdmin, team] = await Promise.all([createAdmin(), createSuperAdmin(), createMerchantWithTeam()]);
		url = `/core/merchants/${team.merchant._id}/payment-methods`;
	});

	it('is staff only: merchant users (even their own merchant) get 403, anonymous 401', async () => {
		expect((await asUser(team.user).get(url)).status).toBe(403);
		expect((await asUser(team.user).put(url).send(body())).status).toBe(403);
		expect((await api().get(url)).status).toBe(401);
		expect((await asUser(admin).get(url)).status).toBe(200);
		expect((await asUser(superAdmin).put(url).send(body())).status).toBe(200);
	});

	it('defaults to everything on and "all", also for a settings document saved before the field existed', async () => {
		const res = await asUser(admin).get(url);
		expect(res.body.data).toEqual(DEFAULTS);

		await MerchantSettings.collection.updateOne({ merchantId: team.merchant._id }, { $unset: { paymentMethods: '' } });
		expect((await asUser(admin).get(url)).body.data).toEqual(DEFAULTS);
		expect(await getMerchantPaymentMethods(team.merchant._id)).toEqual(DEFAULTS);
		expect(await getMerchantPaymentMethods('mer_none00000000000000000')).toEqual(DEFAULTS);
	});

	it('replaces the whole configuration, upper-cases codes, records an activity entry', async () => {
		const res = await asUser(admin).put(url).send(body());
		expect(res.status).toBe(200);
		expect(res.body.data).toEqual({
			card: { enabled: true },
			upi: { enabled: false },
			netbanking: { enabled: true, banks: ['HDFC', 'SBI'] },
			wallet: { enabled: true, wallets: 'all' },
			updatedAt: expect.any(String),
		});
		expect((await asUser(admin).get(url)).body.data).toEqual(res.body.data);
		const stored = await getMerchantPaymentMethods(team.merchant._id);
		expect(stored.netbanking.banks).toEqual(['HDFC', 'SBI']);

		const activity = await ActivityLog.findOne({ action: ActivityActions.MERCHANT_PAYMENT_METHODS_UPDATED }).lean();
		expect(activity).toMatchObject({ resourceType: 'MerchantSettings', merchantId: team.merchant._id });
		expect(activity.changes.before.upi).toEqual({ enabled: true });
		expect(activity.changes.after.netbanking).toEqual({ enabled: true, banks: ['HDFC', 'SBI'] });

		// Omitted lists mean 'all'; an empty list means none.
		const next = await asUser(admin)
			.put(url)
			.send(body({ netbanking: { enabled: false }, wallet: { enabled: true, wallets: [] } }));
		expect(next.body.data.netbanking).toEqual({ enabled: false, banks: 'all' });
		expect(next.body.data.wallet).toEqual({ enabled: true, wallets: [] });
	});

	it('validates the shape, unknown and duplicate codes (issue paths), and the list size', async () => {
		const missing = await asUser(admin)
			.put(url)
			.send({ card: { enabled: true } });
		expect(missing.status).toBe(400);
		expect(missing.body.error.details.issues.map((issue) => issue.path).sort()).toEqual([
			'netbanking',
			'upi',
			'wallet',
		]);

		const badList = await asUser(admin)
			.put(url)
			.send(body({ netbanking: { enabled: true, banks: 'some' }, wallet: { enabled: 'yes', wallets: ['bad code'] } }));
		expect(badList.body.error.details.issues.map((issue) => issue.path).sort()).toEqual([
			'netbanking.banks',
			'wallet.enabled',
			'wallet.wallets.0',
		]);

		const unknown = await asUser(admin)
			.put(url)
			.send(
				body({ netbanking: { enabled: true, banks: ['HDFC', 'NOPE'] }, wallet: { enabled: true, wallets: ['HDFC'] } })
			);
		expect(unknown.status).toBe(400);
		expect(unknown.body.error.details.issues.map((issue) => issue.path)).toEqual([
			'netbanking.banks.1',
			'wallet.wallets.0',
		]);

		const duplicate = await asUser(admin)
			.put(url)
			.send(body({ netbanking: { enabled: true, banks: ['HDFC', 'hdfc'] } }));
		expect(duplicate.body.error.details.issues.map((issue) => issue.path)).toEqual(['netbanking.banks.1']);

		const tooMany = await asUser(admin)
			.put(url)
			.send(body({ netbanking: { enabled: true, banks: Array.from({ length: 501 }, (_, i) => `B${i}`) } }));
		expect(tooMany.status).toBe(400);
		expect(tooMany.body.error.details.issues[0].path).toBe('netbanking.banks');

		expect((await asUser(admin).get(url)).body.data).toEqual(DEFAULTS);
	});

	it('accepts an inactive master code, and answers 404 for an unknown merchant', async () => {
		await PaymentMethod.updateOne({ kind: 'banks', code: 'UCO' }, { $set: { active: false } });
		const res = await asUser(admin)
			.put(url)
			.send(body({ netbanking: { enabled: true, banks: ['UCO'] } }));
		expect(res.status).toBe(200);

		const unknown = '/core/merchants/mer_unknown000000000000001/payment-methods';
		expect((await asUser(admin).get(unknown)).body.error.code).toBe('MERCHANT_NOT_FOUND');
		expect((await asUser(admin).put(unknown).send(body())).status).toBe(404);
	});

	it('is stored only: a payment with a method, bank or wallet the merchant turned off is still created and routed', async () => {
		await createGateways();
		await asUser(admin)
			.put(url)
			.send(body({ netbanking: { enabled: false, banks: [] }, wallet: { enabled: false, wallets: [] } }));
		const payments = asMerchantStored(team.merchant._id, team.apiKeySecret);
		const netbanking = await payments
			.post('/api/v1/payments')
			.send({ amount: 10000, currency: 'INR', method: 'netbanking', methodDetails: { bankCode: 'NOT-A-MASTER' } });
		expect(netbanking.status).toBe(200);
		expect(netbanking.body.data.gatewayCode).toEqual(expect.any(String));
		const wallet = await payments
			.post('/api/v1/payments')
			.send({ amount: 10000, currency: 'INR', method: 'wallet', methodDetails: { walletProvider: 'free text' } });
		expect(wallet.status).toBe(200);
	});

	it('does not change the other settings', async () => {
		await asUser(admin)
			.put(url)
			.send(body({ card: { enabled: false } }));
		const settings = await asUser(admin).get(`/core/merchants/${team.merchant._id}/settings`);
		expect(settings.status).toBe(200);
		expect(settings.body.data.paymentMethods.card).toEqual({ enabled: false });
		// The settings PATCH does not accept paymentMethods: it is written by the PUT above only.
		const patch = await asUser(admin)
			.patch(`/core/merchants/${team.merchant._id}/settings`)
			.send({ paymentMethods: { card: { enabled: true } } });
		expect(patch.status).toBe(400);
	});
});
