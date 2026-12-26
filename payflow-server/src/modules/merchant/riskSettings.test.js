const { periodUsage } = require('./riskSettings.js');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchantWithTeam,
	createPayment,
	asUser,
	api,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const MerchantRiskSettings = require('../../database/models/merchantRiskSettings.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const Payment = require('../../database/models/payment.js');
const { periodWindows } = require('../../shared/utils/periodWindows.js');
const { ActivityActions } = require('../../types/activityActions.js');

const EMPTY_RULES = {
	whitelistIps: [],
	blockedEmails: [],
	blockedPhones: [],
	blockedVpas: [],
	blockedDomains: [],
	allowedCurrencies: [],
};
const ZERO = { threshold: 0, limit: 0 };
const ZERO_PERIODS = { daily: ZERO, weekly: ZERO, monthly: ZERO, quarterly: ZERO, halfYearly: ZERO, yearly: ZERO };
const ZERO_METHODS = { card: ZERO, upi: ZERO, wallet: ZERO, netbanking: ZERO };

/** Inserts a payment and moves its createdAt (timestamps would overwrite it on create). */
async function paymentAt(merchantId, createdAt, overrides = {}) {
	const payment = await createPayment(merchantId, overrides);
	await Payment.collection.updateOne({ _id: payment._id }, { $set: { createdAt: new Date(createdAt) } });
	return payment;
}

describe('period windows (Asia/Kolkata)', () => {
	const iso = (window) => ({ start: window.start.toISOString(), end: window.end.toISOString() });

	it('starts the day at 00:00 IST (18:30 UTC the day before)', () => {
		expect(iso(periodWindows(new Date('2026-12-20T18:29:59.999Z')).daily)).toEqual({
			start: '2026-12-19T18:30:00.000Z',
			end: '2026-12-20T18:30:00.000Z',
		});
		expect(iso(periodWindows(new Date('2026-12-20T18:30:00.000Z')).daily)).toEqual({
			start: '2026-12-20T18:30:00.000Z',
			end: '2026-12-21T18:30:00.000Z',
		});
	});

	it('uses ISO weeks (Monday 00:00 IST), across month and year ends', () => {
		// Sunday 20 Dec 2026, 23:59 IST -> the week of Monday 14 Dec.
		expect(iso(periodWindows(new Date('2026-12-20T18:29:00.000Z')).weekly)).toEqual({
			start: '2026-12-13T18:30:00.000Z',
			end: '2026-12-20T18:30:00.000Z',
		});
		// Monday 21 Dec 2026, 00:00 IST -> a new week.
		expect(periodWindows(new Date('2026-12-20T18:30:00.000Z')).weekly.start.toISOString()).toBe(
			'2026-12-20T18:30:00.000Z'
		);
		// Wednesday 2 Dec 2026 -> Monday 30 Nov.
		expect(periodWindows(new Date('2026-12-02T06:00:00.000Z')).weekly.start.toISOString()).toBe(
			'2026-11-29T18:30:00.000Z'
		);
		// Friday 1 Jan 2027 -> Monday 28 Dec 2026.
		expect(iso(periodWindows(new Date('2027-01-01T06:00:00.000Z')).weekly)).toEqual({
			start: '2026-12-27T18:30:00.000Z',
			end: '2027-01-03T18:30:00.000Z',
		});
	});

	it('uses calendar months, quarters, half-years and years', () => {
		const windows = periodWindows(new Date('2026-08-15T06:00:00.000Z'));
		expect(iso(windows.monthly)).toEqual({ start: '2026-07-31T18:30:00.000Z', end: '2026-08-31T18:30:00.000Z' });
		expect(iso(windows.quarterly)).toEqual({ start: '2026-06-30T18:30:00.000Z', end: '2026-09-30T18:30:00.000Z' });
		expect(iso(windows.halfYearly)).toEqual({ start: '2026-06-30T18:30:00.000Z', end: '2026-12-31T18:30:00.000Z' });
		expect(iso(windows.yearly)).toEqual({ start: '2025-12-31T18:30:00.000Z', end: '2026-12-31T18:30:00.000Z' });
		const may = periodWindows(new Date('2026-05-01T06:00:00.000Z'));
		expect(may.quarterly.start.toISOString()).toBe('2026-03-31T18:30:00.000Z');
		expect(may.halfYearly.start.toISOString()).toBe('2025-12-31T18:30:00.000Z');
	});
});

describe('merchant risk settings (/core/merchants/:merchantId/monitoring-rules, /velocity-limits)', () => {
	useTestDb();
	let admin;
	let superAdmin;
	let team;
	let other;
	let rulesUrl;
	let limitsUrl;

	beforeEach(async () => {
		await clearTestDb();
		[admin, superAdmin, team, other] = await Promise.all([
			createAdmin(),
			createSuperAdmin(),
			createMerchantWithTeam(),
			createMerchantWithTeam(),
		]);
		rulesUrl = `/core/merchants/${team.merchant._id}/monitoring-rules`;
		limitsUrl = `/core/merchants/${team.merchant._id}/velocity-limits`;
	});

	it('is staff only: merchant users (even of their own merchant) get 403, anonymous 401', async () => {
		for (const url of [rulesUrl, limitsUrl]) {
			expect((await asUser(team.user).get(url)).status).toBe(403);
			expect((await api().get(url)).status).toBe(401);
			expect((await asUser(admin).get(url)).status).toBe(200);
		}
		expect((await asUser(team.user).put(rulesUrl).send({ monitoringRules: {} })).status).toBe(403);
		expect((await asUser(other.user).put(rulesUrl).send({ monitoringRules: {} })).status).toBe(403);
		expect(
			(
				await asUser(team.user)
					.put(limitsUrl)
					.send({ velocityLimits: { active: true } })
			).status
		).toBe(403);
		expect(await MerchantRiskSettings.countDocuments({})).toBe(0);
		expect((await asUser(superAdmin).put(rulesUrl).send({ monitoringRules: {} })).status).toBe(200);
		expect(
			(
				await asUser(admin)
					.put(limitsUrl)
					.send({ velocityLimits: { active: false } })
			).status
		).toBe(200);
	});

	it('answers 404 MERCHANT_NOT_FOUND for an unknown merchant', async () => {
		const base = '/core/merchants/mer_unknown000000000000001';
		expect((await asUser(admin).get(`${base}/monitoring-rules`)).body.error.code).toBe('MERCHANT_NOT_FOUND');
		expect((await asUser(admin).get(`${base}/velocity-limits`)).status).toBe(404);
		expect((await asUser(admin).put(`${base}/monitoring-rules`).send({ monitoringRules: {} })).status).toBe(404);
		expect(
			(
				await asUser(admin)
					.put(`${base}/velocity-limits`)
					.send({ velocityLimits: { active: true } })
			).status
		).toBe(404);
	});

	it('defaults to no rules and limits off', async () => {
		expect((await asUser(admin).get(rulesUrl)).body.data).toEqual({ monitoringRules: EMPTY_RULES, updatedAt: null });
		const limits = (await asUser(admin).get(limitsUrl)).body.data;
		expect(limits.velocityLimits).toEqual({
			active: false,
			currency: 'INR',
			periods: ZERO_PERIODS,
			perTransaction: ZERO_METHODS,
		});
		expect(limits.timezone).toBe('Asia/Kolkata');
		expect(limits.updatedAt).toBeNull();
		expect(limits.usage.daily).toEqual({
			used: 0,
			limit: 0,
			threshold: 0,
			windowStart: expect.any(String),
			windowEnd: expect.any(String),
		});
	});

	it('replaces the monitoring rules, normalises every value and records an activity entry', async () => {
		const res = await asUser(admin)
			.put(rulesUrl)
			.send({
				monitoringRules: {
					whitelistIps: [
						{ value: '203.0.113.10' },
						{ value: '198.51.100.1', rangeEnd: '198.51.100.254', active: false },
						{ value: '192.0.2.7', rangeEnd: '192.0.2.7' },
					],
					blockedEmails: [' Fraud@Example.COM '],
					blockedPhones: ['+91 98765-43210', '(022) 2345 6789'],
					blockedVpas: ['Fraud.User@YBL'],
					blockedDomains: ['https://www.Spam-Mail.com/path', '@temp.example.org'],
					allowedCurrencies: ['inr', 'USD'],
				},
			});
		expect(res.status).toBe(200);
		const expected = {
			whitelistIps: [
				{ value: '203.0.113.10', rangeEnd: null, active: true },
				{ value: '198.51.100.1', rangeEnd: '198.51.100.254', active: false },
				{ value: '192.0.2.7', rangeEnd: null, active: true },
			],
			blockedEmails: ['fraud@example.com'],
			blockedPhones: ['919876543210', '02223456789'],
			blockedVpas: ['fraud.user@ybl'],
			blockedDomains: ['spam-mail.com', 'temp.example.org'],
			allowedCurrencies: ['INR', 'USD'],
		};
		expect(res.body.data).toEqual({ monitoringRules: expected, updatedAt: expect.any(String) });
		expect((await asUser(admin).get(rulesUrl)).body.data).toEqual(res.body.data);

		const activity = await ActivityLog.findOne({ action: ActivityActions.MERCHANT_MONITORING_RULES_UPDATED }).lean();
		expect(activity).toMatchObject({ resourceType: 'MerchantRiskSettings', merchantId: team.merchant._id });
		expect(activity.changes.before).toEqual(EMPTY_RULES);
		// The audit trail names the entries: a masked one could look the same before and after.
		for (const list of ['blockedEmails', 'blockedPhones', 'blockedVpas', 'blockedDomains']) {
			expect(activity.changes.after[list]).toEqual(expected[list]);
		}

		// The whole object is replaced: omitted lists become empty; the limits are untouched.
		await asUser(admin)
			.put(limitsUrl)
			.send({ velocityLimits: { active: true, periods: { daily: { threshold: 100, limit: 200 } } } });
		const cleared = await asUser(admin)
			.put(rulesUrl)
			.send({ monitoringRules: { blockedEmails: ['a@example.com'] } });
		expect(cleared.body.data.monitoringRules).toEqual({ ...EMPTY_RULES, blockedEmails: ['a@example.com'] });
		expect((await asUser(admin).get(limitsUrl)).body.data.velocityLimits.periods.daily).toEqual({
			threshold: 100,
			limit: 200,
		});
	});

	it('validates the monitoring rules: formats, ranges, duplicates after normalisation, unknown keys, 500 entries', async () => {
		const paths = (res) => res.body.error.details.issues.map((issue) => issue.path).sort();
		const bad = await asUser(admin)
			.put(rulesUrl)
			.send({
				monitoringRules: {
					whitelistIps: [{ value: '2001:db8::1' }, { value: '10.0.0.300' }],
					blockedEmails: ['not-an-email'],
					blockedPhones: ['12345', 'call me'],
					blockedVpas: ['no-handle'],
					blockedDomains: ['localhost'],
					allowedCurrencies: ['EUR'],
				},
			});
		expect(bad.status).toBe(400);
		expect(bad.body.error.code).toBe('VALIDATION_ERROR');
		expect(paths(bad)).toEqual(
			[
				'monitoringRules.whitelistIps.0.value',
				'monitoringRules.whitelistIps.1.value',
				'monitoringRules.blockedEmails.0',
				'monitoringRules.blockedPhones.0',
				'monitoringRules.blockedPhones.1',
				'monitoringRules.blockedVpas.0',
				'monitoringRules.blockedDomains.0',
				'monitoringRules.allowedCurrencies.0',
			].sort()
		);

		const range = await asUser(admin)
			.put(rulesUrl)
			.send({ monitoringRules: { whitelistIps: [{ value: '10.0.0.9', rangeEnd: '10.0.0.1' }] } });
		expect(paths(range)).toEqual(['monitoringRules.whitelistIps.0.rangeEnd']);

		const duplicates = await asUser(admin)
			.put(rulesUrl)
			.send({
				monitoringRules: {
					whitelistIps: [{ value: '10.0.0.1' }, { value: '010.0.0.1', active: false }],
					blockedEmails: ['a@example.com', 'b@example.com', 'c@example.com', ' A@EXAMPLE.com'],
					blockedPhones: ['+91 98765 43210', '919876543210'],
					blockedVpas: ['x@ybl', 'X@YBL'],
					blockedDomains: ['example.com', 'www.example.com'],
					allowedCurrencies: ['INR', 'inr'],
				},
			});
		expect(duplicates.status).toBe(400);
		expect(duplicates.body.error.code).toBe('VALIDATION_ERROR');
		expect(paths(duplicates)).toEqual(
			[
				'monitoringRules.whitelistIps.1',
				'monitoringRules.blockedEmails.3',
				'monitoringRules.blockedPhones.1',
				'monitoringRules.blockedVpas.1',
				'monitoringRules.blockedDomains.1',
				'monitoringRules.allowedCurrencies.1',
			].sort()
		);

		const unknown = await asUser(admin)
			.put(rulesUrl)
			.send({ monitoringRules: { blockedCountries: ['IN'] }, extra: true });
		expect(paths(unknown)).toEqual(['extra', 'monitoringRules.blockedCountries']);
		expect(paths(await asUser(admin).put(rulesUrl).send({}))).toEqual(['monitoringRules']);

		const tooMany = await asUser(admin)
			.put(rulesUrl)
			.send({ monitoringRules: { blockedEmails: Array.from({ length: 501 }, (_, i) => `user${i}@example.com`) } });
		expect(paths(tooMany)).toEqual(['monitoringRules.blockedEmails']);
		const atCap = await asUser(admin)
			.put(rulesUrl)
			.send({ monitoringRules: { blockedEmails: Array.from({ length: 500 }, (_, i) => `user${i}@example.com`) } });
		expect(atCap.status).toBe(200);
		expect(atCap.body.data.monitoringRules.blockedEmails).toHaveLength(500);
	});

	it('replaces the velocity limits in minor units, takes the currency from the merchant and records an activity entry', async () => {
		await MerchantSettings.updateOne({ merchantId: team.merchant._id }, { $set: { defaultCurrency: 'AED' } });
		const res = await asUser(admin)
			.put(limitsUrl)
			.send({
				velocityLimits: {
					active: true,
					periods: { daily: { threshold: 400000, limit: 500000 }, yearly: { limit: 90000000 } },
					perTransaction: { card: { threshold: 0, limit: 100000 }, upi: { threshold: 20000 } },
				},
			});
		expect(res.status).toBe(200);
		expect(res.body.message).toBe('Velocity limits saved');
		expect(res.body.data.velocityLimits).toEqual({
			active: true,
			currency: 'AED',
			periods: {
				...ZERO_PERIODS,
				daily: { threshold: 400000, limit: 500000 },
				yearly: { threshold: 0, limit: 90000000 },
			},
			perTransaction: { ...ZERO_METHODS, card: { threshold: 0, limit: 100000 }, upi: { threshold: 20000, limit: 0 } },
		});
		expect(res.body.data.usage.daily).toMatchObject({ used: 0, limit: 500000, threshold: 400000 });
		expect(res.body.data.updatedAt).toEqual(expect.any(String));

		const activity = await ActivityLog.findOne({ action: ActivityActions.MERCHANT_VELOCITY_LIMITS_UPDATED }).lean();
		expect(activity.changes.before.active).toBe(false);
		expect(activity.changes.after).toMatchObject({ active: true, currency: 'AED' });
	});

	it('validates the velocity limits: integers, threshold <= limit, unknown keys and the read-only currency', async () => {
		const paths = (res) => res.body.error.details.issues.map((issue) => issue.path).sort();
		const bad = await asUser(admin)
			.put(limitsUrl)
			.send({
				velocityLimits: {
					active: 'yes',
					periods: { daily: { threshold: 600, limit: 500 }, weekly: { limit: 10.5 }, hourly: { limit: 1 } },
					perTransaction: { card: { limit: -1 }, debitCard: { limit: 1 } },
				},
			});
		expect(bad.status).toBe(400);
		expect(paths(bad)).toEqual(
			[
				'velocityLimits.active',
				'velocityLimits.periods.weekly.limit',
				'velocityLimits.periods.hourly',
				'velocityLimits.perTransaction.card.limit',
				'velocityLimits.perTransaction.debitCard',
			].sort()
		);

		const above = await asUser(admin)
			.put(limitsUrl)
			.send({
				velocityLimits: {
					active: true,
					periods: { daily: { threshold: 600, limit: 500 }, monthly: { threshold: 900, limit: 0 } },
					perTransaction: { wallet: { threshold: 2, limit: 1 } },
				},
			});
		expect(paths(above)).toEqual([
			'velocityLimits.perTransaction.wallet.threshold',
			'velocityLimits.periods.daily.threshold',
		]);

		const currency = await asUser(admin)
			.put(limitsUrl)
			.send({ velocityLimits: { active: true, currency: 'USD' } });
		expect(paths(currency)).toEqual(['velocityLimits.currency']);
		expect(paths(await asUser(admin).put(limitsUrl).send({ velocityLimits: {} }))).toEqual(['velocityLimits.active']);
		expect(await MerchantRiskSettings.countDocuments({})).toBe(0);
	});

	it('reports usage per period: pending, authorized, captured and refunded payments of the limit currency', async () => {
		const merchantId = team.merchant._id;
		const now = new Date();
		const { daily } = periodWindows(now);
		const inside = new Date(daily.start.getTime() + 1);
		await paymentAt(merchantId, inside, { amount: 1000, status: 'CAPTURED' });
		await paymentAt(merchantId, inside, { amount: 2000, status: 'PENDING' });
		await paymentAt(merchantId, inside, { amount: 4000, status: 'AUTHORIZED' });
		await paymentAt(merchantId, inside, { amount: 8000, status: 'REFUNDED', amountRefunded: 8000 });
		await paymentAt(merchantId, inside, { amount: 16000, status: 'PARTIALLY_REFUNDED', amountRefunded: 1 });
		await paymentAt(merchantId, inside, { amount: 32000, status: 'FAILED' });
		await paymentAt(merchantId, inside, { amount: 64000, status: 'CANCELLED' });
		await paymentAt(merchantId, inside, { amount: 128000, currency: 'USD' });
		await paymentAt(other.merchant._id, inside, { amount: 256000 });
		await paymentAt(merchantId, new Date(daily.start.getTime() - 1), { amount: 512000 });

		const usage = (await asUser(admin).get(limitsUrl)).body.data.usage;
		expect(usage.daily.used).toBe(31000);
		expect(usage.daily.windowStart).toBe(daily.start.toISOString());
		expect(usage.daily.windowEnd).toBe(daily.end.toISOString());
		expect(usage.yearly.used).toBeGreaterThanOrEqual(31000);
	});

	it('sums each period at its IST window edges', async () => {
		const merchantId = team.merchant._id;
		// Monday 21 Dec 2026, 10:30 IST.
		const now = new Date('2026-12-21T05:00:00.000Z');
		await paymentAt(merchantId, '2026-12-20T18:30:00.000Z', { amount: 1 }); // Mon 21 Dec 00:00 IST
		await paymentAt(merchantId, '2026-12-20T18:29:59.999Z', { amount: 2 }); // Sun 20 Dec 23:59:59.999 IST
		await paymentAt(merchantId, '2026-11-30T18:30:00.000Z', { amount: 4 }); // Tue 1 Dec 00:00 IST
		await paymentAt(merchantId, '2026-11-30T18:29:59.999Z', { amount: 8 }); // 30 Nov, end of day IST
		await paymentAt(merchantId, '2026-09-30T18:29:59.999Z', { amount: 16 }); // 30 Sep, end of day IST
		await paymentAt(merchantId, '2026-06-30T18:29:59.999Z', { amount: 32 }); // 30 Jun, end of day IST
		await paymentAt(merchantId, '2025-12-31T18:29:59.999Z', { amount: 64 }); // 31 Dec 2025, end of day IST
		await paymentAt(merchantId, '2025-12-31T18:30:00.000Z', { amount: 128 }); // 1 Jan 2026 00:00 IST
		await paymentAt(merchantId, '2026-12-21T05:00:00.001Z', { amount: 256 }); // after `now`, same day

		const usage = await periodUsage(merchantId, 'INR', now);
		expect(Object.fromEntries(Object.entries(usage).map(([period, value]) => [period, value.used]))).toEqual({
			daily: 1 + 256,
			weekly: 1 + 256,
			monthly: 1 + 2 + 4 + 256,
			quarterly: 1 + 2 + 4 + 8 + 256,
			halfYearly: 1 + 2 + 4 + 8 + 16 + 256,
			yearly: 1 + 2 + 4 + 8 + 16 + 32 + 128 + 256,
		});
	});
});
