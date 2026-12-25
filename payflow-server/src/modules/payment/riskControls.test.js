/**
 * The merchant's risk controls at payment creation (docs/CONTRACT.md 8.9), through the merchant
 * API and the panel with the real simulated gateways: monitoring rules and velocity limits refuse
 * a payment before routing (FAILED, no attempt, no gateway call), thresholds only warn.
 */
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	asMerchantStored,
	asUser,
	clearTestDb,
	createAdmin,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	useTestDb,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const MerchantRiskSettings = require('../../database/models/merchantRiskSettings.js');
const Payment = require('../../database/models/payment.js');
const PaymentAttempt = require('../../database/models/paymentAttempt.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { periodWindows } = require('../../shared/utils/periodWindows.js');
const { ActivityActions } = require('../../types/activityActions.js');
const routingService = require('../routing/service.js');

const SUCCESS = { simulate: { outcome: 'SUCCESS' }, routing: { preferredGateway: 'sim_bravo' } };
const CARD = { method: 'card', methodDetails: { cardNetwork: 'visa', cardLast4: '4242' }, ...SUCCESS };
const UPI = (upiVpa) => ({ method: 'upi', methodDetails: { upiVpa }, ...SUCCESS });

describe('risk controls at payment creation', () => {
	useTestDb('riskcontrols');
	beforeAll(() => registerSimulatedGateways());
	let admin;
	let team;
	let client;

	beforeEach(async () => {
		await clearTestDb();
		await createGateways();
		[admin, team] = await Promise.all([createAdmin(), createMerchantWithTeam()]);
		client = asMerchantStored(team.merchant._id, team.apiKeySecret);
	});

	const rules = (monitoringRules) =>
		asUser(admin).put(`/core/merchants/${team.merchant._id}/monitoring-rules`).send({ monitoringRules });
	const limits = (velocityLimits) =>
		asUser(admin)
			.put(`/core/merchants/${team.merchant._id}/velocity-limits`)
			.send({ velocityLimits: { active: true, ...velocityLimits } });
	const pay = (body, caller = client) => caller.post('/api/v1/payments').send({ currency: 'INR', ...body });

	/** A refused payment: 200 on the merchant API, 201 on the panel's; FAILED, the failure, its events, no attempt and no routing. */
	async function expectRefused(res, code, details) {
		expect(res.status).toBe(res.wire ? 200 : 201);
		expect(res.body.message).toBe(res.wire ? res.body.data.failure.message : 'Payment failed');
		const payment = res.body.data;
		expect(payment).toMatchObject({ status: 'FAILED', attemptCount: 0, gatewayCode: null, routing: null });
		expect(payment.failure).toEqual({
			code,
			message: expect.any(String),
			gatewayCode: null,
			retryable: false,
			details: expect.objectContaining(details),
		});
		expect(await PaymentAttempt.countDocuments({ paymentId: payment.id })).toBe(0);
		const events = await PaymentEvent.find({ paymentId: payment.id }).sort({ createdAt: 1 }).lean();
		expect(events.map((event) => event.type)).toEqual(['PAYMENT_CREATED', code, 'PAYMENT_FAILED']);
		expect(events[1].data).toEqual(expect.objectContaining(details));
		return payment;
	}

	describe('monitoring rules', () => {
		it('without settings (no document), every payment goes through', async () => {
			expect(await MerchantRiskSettings.countDocuments({})).toBe(0);
			const res = await pay({ amount: 10000, ...CARD, customer: { email: 'a@example.com' } });
			expect(res.body.data.status).toBe('CAPTURED');
		});

		it('refuses a blocked email (trimmed, case-insensitive) and passes others', async () => {
			await rules({ blockedEmails: ['fraud@example.com'] });
			const spy = jest.spyOn(routingService, 'rankGateways');
			const refused = await pay({ amount: 10000, ...CARD, customer: { email: '  Fraud@Example.COM ' } });
			await expectRefused(refused, 'RISK_RULE_BLOCKED', { rule: 'EMAIL_BLOCKED' });
			expect(spy).not.toHaveBeenCalled();
			const passed = await pay({ amount: 10000, ...CARD, customer: { email: 'good@example.com' } });
			expect(passed.body.data.status).toBe('CAPTURED');
		});

		it('refuses an email domain that is blocked or a subdomain of a blocked one', async () => {
			await rules({ blockedDomains: ['spam-mail.com'] });
			await expectRefused(
				await pay({ amount: 10000, ...CARD, customer: { email: 'x@spam-mail.com' } }),
				'RISK_RULE_BLOCKED',
				{
					rule: 'DOMAIN_BLOCKED',
				}
			);
			await expectRefused(
				await pay({ amount: 10000, ...CARD, customer: { email: 'x@eu.mx.SPAM-mail.com' } }),
				'RISK_RULE_BLOCKED',
				{ rule: 'DOMAIN_BLOCKED' }
			);
			const lookalike = await pay({ amount: 10000, ...CARD, customer: { email: 'x@notspam-mail.com' } });
			expect(lookalike.body.data.status).toBe('CAPTURED');
		});

		it('refuses a blocked phone by its digits or its last 10 digits', async () => {
			await rules({ blockedPhones: ['+91 98765 43210'] });
			await expectRefused(
				await pay({ amount: 10000, ...CARD, customer: { phone: '9876543210' } }),
				'RISK_RULE_BLOCKED',
				{ rule: 'PHONE_BLOCKED' }
			);
			await expectRefused(
				await pay({ amount: 10000, ...CARD, customer: { phone: '+91-98765-43210' } }),
				'RISK_RULE_BLOCKED',
				{ rule: 'PHONE_BLOCKED' }
			);
			const other = await pay({ amount: 10000, ...CARD, customer: { phone: '9876543211' } });
			expect(other.body.data.status).toBe('CAPTURED');
		});

		it('refuses a blocked UPI ID (case-insensitive)', async () => {
			await rules({ blockedVpas: ['fraud@ybl'] });
			await expectRefused(await pay({ amount: 10000, ...UPI('Fraud@YBL') }), 'RISK_RULE_BLOCKED', {
				rule: 'VPA_BLOCKED',
			});
			const passed = await pay({ amount: 10000, ...UPI('honest@ybl') });
			expect(passed.body.data.status).not.toBe('FAILED');
		});

		it('allows only the listed currencies; an empty list allows every currency', async () => {
			await rules({ allowedCurrencies: ['USD'] });
			await expectRefused(await pay({ amount: 10000, ...CARD }), 'RISK_RULE_BLOCKED', { rule: 'CURRENCY_NOT_ALLOWED' });
			await rules({ allowedCurrencies: ['INR'] });
			expect((await pay({ amount: 10000, ...CARD })).body.data.status).toBe('CAPTURED');
			await rules({});
			expect((await pay({ amount: 10000, ...CARD })).body.data.status).toBe('CAPTURED');
		});

		it('IP whitelist: only with an active entry, only for merchant API calls; single addresses and ranges', async () => {
			const from = (ip) =>
				asMerchantStored(team.merchant._id, team.apiKeySecret, { headers: { 'X-Forwarded-For': ip } });

			// Only inactive entries: no whitelist.
			await rules({ whitelistIps: [{ value: '203.0.113.10', active: false }] });
			expect((await pay({ amount: 10000, ...CARD }, from('198.51.100.9'))).body.data.status).toBe('CAPTURED');

			await rules({
				whitelistIps: [{ value: '203.0.113.10' }, { value: '198.51.100.10', rangeEnd: '198.51.100.20' }],
			});
			await expectRefused(await pay({ amount: 10000, ...CARD }, from('198.51.100.9')), 'RISK_RULE_BLOCKED', {
				rule: 'IP_NOT_WHITELISTED',
			});
			await expectRefused(await pay({ amount: 10000, ...CARD }, from('2001:db8::1')), 'RISK_RULE_BLOCKED', {
				rule: 'IP_NOT_WHITELISTED',
			});
			for (const ip of ['203.0.113.10', '198.51.100.10', '198.51.100.15', '198.51.100.20']) {
				expect((await pay({ amount: 10000, ...CARD }, from(ip))).body.data.status).toBe('CAPTURED');
			}

			// A panel (staff) payment skips the IP rule, not the others.
			const panel = asUser(admin, { merchantId: team.merchant._id });
			const viaPanel = await panel.post('/core/payments').send({ amount: 10000, currency: 'INR', ...CARD });
			expect(viaPanel.body.data.status).toBe('CAPTURED');
			await rules({ whitelistIps: [{ value: '203.0.113.10' }], blockedEmails: ['x@example.com'] });
			const blocked = await panel
				.post('/core/payments')
				.send({ amount: 10000, currency: 'INR', ...CARD, customer: { email: 'x@example.com' } });
			await expectRefused(blocked, 'RISK_RULE_BLOCKED', { rule: 'EMAIL_BLOCKED' });
		});

		it('dispatches payment.failed and leaves no activity entry for an API payment', async () => {
			await rules({ blockedEmails: ['fraud@example.com'] });
			const res = await pay({ amount: 10000, ...CARD, customer: { email: 'fraud@example.com' } });
			const stored = await Payment.findById(res.body.data.id).lean();
			expect(stored.failure.details).toEqual({ rule: 'EMAIL_BLOCKED' });
			expect(stored.failedAt).toBeInstanceOf(Date);
			expect(await ActivityLog.countDocuments({ action: 'payment.created' })).toBe(0);
		});
	});

	describe('velocity limits', () => {
		it('refuses a payment over the per-transaction limit of its method only', async () => {
			await limits({ perTransaction: { card: { limit: 50000 }, upi: { limit: 10000 } } });
			const refused = await pay({ amount: 50001, ...CARD });
			await expectRefused(refused, 'VELOCITY_LIMIT_EXCEEDED', {
				scope: 'PER_TRANSACTION',
				method: 'card',
				limit: 50000,
				amount: 50001,
			});
			expect((await pay({ amount: 50000, ...CARD })).body.data.status).toBe('CAPTURED');
			await expectRefused(await pay({ amount: 10001, ...UPI('a@ybl') }), 'VELOCITY_LIMIT_EXCEEDED', {
				scope: 'PER_TRANSACTION',
				method: 'upi',
			});
			const wallet = await pay({
				amount: 900000,
				method: 'wallet',
				methodDetails: { walletProvider: 'paytm' },
				simulate: { outcome: 'SUCCESS' },
			});
			expect(wallet.body.data.failure?.code).not.toBe('VELOCITY_LIMIT_EXCEEDED');
		});

		it('refuses a payment that takes a period total over its limit; refunded payments still count', async () => {
			await createPayment(team.merchant._id, { amount: 30000, status: 'REFUNDED', amountRefunded: 30000 });
			await createPayment(team.merchant._id, { amount: 99999, status: 'FAILED' });
			await limits({ periods: { daily: { limit: 100000 } } });

			expect((await pay({ amount: 60000, ...CARD })).body.data.status).toBe('CAPTURED');
			const refused = await pay({ amount: 10001, ...CARD });
			const failed = await expectRefused(refused, 'VELOCITY_LIMIT_EXCEEDED', {
				scope: 'PERIOD',
				period: 'daily',
				limit: 100000,
				used: 90000,
				amount: 10001,
			});
			const { daily } = periodWindows(new Date());
			expect(failed.failure.details.windowStart).toBe(daily.start.toISOString());
			expect(failed.failure.details.windowEnd).toBe(daily.end.toISOString());
			// Exactly up to the limit is allowed; the refused payment itself does not count.
			expect((await pay({ amount: 10000, ...CARD })).body.data.status).toBe('CAPTURED');
		});

		it('counts only payments inside the IST window: a payment from yesterday (IST) is not in the daily total', async () => {
			const { daily } = periodWindows(new Date());
			const old = await createPayment(team.merchant._id, { amount: 90000 });
			await Payment.collection.updateOne(
				{ _id: old._id },
				{ $set: { createdAt: new Date(daily.start.getTime() - 1) } }
			);
			await limits({ periods: { daily: { limit: 100000 }, yearly: { limit: 5000000 } } });
			expect((await pay({ amount: 60000, ...CARD })).body.data.status).toBe('CAPTURED');
		});

		it('neither checks nor counts payments in another currency than the limits', async () => {
			await createPayment(team.merchant._id, { amount: 500000, currency: 'USD' });
			await limits({ periods: { daily: { limit: 100000 } }, perTransaction: { card: { limit: 1000 } } });
			const usd = await pay({ amount: 500000, currency: 'USD', ...CARD, routing: { preferredGateway: 'sim_charlie' } });
			expect(usd.body.data.failure?.code).not.toBe('VELOCITY_LIMIT_EXCEEDED');
			const usage = (await asUser(admin).get(`/core/merchants/${team.merchant._id}/velocity-limits`)).body.data.usage;
			expect(usage.daily.used).toBe(0);
		});

		it('records a threshold reached once (event + activity) and lets the payment go on', async () => {
			await limits({
				periods: { daily: { threshold: 50000, limit: 0 } },
				perTransaction: { card: { threshold: 40000, limit: 100000 } },
			});
			const first = await pay({ amount: 45000, ...CARD });
			expect(first.body.data.status).toBe('CAPTURED');
			let events = await PaymentEvent.find({
				paymentId: first.body.data.id,
				type: 'VELOCITY_THRESHOLD_REACHED',
			}).lean();
			expect(events).toHaveLength(1);
			expect(events[0].data.thresholds).toEqual([
				{ scope: 'PER_TRANSACTION', method: 'card', threshold: 40000, amount: 45000 },
			]);

			// 45000 + 10000 crosses the daily threshold of 50000.
			const second = await pay({ amount: 10000, ...CARD });
			expect(second.body.data.status).toBe('CAPTURED');
			events = await PaymentEvent.find({ paymentId: second.body.data.id, type: 'VELOCITY_THRESHOLD_REACHED' }).lean();
			expect(events[0].data.thresholds).toEqual([
				{ scope: 'PERIOD', period: 'daily', threshold: 50000, used: 45000, amount: 10000 },
			]);

			// Already above the threshold: nothing new.
			const third = await pay({ amount: 1000, ...CARD });
			expect(
				await PaymentEvent.countDocuments({ paymentId: third.body.data.id, type: 'VELOCITY_THRESHOLD_REACHED' })
			).toBe(0);
			const activity = await ActivityLog.find({ action: ActivityActions.PAYMENT_VELOCITY_THRESHOLD_REACHED }).lean();
			expect(activity.map((entry) => entry.resourceId).sort()).toEqual(
				[first.body.data.id, second.body.data.id].sort()
			);
			expect(activity[0]).toMatchObject({ resourceType: 'Payment', merchantId: team.merchant._id });
		});

		it('two parallel payments cannot both pass a limit', async () => {
			await limits({ periods: { daily: { limit: 100000 } } });
			const responses = await Promise.all([pay({ amount: 60000, ...CARD }), pay({ amount: 60000, ...CARD })]);
			const statuses = responses.map((res) => res.body.data.status).sort();
			expect(statuses).toEqual(['CAPTURED', 'FAILED']);
			const failed = responses.find((res) => res.body.data.status === 'FAILED');
			expect(failed.body.data.failure).toMatchObject({
				code: 'VELOCITY_LIMIT_EXCEEDED',
				details: { scope: 'PERIOD', period: 'daily', used: 60000 },
			});
		});

		it('takes the merchant velocity lock only while limits apply', async () => {
			const acquire = jest.spyOn(lockManager, 'withLock');
			const velocityKey = lockKey.merchantVelocity(team.merchant._id);
			await pay({ amount: 10000, ...CARD });
			expect(acquire.mock.calls.some(([key]) => key === velocityKey)).toBe(false);

			await limits({ periods: { daily: { limit: 100000 } } });
			acquire.mockClear();
			await pay({ amount: 10000, ...CARD });
			expect(acquire.mock.calls.some(([key]) => key === velocityKey)).toBe(true);
		});

		it('limits off: nothing is checked, nothing is recorded', async () => {
			await limits({
				active: false,
				periods: { daily: { threshold: 1, limit: 100 } },
				perTransaction: { card: { threshold: 1, limit: 100 } },
			});
			const res = await pay({ amount: 500000, ...CARD });
			expect(res.body.data.status).toBe('CAPTURED');
			expect(await PaymentEvent.countDocuments({ type: 'VELOCITY_THRESHOLD_REACHED' })).toBe(0);
		});

		it('rules are checked before limits', async () => {
			await rules({ blockedEmails: ['x@example.com'] });
			await limits({ perTransaction: { card: { limit: 100 } } });
			await expectRefused(
				await pay({ amount: 500000, ...CARD, customer: { email: 'x@example.com' } }),
				'RISK_RULE_BLOCKED',
				{ rule: 'EMAIL_BLOCKED' }
			);
		});
	});
});
