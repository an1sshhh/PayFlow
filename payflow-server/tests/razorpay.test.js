/**
 * Razorpay end to end (no network: the real client on the Razorpay mock): capture, refunds,
 * cancellation (PayFlow-side void), timeouts resolved by the status jobs, the gateway
 * records pulled from Razorpay, and settlements generated from those records.
 */
const { registerRazorpayMock } = require('./fixtures/razorpayMock');
const {
	useTestDb,
	clearTestDb,
	api,
	asMerchantStored,
	asUser,
	createSuperAdmin,
	createMerchantWithTeam,
	createRazorpayGateway,
	restoreGateways,
} = require('./helpers');
const config = require('../src/config.js');
const GatewayTransaction = require('../src/database/models/gatewayTransaction.js');
const Job = require('../src/database/models/job.js');
const LedgerAccount = require('../src/database/models/ledgerAccount.js');
const LedgerTransaction = require('../src/database/models/ledgerTransaction.js');
const Payment = require('../src/database/models/payment.js');
const PaymentAttempt = require('../src/database/models/paymentAttempt.js');
const PaymentEvent = require('../src/database/models/paymentEvent.js');
const Refund = require('../src/database/models/refund.js');
const ledgerService = require('../src/modules/ledger/service.js');
const asyncResolution = require('../src/modules/payment/asyncResolution.js');
const refundService = require('../src/modules/refund/service.js');
const { syncGatewayTransactions } = require('../src/modules/settlement/transactionSync.js');
const webhookService = require('../src/modules/webhook/service.js');
const { lockManager, lockKey } = require('../src/shared/lock/index.js');
const { queue } = require('../src/shared/queue/index.js');
const { systemContext } = require('../src/shared/utils/context.js');
const { JobNames } = require('../src/types/jobNames.js');

const CARD = { amount: 300000, currency: 'INR', method: 'card' };

