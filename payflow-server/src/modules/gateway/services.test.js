const { effectiveAcquirerCode, resolveGatewayServices } = require('./services.js');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchantWithTeam,
	createRazorpayGateway,
	createPaymentMethodMasters,
	createPaymentMethodMaster,
	asUser,
	api,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const Gateway = require('../../database/models/gateway.js');
const GatewayServices = require('../../database/models/gatewayServices.js');
const PaymentMethod = require('../../database/models/paymentMethod.js');
const { ActivityActions } = require('../../types/activityActions.js');

const BASE = '/core/gateways/razorpay/services';

const bankOf = (res, code) => res.body.data.services.netbanking.banks.find((row) => row.code === code);
const walletOf = (res, code) => res.body.data.services.wallet.wallets.find((row) => row.code === code);

describe('gateway services (/core/gateways/:gatewayCode/services)', () => {
	useTestDb();
	let admin;
	let superAdmin;
	let team;

	beforeEach(async () => {
		await clearTestDb();
		await createRazorpayGateway({}, { statusMapping: false });
		await createPaymentMethodMasters();
		[admin, superAdmin, team] = await Promise.all([createAdmin(), createSuperAdmin(), createMerchantWithTeam()]);
	});

	it('lets staff read, only super admins write; merchants are refused', async () => {
		expect((await asUser(admin).get(BASE)).status).toBe(200);
		expect((await asUser(team.user).get(BASE)).status).toBe(403);
		expect((await api().get(BASE)).status).toBe(401);
		const byAdmin = await asUser(admin)
			.put(BASE)
			.send({ services: { card: { enabled: false } } });
		expect(byAdmin.status).toBe(403);
		const bySuper = await asUser(superAdmin)
			.put(BASE)
			.send({ services: { card: { enabled: false } } });
		expect(bySuper.status).toBe(200);
		expect((await asUser(admin).get('/core/gateways/unknown_gw/services')).status).toBe(404);
		expect(
			(
				await asUser(superAdmin)
					.put('/core/gateways/unknown_gw/services')
					.send({ services: { upi: { enabled: true } } })
			).status
		).toBe(404);
	});

	it('answers the merged shape on a fresh gateway: every active master selected, no acquirer code, sorted by name', async () => {
		const res = await asUser(admin).get(BASE);
		expect(res.status).toBe(200);
		const { data } = res.body;
		expect(data.gatewayCode).toBe('razorpay');
		expect(data.updatedAt).toBeNull();
		expect(data.services.card).toEqual({ enabled: true });
		expect(data.services.upi).toEqual({ enabled: true });
		expect(data.services.netbanking.enabled).toBe(true);
		const banks = data.services.netbanking.banks;
		expect(banks.length).toBe(await PaymentMethod.countDocuments({ kind: 'banks', active: true }));
		expect(banks.map((row) => row.name)).toEqual([...banks.map((row) => row.name)].sort((a, b) => a.localeCompare(b)));
		expect(bankOf(res, 'HDFC')).toEqual({
			code: 'HDFC',
			name: 'HDFC Bank',
			selected: true,
			acquirerCode: '',
			description: '',
			active: true,
		});
		expect(walletOf(res, 'MOBIKWIK')).toMatchObject({ selected: true, active: true });
	});

	it('saves overrides; a new master appears selected; an inactive master with an override is kept as active:false', async () => {
		const saved = await asUser(superAdmin)
			.put(BASE)
			.send({
				services: {
					netbanking: {
						banks: [
							{ code: 'hdfc', selected: true, acquirerCode: 'HDFC_RZP', description: 'Primary' },
							{ code: 'SBI', selected: false },
							{ code: 'UCO', selected: true, acquirerCode: 'UCBA' },
						],
					},
					wallet: { wallets: [{ code: 'PAYTM', selected: false, acquirerCode: 'paytm' }] },
				},
			});
		expect(saved.status).toBe(200);
		expect(bankOf(saved, 'HDFC')).toMatchObject({ selected: true, acquirerCode: 'HDFC_RZP', description: 'Primary' });
		expect(bankOf(saved, 'SBI')).toMatchObject({ selected: false, acquirerCode: '' });
		expect(bankOf(saved, 'ICICI')).toMatchObject({ selected: true, acquirerCode: '' });
		expect(walletOf(saved, 'PAYTM')).toMatchObject({ selected: false, acquirerCode: 'paytm' });
		expect(saved.body.data.updatedAt).toEqual(expect.any(String));

		await createPaymentMethodMaster('banks', { code: 'NEWBANK', name: 'Aaa New Bank' });
		await PaymentMethod.updateOne({ kind: 'banks', code: 'UCO' }, { $set: { active: false } });
		await PaymentMethod.updateOne({ kind: 'banks', code: 'KVB' }, { $set: { active: false } });

		const res = await asUser(admin).get(BASE);
		const banks = res.body.data.services.netbanking.banks;
		expect(banks[0]).toEqual({
			code: 'NEWBANK',
			name: 'Aaa New Bank',
			selected: true,
			acquirerCode: '',
			description: '',
			active: true,
		});
		expect(bankOf(res, 'UCO')).toMatchObject({ selected: true, acquirerCode: 'UCBA', active: false });
		// An inactive master WITHOUT an override is not listed.
		expect(bankOf(res, 'KVB')).toBeUndefined();

		const resolved = await resolveGatewayServices('razorpay');
		expect(resolved.services.netbanking.banks.find((row) => row.code === 'HDFC')).toMatchObject({
			acquirerCode: 'HDFC_RZP',
		});
		expect(effectiveAcquirerCode(bankOf(res, 'HDFC'))).toBe('HDFC_RZP');
		expect(effectiveAcquirerCode(bankOf(res, 'ICICI'))).toBe('ICICI');
		expect(await resolveGatewayServices('nope')).toBeNull();
	});

	it('is partial per service: an omitted service or list keeps its stored state; a provided list replaces it', async () => {
		await asUser(superAdmin)
			.put(BASE)
			.send({
				services: {
					netbanking: { banks: [{ code: 'SBI', selected: false }] },
					wallet: { wallets: [{ code: 'PAYTM', selected: false }] },
				},
			});
		const flagOnly = await asUser(superAdmin)
			.put(BASE)
			.send({ services: { netbanking: { enabled: false } } });
		expect(flagOnly.status).toBe(200);
		expect(flagOnly.body.data.services.netbanking.enabled).toBe(false);
		expect(bankOf(flagOnly, 'SBI').selected).toBe(false);
		expect(walletOf(flagOnly, 'PAYTM').selected).toBe(false);

		const replaced = await asUser(superAdmin)
			.put(BASE)
			.send({ services: { netbanking: { banks: [{ code: 'HDFC', selected: false }] } } });
		expect(bankOf(replaced, 'SBI').selected).toBe(true);
		expect(bankOf(replaced, 'HDFC').selected).toBe(false);
		expect(replaced.body.data.services.netbanking.enabled).toBe(false);
		expect(walletOf(replaced, 'PAYTM').selected).toBe(false);

		const stored = await GatewayServices.findOne({ gatewayCode: 'razorpay' }).lean();
		expect(stored.banks.map((row) => row.code)).toEqual(['HDFC']);
		expect(stored.wallets.map((row) => row.code)).toEqual(['PAYTM']);
	});

	it('writes the enabled flags to supportedMethods in the same save, with an activity entry of counts', async () => {
		const res = await asUser(superAdmin)
			.put(BASE)
			.send({
				services: {
					card: { enabled: false },
					wallet: { enabled: false, wallets: [{ code: 'PAYTM', selected: false }] },
				},
			});
		expect(res.body.data.services.card.enabled).toBe(false);
		expect(res.body.data.services.wallet.enabled).toBe(false);
		const gateway = await Gateway.findOne({ code: 'razorpay' }).lean();
		expect(gateway.supportedMethods).toEqual(['upi', 'netbanking']);

		const activity = await ActivityLog.findOne({ action: ActivityActions.GATEWAY_SERVICES_UPDATED }).lean();
		expect(activity).toMatchObject({ resourceType: 'Gateway', resourceId: gateway._id, merchantId: null });
		expect(activity.changes).toEqual({
			before: {
				supportedMethods: ['card', 'upi', 'netbanking', 'wallet'],
				banks: { stored: 0, selected: 0 },
				wallets: { stored: 0, selected: 0 },
			},
			after: {
				supportedMethods: ['upi', 'netbanking'],
				banks: { stored: 0, selected: 0 },
				wallets: { stored: 1, selected: 0 },
			},
		});

		const back = await asUser(superAdmin)
			.put(BASE)
			.send({ services: { card: { enabled: true } } });
		expect(back.body.data.services.card.enabled).toBe(true);
		expect((await Gateway.findOne({ code: 'razorpay' }).lean()).supportedMethods).toEqual([
			'card',
			'upi',
			'netbanking',
		]);
	});

	it('a method without a fee is not enabled (as routing sees it); a PUT cannot enable it (422)', async () => {
		await Gateway.updateOne({ code: 'razorpay' }, { $set: { 'fees.wallet': null } });
		const res = await asUser(admin).get(BASE);
		expect(res.body.data.services.wallet.enabled).toBe(false);
		expect(res.body.data.services.card.enabled).toBe(true);

		const refused = await asUser(superAdmin)
			.put(BASE)
			.send({ services: { card: { enabled: false }, wallet: { enabled: true } } });
		expect(refused.status).toBe(422);
		expect(refused.body.error.code).toBe('UNPROCESSABLE');
		expect(refused.body.error.details.issues.map((issue) => issue.path)).toEqual(['services.wallet.enabled']);
		// Nothing saved.
		expect((await Gateway.findOne({ code: 'razorpay' }).lean()).supportedMethods).toContain('card');

		// Switching it off, or saving its lists, is fine without a fee.
		const off = await asUser(superAdmin)
			.put(BASE)
			.send({ services: { wallet: { enabled: false, wallets: [{ code: 'PAYTM', selected: false }] } } });
		expect(off.status).toBe(200);
		expect(off.body.data.services.wallet.enabled).toBe(false);

		// Once a fee is set and the method listed, it reads as enabled.
		const patched = await asUser(superAdmin)
			.patch('/core/gateways/razorpay')
			.send({
				supportedMethods: ['card', 'upi', 'netbanking', 'wallet'],
				fees: { wallet: { percentBps: 150, fixed: 0 } },
			});
		expect(patched.status).toBe(200);
		expect((await asUser(admin).get(BASE)).body.data.services.wallet.enabled).toBe(true);
	});

	it('shows a PATCH of the gateway supportedMethods as the services enabled flags', async () => {
		const patched = await asUser(superAdmin)
			.patch('/core/gateways/razorpay')
			.send({ supportedMethods: ['wallet', 'card'] });
		expect(patched.status).toBe(200);
		const res = await asUser(admin).get(BASE);
		expect(res.body.data.services.card.enabled).toBe(true);
		expect(res.body.data.services.upi.enabled).toBe(false);
		expect(res.body.data.services.netbanking.enabled).toBe(false);
		expect(res.body.data.services.wallet.enabled).toBe(true);
	});

	it('validates: unknown and duplicate codes, acquirer code and description format, unknown fields', async () => {
		const unknown = await asUser(superAdmin)
			.put(BASE)
			.send({
				services: {
					netbanking: {
						banks: [
							{ code: 'HDFC', selected: true },
							{ code: 'NOPE', selected: true },
						],
					},
					wallet: { wallets: [{ code: 'HDFC', selected: true }] },
				},
			});
		expect(unknown.status).toBe(400);
		expect(unknown.body.error.details.issues.map((issue) => issue.path)).toEqual([
			'services.netbanking.banks.1.code',
			'services.wallet.wallets.0.code',
		]);

		const duplicate = await asUser(superAdmin)
			.put(BASE)
			.send({
				services: {
					netbanking: {
						banks: [
							{ code: 'HDFC', selected: true },
							{ code: 'hdfc', selected: false },
						],
					},
				},
			});
		expect(duplicate.body.error.details.issues.map((issue) => issue.path)).toEqual([
			'services.netbanking.banks.1.code',
		]);

		const format = await asUser(superAdmin)
			.put(BASE)
			.send({
				services: {
					netbanking: {
						banks: [{ code: 'HDFC', selected: true, acquirerCode: 'has space', description: 'x{y}' }, { code: 'SBI' }],
					},
					card: { enabled: true, extra: 1 },
				},
			});
		expect(format.body.error.details.issues.map((issue) => issue.path).sort()).toEqual([
			'services.card.extra',
			'services.netbanking.banks.0.acquirerCode',
			'services.netbanking.banks.0.description',
			'services.netbanking.banks.1.selected',
		]);

		expect((await asUser(superAdmin).put(BASE).send({ services: {} })).status).toBe(400);
		expect((await asUser(superAdmin).put(BASE).send({})).status).toBe(400);
		expect(await GatewayServices.countDocuments({})).toBe(0);
		expect((await Gateway.findOne({ code: 'razorpay' }).lean()).supportedMethods).toHaveLength(4);
	});

	it('accepts an inactive master code and keeps it', async () => {
		await PaymentMethod.updateOne({ kind: 'wallets', code: 'JIOMONEY' }, { $set: { active: false } });
		const res = await asUser(superAdmin)
			.put(BASE)
			.send({ services: { wallet: { wallets: [{ code: 'JIOMONEY', selected: true, acquirerCode: 'jiomoney' }] } } });
		expect(res.status).toBe(200);
		expect(walletOf(res, 'JIOMONEY')).toMatchObject({ active: false, acquirerCode: 'jiomoney' });
	});
});
