const {
	asUser,
	clearTestDb,
	createAdmin,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	useTestDb,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const Chargeback = require('../../database/models/chargeback.js');
const LedgerTransaction = require('../../database/models/ledgerTransaction.js');
const Payment = require('../../database/models/payment.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');

require('../../app.js');

/** /core/payments/:paymentId/chargeback (docs/CONTRACT.md 8.11). */
describe('chargebacks', () => {
	useTestDb('chargeback');
	let team;
	let admin;

	beforeEach(async () => {
		await clearTestDb();
		await createGateways();
		team = await createMerchantWithTeam();
		admin = await createAdmin();
	});

	const url = (payment) => `/core/payments/${payment._id}/chargeback`;
	const raise = (payment, body, user = admin) => asUser(user).post(url(payment)).send(body);
	const resolve = (payment, body, user = admin) => asUser(user).patch(url(payment)).send(body);

	it('raises a chargeback for what is still captured, without touching money or status', async () => {
		const payment = await createPayment(team.merchant._id, {
			status: PaymentStatus.PARTIALLY_REFUNDED,
			amount: 10000,
			amountRefunded: 2500,
		});

		const res = await raise(payment, { reason: 'Customer says goods never arrived' });

		expect(res.status).toBe(201);
		expect(res.body.data).toMatchObject({
			id: expect.stringMatching(/^cbk_/),
			paymentId: payment._id,
			merchantId: team.merchant._id,
			amount: 7500,
			currency: 'INR',
			status: 'OPEN',
			reason: 'Customer says goods never arrived',
			resolutionNote: null,
			createdBy: { type: 'user', id: admin._id },
		});
		const after = await Payment.findById(payment._id).lean();
		expect(after.status).toBe(PaymentStatus.PARTIALLY_REFUNDED);
		expect(after.version).toBe(payment.version);
		expect(await LedgerTransaction.countDocuments()).toBe(0);
		const event = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.CHARGEBACK_OPENED }).lean();
		expect(event.data).toMatchObject({ amount: 7500, reason: 'Customer says goods never arrived' });
		expect(await ActivityLog.countDocuments({ action: ActivityActions.CHARGEBACK_CREATED })).toBe(1);
	});

	it('reads the chargeback (null before), also for the merchant user', async () => {
		const payment = await createPayment(team.merchant._id);
		const none = await asUser(team.user).get(url(payment));
		expect(none.status).toBe(200);
		expect(none.body.data).toBeNull();

		await raise(payment, { reason: 'Fraud claim', amount: 100 });
		const res = await asUser(team.user).get(url(payment));
		expect(res.body.data).toMatchObject({ amount: 100, status: 'OPEN' });
	});

	it('hides another merchant payment from a merchant user', async () => {
		const other = await createMerchantWithTeam();
		const payment = await createPayment(other.merchant._id);
		const res = await asUser(team.user).get(url(payment));
		expect(res.status).toBe(404);
	});

	it('allows one chargeback per payment', async () => {
		const payment = await createPayment(team.merchant._id);
		expect((await raise(payment, { reason: 'first' })).status).toBe(201);
		const res = await raise(payment, { reason: 'second' });
		expect(res.status).toBe(409);
		expect(res.body.error.code).toBe('CHARGEBACK_EXISTS');
		expect(await Chargeback.countDocuments()).toBe(1);
	});

	it.each([PaymentStatus.PENDING, PaymentStatus.AUTHORIZED, PaymentStatus.FAILED, PaymentStatus.REFUNDED])(
		'refuses a %s payment',
		async (status) => {
			const payment = await createPayment(team.merchant._id, { status });
			const res = await raise(payment, { reason: 'x' });
			expect(res.status).toBe(409);
			expect(res.body.error.code).toBe('INVALID_PAYMENT_STATE');
		}
	);

	it('refuses an amount above captured minus refunded', async () => {
		const payment = await createPayment(team.merchant._id, { amount: 5000 });
		const res = await raise(payment, { reason: 'x', amount: 5001 });
		expect(res.status).toBe(422);
		expect(res.body.error.code).toBe('CHARGEBACK_AMOUNT_EXCEEDS_AVAILABLE');
	});

	it('validates the bodies', async () => {
		const payment = await createPayment(team.merchant._id);
		for (const body of [
			{},
			{ reason: '  ' },
			{ reason: 'x', amount: 0 },
			{ reason: 'x', amount: 1.5 },
			{ reason: 'x', note: 'y' },
		]) {
			expect((await raise(payment, body)).status).toBe(400);
		}
		await raise(payment, { reason: 'x' });
		for (const body of [
			{ status: 'OPEN', resolutionNote: 'x' },
			{ status: 'WON' },
			{ status: 'WON', resolutionNote: '' },
		]) {
			expect((await resolve(payment, body)).status).toBe(400);
		}
	});

	it('resolves an OPEN chargeback once', async () => {
		const payment = await createPayment(team.merchant._id);
		await raise(payment, { reason: 'Not recognised' });

		const res = await resolve(payment, { status: 'WON', resolutionNote: 'Delivery proof accepted' });
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({
			status: 'WON',
			resolutionNote: 'Delivery proof accepted',
			resolvedBy: { type: 'user', id: admin._id },
			resolvedAt: expect.any(String),
		});
		const event = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.CHARGEBACK_RESOLVED }).lean();
		expect(event.data).toMatchObject({ outcome: 'WON' });
		expect(await ActivityLog.countDocuments({ action: ActivityActions.CHARGEBACK_RESOLVED })).toBe(1);

		const again = await resolve(payment, { status: 'LOST', resolutionNote: 'changed mind' });
		expect(again.status).toBe(409);
		expect(again.body.error.code).toBe('CHARGEBACK_RESOLVED');
	});

	it('answers 404 when resolving a payment without a chargeback', async () => {
		const payment = await createPayment(team.merchant._id);
		const res = await resolve(payment, { status: 'LOST', resolutionNote: 'x' });
		expect(res.status).toBe(404);
	});

	it('keeps writes staff only', async () => {
		const payment = await createPayment(team.merchant._id);
		expect((await raise(payment, { reason: 'x' }, team.user)).status).toBe(403);
		await raise(payment, { reason: 'x' });
		expect((await resolve(payment, { status: 'LOST', resolutionNote: 'x' }, team.user)).status).toBe(403);
	});
});
