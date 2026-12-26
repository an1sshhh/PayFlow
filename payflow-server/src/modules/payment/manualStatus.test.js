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
const Payment = require('../../database/models/payment.js');
const PaymentAttempt = require('../../database/models/paymentAttempt.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const { ok } = require('../../shared/utils/serviceResult.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { AttemptResolution, AttemptStatus, PaymentFailureCode } = require('../../types/gatewayOutcome.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');
const webhookService = require('../webhook/service.js');

require('../../app.js');

/** POST /core/payments/:paymentId/status - closing a stuck payment by hand (docs/CONTRACT.md 8.10). */
describe('manual status change', () => {
	useTestDb('manual_status');
	let team;
	let admin;
	let dispatch;

	beforeEach(async () => {
		await clearTestDb();
		await createGateways();
		team = await createMerchantWithTeam();
		admin = await createAdmin();
		dispatch = jest.spyOn(webhookService, 'dispatchEvent').mockResolvedValue(ok({ eventId: 'evt_x', deliveryIds: [] }));
	});

	afterEach(() => jest.restoreAllMocks());

	const close = (payment, body, user = admin) => asUser(user).post(`/core/payments/${payment._id}/status`).send(body);
	const pending = (overrides = {}) =>
		createPayment(team.merchant._id, { status: PaymentStatus.PENDING, gatewayRef: 'simb_pending0001', ...overrides });

	it('fails a PENDING payment with the note, the timeline entry, the webhook and the activity', async () => {
		const payment = await pending();
		await PaymentAttempt.create({
			paymentId: payment._id,
			merchantId: payment.merchantId,
			gatewayCode: 'sim_bravo',
			sequence: 1,
			amount: payment.amount,
			currency: payment.currency,
			method: payment.method,
			status: AttemptStatus.PENDING,
		});

		const res = await close(payment, { status: 'FAILED', note: 'Customer abandoned, acquirer confirmed' });

		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe(PaymentStatus.FAILED);
		expect(res.body.data.failure).toMatchObject({
			code: PaymentFailureCode.MANUALLY_CLOSED,
			message: 'Customer abandoned, acquirer confirmed',
			retryable: false,
		});
		const event = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.PAYMENT_FAILED }).lean();
		expect(event).toMatchObject({
			fromStatus: PaymentStatus.PENDING,
			toStatus: PaymentStatus.FAILED,
			actor: { type: 'user', id: admin._id },
			data: { manual: true, note: 'Customer abandoned, acquirer confirmed', notifyMerchant: true },
		});
		const attempt = await PaymentAttempt.findOne({ paymentId: payment._id }).lean();
		expect(attempt.resolution).toBe(AttemptResolution.FAILED);
		expect(dispatch.mock.calls.map(([input]) => input.type)).toEqual(['payment.failed']);
		const activity = await ActivityLog.findOne({ action: ActivityActions.PAYMENT_STATUS_CHANGED }).lean();
		expect(activity.metadata).toMatchObject({ fromStatus: 'PENDING', toStatus: 'FAILED', notifyMerchant: true });
	});

	it.each(['FAILED', 'CANCELLED'])(
		'closing as %s clears the last acquirer answer, also in the webhook',
		async (status) => {
			const cleared = { acquirerCode: null, statusCode: null, statusMessage: null, supplierMessage: null };
			const payment = await pending({
				acquirerCode: 'created',
				statusCode: 'PENDING',
				statusMessage: 'Waiting for the customer.',
				supplierMessage: 'Order created',
			});
			const res = await close(payment, { status, note: 'Closed by hand' });
			expect(res.body.data).toMatchObject({ status, ...cleared });
			expect(await Payment.findById(payment._id).lean()).toMatchObject(cleared);
			expect(dispatch.mock.calls[0][0].data.payment).toMatchObject({ status, ...cleared });
		}
	);

	it('cancels without a webhook when notifyMerchant is false', async () => {
		const payment = await pending();

		const res = await close(payment, { status: 'CANCELLED', note: 'Duplicate order', notifyMerchant: false });

		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe(PaymentStatus.CANCELLED);
		expect(res.body.data.cancelledAt).toEqual(expect.any(String));
		expect(res.body.data.failure).toBeNull();
		expect(dispatch).not.toHaveBeenCalled();
	});

	it('closes a CREATED payment only once it is older than the stuck threshold', async () => {
		const fresh = await createPayment(team.merchant._id, { status: PaymentStatus.CREATED });
		const young = await close(fresh, { status: 'FAILED', note: 'stuck' });
		expect(young.status).toBe(409);
		expect(young.body.error.code).toBe('INVALID_PAYMENT_STATE');

		const old = await createPayment(team.merchant._id, { status: PaymentStatus.CREATED });
		await Payment.collection.updateOne(
			{ _id: old._id },
			{ $set: { createdAt: new Date(Date.now() - 10 * 60 * 1000) } }
		);
		const res = await close(old, { status: 'FAILED', note: 'stuck' });
		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe(PaymentStatus.FAILED);
	});

	it.each([PaymentStatus.AUTHORIZED, PaymentStatus.CAPTURED, PaymentStatus.FAILED, PaymentStatus.REFUNDED])(
		'refuses a %s payment with 409 INVALID_PAYMENT_STATE',
		async (status) => {
			const payment = await createPayment(team.merchant._id, { status });
			const res = await close(payment, { status: 'CANCELLED', note: 'no' });
			expect(res.status).toBe(409);
			expect(res.body.error.code).toBe('INVALID_PAYMENT_STATE');
			expect((await Payment.findById(payment._id).lean()).status).toBe(status);
		}
	);

	it('validates the body', async () => {
		const payment = await pending();
		for (const body of [
			{ status: 'CAPTURED', note: 'x' },
			{ status: 'FAILED' },
			{ status: 'FAILED', note: '   ' },
			{ status: 'FAILED', note: 'x'.repeat(501) },
			{ status: 'FAILED', note: 'x', webhook: true },
		]) {
			const res = await close(payment, body);
			expect(res.status).toBe(400);
		}
		expect((await Payment.findById(payment._id).lean()).status).toBe(PaymentStatus.PENDING);
	});

	it('is staff only: a merchant user gets 403', async () => {
		const payment = await pending();
		const res = await close(payment, { status: 'FAILED', note: 'x' }, team.user);
		expect(res.status).toBe(403);
	});

	it('answers 404 for an unknown payment', async () => {
		const res = await close({ _id: 'pay_0000000000000000000000' }, { status: 'FAILED', note: 'x' });
		expect(res.status).toBe(404);
	});
});