describe('Razorpay payments end to end', () => {
	useTestDb('razorpay_flow');
	let team;
	let superAdmin;
	let mock;

	beforeEach(async () => {
		await clearTestDb();
		[team, superAdmin] = await Promise.all([createMerchantWithTeam(), createSuperAdmin()]);
		await createRazorpayGateway();
		({ mock } = registerRazorpayMock());
	});
	afterEach(() => restoreGateways());

	const merchant = () => asMerchantStored(team.merchant._id, team.apiKeySecret);

	async function pay(fields = {}, outcome = 'authorized') {
		const created = await merchant()
			.post('/api/v1/payments')
			.send({ ...CARD, ...fields });
		expect(created.status).toBe(200);
		const payment = created.body.data;
		const token = new URL(payment.nextAction.url).searchParams.get('token');
		const { checkout } = mock.customerPays(payment.gatewayRef, { outcome });
		const done = await api()
			.post(`/checkout/${payment.id}/complete`)
			.type('form')
			.send({ token, ...checkout });
		expect(done.status).toBe(303);
		return Payment.findById(payment.id).lean();
	}

	describe('capture and cancellation', () => {
		it('manual capture through the API, and a second capture is refused', async () => {
			const payment = await pay({ captureMode: 'manual' });
			expect(payment.status).toBe('AUTHORIZED');
			const first = await merchant().post(`/api/v1/payments/${payment._id}/capture`).send({});
			expect(first.body.data).toMatchObject({ status: 'CAPTURED', fees: { gatewayFee: mock.feeOf(300000).fee } });
			const second = await merchant().post(`/api/v1/payments/${payment._id}/capture`).send({});
			expect(second.status).toBe(409);
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(1);
		});

		it('a partial capture is refused before Razorpay is called (422 CAPTURE_AMOUNT_INVALID); the payment stays AUTHORIZED', async () => {
			// Razorpay only captures the full authorized amount (RazorpayClient.supportsPartialCapture
			// is false): a different amount is a validation error, not a 502 from the gateway.
			const payment = await pay({ captureMode: 'manual' });
			const res = await merchant().post(`/api/v1/payments/${payment._id}/capture`).send({ amount: 100000 });
			expect(res.status).toBe(422);
			expect(res.body.error).toMatchObject({
				code: 'CAPTURE_AMOUNT_INVALID',
				type: 'UNPROCESSABLE_ENTITY',
				details: { amount: 100000, amountAuthorized: 300000, partialCaptureSupported: false },
			});
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(0);
			expect((await Payment.findById(payment._id).lean()).status).toBe('AUTHORIZED');

			// The full amount, given explicitly or left out, still captures.
			const full = await merchant().post(`/api/v1/payments/${payment._id}/capture`).send({ amount: 300000 });
			expect(full.status).toBe(200);
			expect(full.body.data).toMatchObject({ status: 'CAPTURED', amountCaptured: 300000 });
		});

		it('a capture whose answer is lost is resolved by reading Razorpay back - one capture only', async () => {
			const payment = await pay({ captureMode: 'manual' });
			mock.failNext({ method: 'POST', path: /\/capture$/ }, 'timeout', { applyFirst: true });
			const res = await merchant().post(`/api/v1/payments/${payment._id}/capture`).send({});
			expect(res.status).toBe(200);
			expect(res.body.data.status).toBe('CAPTURED');
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(1);
		});

		it('cancelling an authorized payment is a PayFlow-side void: CANCELLED, nothing captured or refunded', async () => {
			const payment = await pay({ captureMode: 'manual' });
			const res = await merchant().post(`/api/v1/payments/${payment._id}/cancel`).send({ reason: 'out of stock' });
			expect(res.status).toBe(200);
			expect(res.body.data.status).toBe('CANCELLED');
			expect(mock.callsTo('POST', /\/(capture|refund)$/)).toHaveLength(0);
			const [entity] = mock.paymentsOf(payment.gatewayRef);
			expect(entity.status).toBe('authorized'); // Razorpay releases it on its own
			// The auto-release Razorpay performs later is recorded as a void of the gateway record.
			mock.releaseAuthorization(entity.id);
			await syncGatewayTransactions({ gatewayCodes: ['razorpay'] });
			expect(await GatewayTransaction.findOne({ gatewayPaymentRef: entity.id }).lean()).toMatchObject({
				status: 'VOIDED',
			});
		});
	});

	describe('an authorization Razorpay released without a capture', () => {
		const releasedPayment = async (fields = { captureMode: 'manual' }) => {
			const payment = await pay(fields);
			expect(payment.status).toBe('AUTHORIZED');
			const [entity] = mock.paymentsOf(payment.gatewayRef);
			mock.releaseAuthorization(entity.id); // status refunded, captured false
			return payment;
		};
		const expectCancelledWithoutBooking = async (paymentId) => {
			const current = await Payment.findById(paymentId).lean();
			expect(current).toMatchObject({ status: 'CANCELLED', amountCaptured: 0 });
			expect(current.cancelledAt).toBeTruthy();
			expect(await LedgerTransaction.countDocuments({ paymentId })).toBe(0);
			expect(mock.callsTo('POST', /\/(capture|refund)$/)).toHaveLength(0);
		};

		it('a capture attempt cancels the payment (409, payment.cancelled sent) instead of failing with 502 forever', async () => {
			const dispatch = jest.spyOn(webhookService, 'dispatchEvent');
			const payment = await releasedPayment();
			const res = await merchant().post(`/api/v1/payments/${payment._id}/capture`).send({});
			expect(res.status).toBe(409);
			expect(res.body.error).toMatchObject({
				code: 'INVALID_PAYMENT_STATE',
				details: { status: 'CANCELLED', reason: 'AUTHORIZATION_RELEASED' },
			});
			await expectCancelledWithoutBooking(payment._id);
			expect(dispatch.mock.calls.map(([input]) => input.type)).toContain('payment.cancelled');
			const again = await merchant().post(`/api/v1/payments/${payment._id}/capture`).send({});
			expect(again.status).toBe(409);
		});

		it('the auto-capture job cancels it and stops retrying', async () => {
			const created = await merchant().post('/api/v1/payments').send(CARD);
			const token = new URL(created.body.data.nextAction.url).searchParams.get('token');
			mock.failNext({ method: 'POST', path: /\/capture$/ }, 'timeout');
			const { checkout, payment: entity } = mock.customerPays(created.body.data.gatewayRef, { outcome: 'authorized' });
			// The checkout's own capture times out; Razorpay releases the authorization before the job runs.
			await api()
				.post(`/checkout/${created.body.data.id}/complete`)
				.type('form')
				.send({ token, ...checkout });
			const id = created.body.data.id;
			expect((await Payment.findById(id).lean()).status).toBe('AUTHORIZED');
			mock.releaseAuthorization(entity.id);
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_AUTO_CAPTURE] });

			expect((await Payment.findById(id).lean()).status).toBe('CANCELLED');
			const job = await Job.findOne({ name: JobNames.PAYMENT_AUTO_CAPTURE }).lean();
			expect(job).toMatchObject({ status: 'COMPLETED', result: { captured: false, retry: false } });
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(1); // only the checkout's lost capture
		});

		it('a status sync from the panel cancels it', async () => {
			const payment = await releasedPayment();
			const res = await asUser(superAdmin).post(`/core/payments/${payment._id}/sync`).send();
			expect(res.status).toBe(200);
			expect(res.body.data.status).toBe('CANCELLED');
			await expectCancelledWithoutBooking(payment._id);
		});

		it('the payment.sweep_authorized job finds it with fetchStatus and cancels it', async () => {
			const payment = await releasedPayment();
			const held = await pay({ captureMode: 'manual' });
			const old = new Date(Date.now() - config.payments.authorizedCheckAfterMs - 1000);
			await Payment.collection.updateMany({}, { $set: { authorizedAt: old } });

			await queue.enqueue(JobNames.PAYMENT_SWEEP_AUTHORIZED, {});
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_SWEEP_AUTHORIZED] });

			await expectCancelledWithoutBooking(payment._id);
			expect((await Payment.findById(held._id).lean()).status).toBe('AUTHORIZED');
			expect(await GatewayTransaction.findOne({ gatewayRef: payment.gatewayRef }).lean()).toMatchObject({
				status: 'VOIDED',
			});
		});
	});

	describe('a payment Razorpay captured without PayFlow (dashboard, auto-capture of the account)', () => {
		const sync = (paymentId) => asUser(superAdmin).post(`/core/payments/${paymentId}/sync`).send();
		const sweep = async () => {
			const old = new Date(Date.now() - config.payments.authorizedCheckAfterMs - 1000);
			await Payment.collection.updateMany({}, { $set: { authorizedAt: old, authorizationCheckedAt: null } });
			return asyncResolution.sweepAuthorizedPayments(systemContext('test', 'test'));
		};
		const capturedOutside = async () => {
			const payment = await pay({ captureMode: 'manual' });
			expect(payment.status).toBe('AUTHORIZED');
			const [entity] = mock.paymentsOf(payment.gatewayRef);
			Object.assign(mock.state.payments.get(entity.id), {
				status: 'captured',
				captured: true,
				...mock.feeOf(entity.amount),
			});
			return payment;
		};
		const refundedOutside = async () => {
			const payment = await capturedOutside();
			const [entity] = mock.paymentsOf(payment.gatewayRef);
			mock.releaseAuthorization(entity.id); // status refunded; captured stays true
			return payment;
		};
		const expectBookedOnce = async (paymentId, dispatch) => {
			const { fee } = mock.feeOf(300000);
			const current = await Payment.findById(paymentId).lean();
			expect(current).toMatchObject({ status: 'CAPTURED', amountCaptured: 300000, fees: { gatewayFee: fee } });
			const booked = await LedgerTransaction.find({ paymentId }).lean();
			expect(booked.map((item) => item.type).sort()).toEqual(['PAYMENT_CAPTURE', 'PAYMENT_FEE']);
			const [capture] = booked.filter((item) => item.type === 'PAYMENT_CAPTURE');
			expect(capture.lines.map((line) => line.amount)).toEqual([300000, 300000]);
			const types = dispatch.mock.calls.map(([input]) => input.type);
			expect(types.filter((type) => type === 'payment.captured')).toHaveLength(1);
			expect(mock.callsTo('POST', /\/(capture|refund)$/)).toHaveLength(0);
		};

		it('the sweep books it once: ledger, fee and webhook; repeated sweeps and syncs change nothing', async () => {
			const dispatch = jest.spyOn(webhookService, 'dispatchEvent');
			const payment = await capturedOutside();

			expect(await sweep()).toMatchObject({ examined: 1, captured: 1, cancelled: 0, errors: 0 });
			await expectBookedOnce(payment._id, dispatch);

			expect(await sweep()).toMatchObject({ examined: 0, captured: 0 });
			expect((await sync(payment._id)).body.data.status).toBe('CAPTURED');
			await expectBookedOnce(payment._id, dispatch);
		});

		it.each([
			['the sweep', () => sweep()],
			['a sync', (payment) => sync(payment._id)],
		])('%s books it also when it was refunded there before PayFlow looked', async (_name, look) => {
			const dispatch = jest.spyOn(webhookService, 'dispatchEvent');
			const payment = await refundedOutside();
			await look(payment);
			await expectBookedOnce(payment._id, dispatch);
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ acquirerCode: 'captured' });
			await look(payment);
			await expectBookedOnce(payment._id, dispatch);
		});

		it('a sync from the panel books it once, however often it is repeated', async () => {
			const dispatch = jest.spyOn(webhookService, 'dispatchEvent');
			const payment = await capturedOutside();

			const res = await sync(payment._id);
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({ message: 'Payment is now CAPTURED', data: { status: 'CAPTURED' } });
			await expectBookedOnce(payment._id, dispatch);

			await Promise.all([sync(payment._id), sync(payment._id)]);
			await sweep();
			await expectBookedOnce(payment._id, dispatch);
		});
	});

	describe('refunds', () => {
		it('partial, partial, then the rest - each a Razorpay refund with the PayFlow refund id', async () => {
			const payment = await pay();
			for (const amount of [100000, 50000]) {
				const res = await merchant()
					.post(`/api/v1/payments/${payment._id}/refunds`)
					.send({ amount, reason: 'returned' });
				expect(res.status).toBe(200);
				expect(res.body.data).toMatchObject({
					status: 'PROCESSED',
					amount,
					gatewayRefundRef: expect.stringMatching(/^rfnd_/),
				});
			}
			const rest = await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({});
			expect(rest.body.data).toMatchObject({ status: 'PROCESSED', amount: 150000 });
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ status: 'REFUNDED', amountRefunded: 300000 });

			const refunds = mock.callsTo('POST', /\/refund$/);
			expect(refunds).toHaveLength(3);
			const ids = (await Refund.find({ paymentId: payment._id }).sort({ createdAt: 1 }).lean()).map(
				(refund) => refund._id
			);
			expect(refunds.map((call) => call.headers['x-refund-idempotency'])).toEqual(ids);
			expect(
				await GatewayTransaction.countDocuments({ kind: 'REFUND', status: 'PROCESSED', paymentId: payment._id })
			).toBe(3);

			const more = await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 100 });
			expect(more.status).toBe(409);
		});

		it('a pending refund is finished by the refund poll job', async () => {
			const payment = await pay();
			mock.nextRefunds('pending');
			const res = await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 70000 });
			expect(res.body.data.status).toBe('PENDING');
			mock.settleRefund(res.body.data.gatewayRefundRef, 'processed');
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.REFUND_POLL_STATUS] });
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({ status: 'PROCESSED' });
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				amountRefunded: 70000,
				amountRefundPending: 0,
			});
		});

		it('a refund whose answer is lost is found again by the poll job (same idempotency key, one refund)', async () => {
			const payment = await pay();
			mock.failNext({ method: 'POST', path: /\/refund$/ }, 'timeout', { applyFirst: true, times: 2 });
			const res = await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 40000 });
			expect(res.body.data.status).toBe('PENDING');
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.REFUND_POLL_STATUS] });
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({ status: 'PROCESSED' });
			expect(mock.state.refunds.size).toBe(1);
		});

		it('concurrent refunds never refund more than Razorpay captured', async () => {
			const payment = await pay();
			const responses = await Promise.all(
				Array.from({ length: 6 }, (_, index) =>
					merchant()
						.post(`/api/v1/payments/${payment._id}/refunds`)
						.set('Idempotency-Key', `rzp-refund-race-${index}`)
						.send({ amount: 100000 })
				)
			);
			const processed = responses.filter((res) => res.status === 200 && res.body.data.status === 'PROCESSED');
			expect(processed.length).toBeLessThanOrEqual(3);
			const total = [...mock.state.refunds.values()].reduce((sum, refund) => sum + refund.amount, 0);
			expect(total).toBe(processed.length * 100000);
			expect(total).toBeLessThanOrEqual(300000);
		});
	});

	describe('timeouts and pending payments are resolved from Razorpay', () => {
		it('an order call that times out fails the payment; the resolve job finds the unpaid order and cancels it', async () => {
			mock.failNext({ method: 'POST', path: '/orders' }, 'timeout', { applyFirst: true });
			const res = await merchant().post('/api/v1/payments').send(CARD);
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ status: 'FAILED', failure: { code: 'GATEWAY_TIMEOUT', retryable: true } });
			const [attempt] = await PaymentAttempt.find({ paymentId: res.body.data.id }).lean();
			expect(attempt.status).toBe('TIMEOUT');

			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_RESOLVE_TIMEOUT] });
			const resolved = await PaymentAttempt.findById(attempt._id).lean();
			expect(resolved.resolution).toBe('VOIDED');
			expect(mock.callsTo('GET', '/orders')[0].query.receipt).toBe(attempt._id);
			expect(mock.callsTo('POST', /\/(capture|refund)$/)).toHaveLength(0);
		});

		it('a customer who paid but never came back to the page: the poll job authorizes, PayFlow captures', async () => {
			const created = await merchant().post('/api/v1/payments').send(CARD);
			const payment = created.body.data;
			mock.customerPays(payment.gatewayRef);
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_POLL_STATUS] });
			expect((await Payment.findById(payment.id).lean()).status).toBe('AUTHORIZED');
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_AUTO_CAPTURE] });
			expect((await Payment.findById(payment.id).lean()).status).toBe('CAPTURED');
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(1);
		});

		it('sync asks Razorpay about a pending payment (panel)', async () => {
			const created = await merchant()
				.post('/api/v1/payments')
				.send({ ...CARD, captureMode: 'manual' });
			mock.customerPays(created.body.data.gatewayRef, { outcome: 'failed', errorReason: 'payment_risk_check_failed' });
			const res = await asUser(team.user).post(`/core/payments/${created.body.data.id}/sync`);
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ status: 'FAILED', failure: { code: 'FRAUD_SUSPECTED' } });
		});
	});

	describe('transaction sync and settlements', () => {
		it('the sync pulls Razorpay payments and refunds into gateway_transactions', async () => {
			const payment = await pay();
			await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 50000 });
			// Somebody tampers with the local copy: the sync puts Razorpay's truth back.
			await GatewayTransaction.updateMany(
				{ paymentId: payment._id, kind: 'PAYMENT' },
				{ $set: { fee: 1, status: 'PENDING' } }
			);
			await GatewayTransaction.deleteMany({ kind: 'REFUND' });

			const res = await syncGatewayTransactions();
			expect(res.success).toBe(true);
			expect(res.data.results).toEqual([
				expect.objectContaining({ gatewayCode: 'razorpay', status: 'SYNCED', payments: 1, refunds: 1 }),
			]);
			const row = await GatewayTransaction.findOne({ paymentId: payment._id, kind: 'PAYMENT' }).lean();
			expect(row).toMatchObject({
				status: 'CAPTURED',
				fee: mock.feeOf(300000).fee,
				amountRefunded: 50000,
				source: 'SYNC',
			});
			expect(await GatewayTransaction.countDocuments({ kind: 'REFUND', paymentId: payment._id })).toBe(1);
		});

		it('the sync reports a refund made in the Razorpay dashboard once, never one of its own or a reversal', async () => {
			const payment = await pay();
			await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 50000 });
			const [charge] = mock.paymentsOf(payment.gatewayRef);
			const refundRow = (id, receipt) => ({
				...[...mock.state.refunds.values()][0],
				id,
				amount: 1000,
				receipt,
				notes: {},
				payment_id: charge.id,
			});
			mock.state.refunds.set('rfnd_dashboard', refundRow('rfnd_dashboard', null));
			mock.state.refunds.set('rfnd_reversal', refundRow('rfnd_reversal', `void_${charge.id}`));

			for (let run = 0; run < 2; run++) {
				expect((await syncGatewayTransactions({ gatewayCodes: ['razorpay'] })).data.results[0]).toMatchObject({
					status: 'SYNCED',
					refunds: 3,
				});
			}
			const events = await PaymentEvent.find({ type: 'EXTERNAL_REFUND_DETECTED' }).lean();
			expect(events).toHaveLength(1);
			expect(events[0]).toMatchObject({
				paymentId: payment._id,
				data: { gatewayRefundRef: 'rfnd_dashboard', amount: 1000, currency: 'INR' },
			});
			// Told, not booked.
			expect(await Refund.countDocuments({ paymentId: payment._id })).toBe(1);
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ amountRefunded: 50000 });
		});

		it('after a sync the gateway records, the payments and the ledger agree', async () => {
			const captured = await pay();
			const authorized = await pay({ captureMode: 'manual' });
			await merchant().post(`/api/v1/payments/${captured._id}/refunds`).send({ amount: 10000 });

			const res = await syncGatewayTransactions({ gatewayCodes: ['razorpay'] });
			expect(res.data.results).toEqual([expect.objectContaining({ gatewayCode: 'razorpay', status: 'SYNCED' })]);

			const payment = await Payment.findById(captured._id).lean();
			const rows = await GatewayTransaction.find({ paymentId: captured._id }).lean();
			expect(rows).toHaveLength(2);
			expect(rows.find((row) => row.kind === 'PAYMENT')).toMatchObject({
				status: 'CAPTURED',
				amountCaptured: payment.amountCaptured,
				amountRefunded: payment.amountRefunded,
				fee: payment.fees.gatewayFee,
			});
			const refund = await Refund.findOne({ paymentId: captured._id }).lean();
			expect(rows.find((row) => row.kind === 'REFUND')).toMatchObject({
				status: 'PROCESSED',
				amount: 10000,
				refundId: refund._id,
			});
			expect(await GatewayTransaction.find({ paymentId: authorized._id }).lean()).toEqual([
				expect.objectContaining({ status: 'AUTHORIZED', amount: 300000 }),
			]);
			expect((await ledgerService.verifyBalances({})).data).toMatchObject({ consistent: true, balanced: true });
		});

		it('the hourly job picks up a fee Razorpay reports after the fact, and the settlement uses it', async () => {
			const payment = await pay();
			const [entity] = mock.paymentsOf(payment.gatewayRef);
			mock.state.payments.get(entity.id).fee += 50;

			await queue.schedule(JobNames.GATEWAY_TRANSACTIONS_SYNC, 60 * 60 * 1000);
			await queue.runUntilIdle({ names: [JobNames.GATEWAY_TRANSACTIONS_SYNC] });

			const fee = mock.feeOf(300000).fee + 50;
			expect(await GatewayTransaction.findOne({ paymentId: payment._id }).lean()).toMatchObject({
				fee,
				source: 'SYNC',
			});
			const res = await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: 'razorpay' });
			expect(res.body.data).toMatchObject({ feeAmount: fee, netAmount: 300000 - fee });
		});

		it('settlements are generated from the records Razorpay reported (amount, fee, refunds)', async () => {
			const first = await pay();
			await pay();
			await merchant().post(`/api/v1/payments/${first._id}/refunds`).send({ amount: 20000 });
			const res = await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: 'razorpay' });
			expect(res.status).toBe(201);
			const { fee } = mock.feeOf(300000);
			expect(res.body.data).toMatchObject({
				gatewayCode: 'razorpay',
				currency: 'INR',
				reference: expect.stringMatching(/^STL-RAZORPAY-\d{8}-\d{4}$/),
				paymentCount: 2,
				refundCount: 1,
				grossAmount: 600000,
				feeAmount: 2 * fee,
				refundAmount: 20000,
				netAmount: 600000 - 2 * fee - 20000,
				status: 'POSTED',
			});
		});

		it('a late charge PayFlow reversed settles to -fee: the fee is booked as a platform expense, not a receivable', async () => {
			const payment = await pay({ captureMode: 'manual' });
			const cancel = await merchant().post(`/api/v1/payments/${payment._id}/cancel`).send({ reason: 'x' });
			expect(cancel.body.data.status).toBe('CANCELLED');
			const [entity] = mock.paymentsOf(payment.gatewayRef);
			const raw = mock.state.payments.get(entity.id);
			const { fee, tax } = mock.feeOf(raw.amount);
			Object.assign(raw, { status: 'captured', captured: true, fee, tax }); // Razorpay captured it after all
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_POLL_STATUS] });
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_REVERSE_LATE_CHARGE] });
			expect(mock.payment(entity.id).amount_refunded).toBe(300000);
			await syncGatewayTransactions({ gatewayCodes: ['razorpay'] });

			const res = await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: 'razorpay' });
			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({
				grossAmount: 300000,
				feeAmount: fee,
				refundAmount: 300000,
				netAmount: -fee,
			});
			const receivable = await LedgerAccount.findOne({ code: 'gateway_receivable:razorpay:INR' }).lean();
			expect(receivable?.balance ?? 0).toBe(0);
			const expense = await LedgerAccount.findOne({ code: 'platform_expense:INR' }).lean();
			expect(expense).toMatchObject({ type: 'EXPENSE', balance: fee });
			const bank = await LedgerAccount.findOne({ code: 'platform_bank:INR' }).lean();
			expect(bank.balance).toBe(-fee);
		});
	});

	describe('money safety on late and slow Razorpay answers', () => {
		async function create(fields = {}) {
			const created = await merchant()
				.post('/api/v1/payments')
				.send({ ...CARD, ...fields });
			expect(created.status).toBe(200);
			return created.body.data;
		}

		async function runRefundPollOnLastAttempt() {
			const job = await Job.findOne({ name: JobNames.REFUND_POLL_STATUS }).lean();
			await Job.updateOne({ _id: job._id }, { $set: { attempts: job.maxAttempts - 1 } });
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.REFUND_POLL_STATUS] });
		}

		it('a refund Razorpay keeps pending is never failed by PayFlow: the reservation stays until Razorpay decides', async () => {
			const payment = await pay();
			mock.nextRefunds('pending');
			const res = await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 100000 });
			expect(res.body.data.status).toBe('PENDING');

			await runRefundPollOnLastAttempt();
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({ status: 'PENDING', failure: null });
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				amountRefundPending: 100000,
				amountRefunded: 0,
			});
			// The reservation still counts: the merchant cannot refund the same money again.
			const again = await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 250000 });
			expect(again.status).toBe(422);

			mock.settleRefund(res.body.data.gatewayRefundRef, 'processed');
			await refundService.pollRefundStatus(res.body.data.id, systemContext('test', 'test'));
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({ status: 'PROCESSED' });
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				amountRefundPending: 0,
				amountRefunded: 100000,
			});
			expect(await LedgerTransaction.countDocuments({ type: 'REFUND', paymentId: payment._id })).toBe(1);
		});

		it.each([
			['503 on every try', { status: 503, body: { error: { code: 'SERVER_ERROR', description: 'upstream' } } }],
			['a broken connection on every try', 'network'],
			['429 on every try', { status: 429, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'too many' } } }],
		])(
			'a refund Razorpay processed but answered with %s stays PENDING with its reservation (no double refund)',
			async (_label, fault) => {
				const payment = await pay();
				mock.failNext({ method: 'POST', path: /\/refund$/ }, fault, { applyFirst: true, times: 5 });
				const first = await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 100000 });
				expect(first.status).toBe(200);
				expect(first.body.data).toMatchObject({ status: 'PENDING', failure: null });
				expect(mock.state.refunds.size).toBe(1); // Razorpay has it
				expect(await Payment.findById(payment._id).lean()).toMatchObject({
					amountRefundPending: 100000,
					amountRefunded: 0,
				});

				// The answer is unknown, so the same money cannot be refunded a second time ...
				mock.clearFaults();
				const again = await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 250000 });
				expect(again.status).toBe(422);
				// ... and the poll books what Razorpay did, once.
				await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.REFUND_POLL_STATUS] });
				expect(await Refund.findById(first.body.data.id).lean()).toMatchObject({ status: 'PROCESSED' });
				expect(await Payment.findById(payment._id).lean()).toMatchObject({
					amountRefundPending: 0,
					amountRefunded: 100000,
				});
				expect(mock.state.refunds.size).toBe(1);
			}
		);

		it('a refund the poll re-sends after TRANSACTION_NOT_FOUND is not failed on an ambiguous answer', async () => {
			const payment = await pay();
			// The first call is lost before Razorpay saw it.
			mock.failNext({ method: 'POST', path: /\/refund$/ }, 'timeout', { times: 2 });
			const res = await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 60000 });
			expect(res.body.data.status).toBe('PENDING');
			expect(mock.state.refunds.size).toBe(0);
			// The poll re-sends it; Razorpay processes it but every answer is a 502.
			mock.failNext({ method: 'POST', path: /\/refund$/ }, { status: 502, body: {} }, { applyFirst: true, times: 5 });
			const job = await Job.findOne({ name: JobNames.REFUND_POLL_STATUS }).lean();
			await Job.updateOne({ _id: job._id }, { $set: { maxAttempts: 1 } });
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.REFUND_POLL_STATUS] });

			expect(mock.state.refunds.size).toBe(1);
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({ status: 'PENDING', failure: null });
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ amountRefundPending: 60000 });
		});

		it('the refund poll slows down instead of giving up: fast polls first, then hourly for days', () => {
			const { refundPollDelayMs, refundPollMaxAttempts } = refundService;
			const maxAttempts = refundPollMaxAttempts();
			expect(refundPollDelayMs(1)).toBe(config.payments.pendingPollMs);
			expect(refundPollDelayMs(20)).toBe(config.payments.pendingPollMs);
			expect(refundPollDelayMs(maxAttempts - 1)).toBe(60 * 60 * 1000);
			let total = 0;
			for (let attempt = 1; attempt < maxAttempts; attempt++) total += refundPollDelayMs(attempt);
			expect(total).toBeGreaterThanOrEqual(7 * 24 * 60 * 60 * 1000);
		});

		it('a refund.processed for a refund PayFlow holds as FAILED is recorded and flagged, not dropped as final', async () => {
			const payment = await pay();
			mock.nextRefunds('pending');
			const res = await merchant().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 100000 });
			// A refund failed by an earlier PayFlow version's poll timeout.
			await Refund.updateOne(
				{ _id: res.body.data.id },
				{ $set: { status: 'FAILED', failure: { code: 'GATEWAY_TIMEOUT', message: 'x', retryable: true } } }
			);
			await Payment.updateOne({ _id: payment._id }, { $set: { amountRefundPending: 0 } });

			mock.settleRefund(res.body.data.gatewayRefundRef, 'processed');
			const processed = await refundService.applyGatewayEvent({
				type: 'refund.processed',
				gatewayCode: 'razorpay',
				refundId: res.body.data.id,
				gatewayRefundRef: res.body.data.gatewayRefundRef,
			});
			expect(processed.data).toMatchObject({ applied: false, reason: 'GATEWAY_CONFLICT', refundId: res.body.data.id });
		});

		it('a capture answered from Razorpay state books what Razorpay captured, without a second capture', async () => {
			// Asking for a partial amount is refused before Razorpay is called (CAPTURE_AMOUNT_INVALID);
			// booking the gateway's amount over the requested one is covered with a partial-capture
			// gateway in src/modules/payment/payment.test.js.
			const payment = await pay({ captureMode: 'manual' });
			const [entity] = mock.paymentsOf(payment.gatewayRef);
			const raw = mock.state.payments.get(entity.id);
			const { fee, tax } = mock.feeOf(raw.amount);
			Object.assign(raw, { status: 'captured', captured: true, fee, tax }); // Razorpay captured in full on its own

			const res = await merchant().post(`/api/v1/payments/${payment._id}/capture`).send({});
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ status: 'CAPTURED', amountCaptured: 300000 });
			const capture = await LedgerTransaction.findOne({ type: 'PAYMENT_CAPTURE', paymentId: payment._id }).lean();
			expect(capture.lines.map((line) => line.amount)).toEqual([300000, 300000]);
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(0);
		});

		it('pending expiry never fails a payment the customer authorized (status read lost, void finds it)', async () => {
			const payment = await create();
			mock.customerPays(payment.gatewayRef, { outcome: 'authorized' });
			await Payment.collection.updateOne({ _id: payment.id }, { $set: { createdAt: new Date(Date.now() - 3600000) } });
			mock.failNext({ method: 'GET', path: /\/orders\/[^/]+\/payments$/ }, 'timeout', { times: 2 });

			const out = await asyncResolution.pollPendingPayment(payment.id, systemContext('test', 'test'));
			expect(out.status).not.toBe('FAILED');
			const current = await Payment.findById(payment.id).lean();
			expect(current.status).toBe('AUTHORIZED');
			expect(current.failure).toBeNull();
		});

		it('pending expiry waits while the customer is still paying at Razorpay', async () => {
			const payment = await create();
			const { payment: started } = mock.customerPays(payment.gatewayRef, { outcome: 'authorized' });
			mock.state.payments.get(started.id).status = 'created'; // OTP / UPI step not finished yet
			await Payment.collection.updateOne(
				{ _id: payment.id },
				{ $set: { createdAt: new Date(Date.now() - config.payments.pendingMaxAgeMs - 1000) } }
			);
			const out = await asyncResolution.pollPendingPayment(payment.id, systemContext('test', 'test'));
			expect(out).toEqual({ resolved: false, status: 'PENDING' });
			expect((await Payment.findById(payment.id).lean()).status).toBe('PENDING');
		});

		it('the payment poll job lasts as long as a customer may still be paying (no DEAD job before expiry)', async () => {
			const payment = await create();
			const job = await Job.findOne({ name: JobNames.PAYMENT_POLL_STATUS, 'payload.paymentId': payment.id }).lean();
			const { pendingMaxAgeMs, pendingPollMs } = config.payments;
			// Every poll that finds the customer still paying counts as an attempt; the payment may wait
			// up to twice pendingMaxAgeMs in that state (IN_PROGRESS_MAX_AGE_FACTOR).
			expect(job.maxAttempts * pendingPollMs).toBeGreaterThanOrEqual(2 * pendingMaxAgeMs);
		});

		it('a late capture on a failed payment is reversed by the status job', async () => {
			const payment = await create({ captureMode: 'auto' });
			await Payment.collection.updateOne(
				{ _id: payment.id },
				{ $set: { createdAt: new Date(Date.now() - config.payments.pendingMaxAgeMs - 1000) } }
			);
			await asyncResolution.pollPendingPayment(payment.id, systemContext('test', 'test'));
			expect((await Payment.findById(payment.id).lean()).status).toBe('FAILED');

			const { payment: entity } = mock.customerPays(payment.gatewayRef, { outcome: 'authorized' });
			// Razorpay auto-captures the authorization later: that capture is reversed too.
			const raw = mock.state.payments.get(entity.id);
			Object.assign(raw, { status: 'captured', captured: true, ...mock.feeOf(raw.amount) });
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_POLL_STATUS] });
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_REVERSE_LATE_CHARGE] });
			expect(mock.payment(entity.id).amount_refunded).toBe(300000);
		});

		it('a sync of a cancelled payment Razorpay captured queues its reversal; the money goes back once', async () => {
			const payment = await pay({ captureMode: 'manual' });
			await merchant().post(`/api/v1/payments/${payment._id}/cancel`).send({});
			const [entity] = mock.paymentsOf(payment.gatewayRef);
			const raw = mock.state.payments.get(entity.id);
			Object.assign(raw, { status: 'captured', captured: true, ...mock.feeOf(raw.amount) });
			const sync = () => asUser(superAdmin).post(`/core/payments/${payment._id}/sync`).send();

			for (let round = 0; round < 2; round++) {
				const res = await sync();
				expect(res.status).toBe(200);
				expect(res.body.data.status).toBe('CANCELLED');
				expect(res.body.message).toContain('Its reversal is queued');
			}
			expect(await Job.countDocuments({ name: JobNames.PAYMENT_REVERSE_LATE_CHARGE })).toBe(1);
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_REVERSE_LATE_CHARGE] });
			expect(mock.payment(entity.id).amount_refunded).toBe(300000);

			await sync();
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_REVERSE_LATE_CHARGE] });
			expect(mock.callsTo('POST', /\/refund$/)).toHaveLength(1);
			expect(await LedgerTransaction.countDocuments({ paymentId: payment._id, type: 'PAYMENT_CAPTURE' })).toBe(0);
		});

		it("the merchant's account stays until the reversal of a late charge is done", async () => {
			const payment = await pay({ captureMode: 'manual' });
			await merchant().post(`/api/v1/payments/${payment._id}/cancel`).send({});
			const [entity] = mock.paymentsOf(payment.gatewayRef);
			const raw = mock.state.payments.get(entity.id);
			Object.assign(raw, { status: 'captured', captured: true, ...mock.feeOf(raw.amount) });
			await asUser(superAdmin).post(`/core/payments/${payment._id}/sync`).send().expect(200);

			const removeAccount = () =>
				asUser(superAdmin).put(`/core/merchants/${team.merchant._id}/acquirers`).send({ acquirers: [] });
			const refused = await removeAccount();
			expect(refused.status).toBe(409);
			expect(refused.body.error).toMatchObject({ code: 'ACQUIRER_ACCOUNT_IN_USE', details: { openCharges: 1 } });
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_REVERSE_LATE_CHARGE] });
			expect(mock.payment(entity.id).amount_refunded).toBe(300000);
			await removeAccount().expect(200);
		});

		it('a completion posted after the link expired is still confirmed by the Razorpay signature', async () => {
			const payment = await create({ captureMode: 'manual' });
			const token = new URL(payment.nextAction.url).searchParams.get('token');
			const { checkout } = mock.customerPays(payment.gatewayRef, { outcome: 'authorized' });
			const complete = (fields) => api().post(`/checkout/${payment.id}/complete`).type('form').send(fields);
			const realNow = Date.now;
			Date.now = () => realNow() + (config.checkout.tokenTtlSec + 5) * 1000;
			let forged;
			let done;
			try {
				// An expired link proves nothing by itself: the Razorpay signature still decides.
				forged = await complete({ token, ...checkout, razorpay_signature: '0'.repeat(64) });
				done = await complete({ token, ...checkout });
			} finally {
				Date.now = realNow;
			}
			expect(forged.status).toBe(400);
			expect(done.status).toBe(303);
			expect((await Payment.findById(payment.id).lean()).status).toBe('AUTHORIZED');
			// A link that is not PayFlow's is refused as before.
			expect((await complete({ token: `1.${'0'.repeat(64)}`, ...checkout })).status).toBe(401);
		});

		it('a busy payment lock on the checkout completion shows the customer a page, never JSON', async () => {
			jest.replaceProperty(config.payments, 'lockWaitMs', 50);
			const payment = await create();
			const token = new URL(payment.nextAction.url).searchParams.get('token');
			const { checkout } = mock.customerPays(payment.gatewayRef, { outcome: 'authorized' });
			const lock = await lockManager.acquire(lockKey.payment(payment.id), { ttlMs: 20000 });
			try {
				const done = await api()
					.post(`/checkout/${payment.id}/complete`)
					.type('form')
					.send({ token, ...checkout });
				expect(done.status).toBe(202);
				expect(done.headers['content-type']).toMatch(/text\/html/);

				const cancelled = await api().post(`/checkout/${payment.id}/cancel`).type('form').send({ token });
				expect(cancelled.status).toBe(202);
				expect(cancelled.headers['content-type']).toMatch(/text\/html/);
			} finally {
				await lockManager.release(lock);
			}
		});
	});
});
