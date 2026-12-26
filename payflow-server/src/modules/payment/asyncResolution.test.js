const fc = require('fast-check');

const asyncResolution = require('./asyncResolution.js');
const IGatewayClient = require('./gateways/IGatewayClient.js');
const stateMachine = require('./stateMachine.js');
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	clearTestDb,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	installFakeGateways,
	restoreGateways,
	useTestDb,
} = require('../../../tests/helpers');
const config = require('../../config.js');
const Job = require('../../database/models/job.js');
const Payment = require('../../database/models/payment.js');
const PaymentAttempt = require('../../database/models/paymentAttempt.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const { queue } = require('../../shared/queue/index.js');
const { systemContext } = require('../../shared/utils/context.js');
const { ok } = require('../../shared/utils/serviceResult.js');
const { JobNames } = require('../../types/jobNames.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');
const ledgerService = require('../ledger/service.js');
const routingService = require('../routing/service.js');
const webhookService = require('../webhook/service.js');

// Loading the app registers every job handler with the queue (src/shared/queue/RegisterJobs.js).
require('../../app.js');

const ctx = systemContext('test', 'test');

async function addAttempt(payment, fields) {
	return (
		await PaymentAttempt.create({
			paymentId: payment._id,
			merchantId: payment.merchantId,
			gatewayCode: 'sim_bravo',
			sequence: 1,
			amount: payment.amount,
			currency: payment.currency,
			method: payment.method,
			...fields,
		})
	).toObject();
}

describe('payment state machine and asynchronous resolution', () => {
	useTestDb('payment_async');
	beforeAll(() => registerSimulatedGateways());
	let team;
	let gateways;
	let mocks;

	beforeEach(async () => {
		await clearTestDb();
		team = await createMerchantWithTeam();
		await createGateways();
		gateways = installFakeGateways();
		mocks = {
			postCapture: jest.spyOn(ledgerService, 'postCapture').mockResolvedValue(ok({ capture: {}, fee: null })),
			dispatch: jest
				.spyOn(webhookService, 'dispatchEvent')
				.mockResolvedValue(ok({ eventId: 'evt_x', deliveryIds: [] })),
			report: jest.spyOn(routingService, 'reportOutcome').mockResolvedValue(ok({})),
		};
	});

	afterAll(() => restoreGateways());

	describe('stateMachine.transition', () => {
		it('rejects a transition the state machine does not allow and writes nothing', async () => {
			const payment = await createPayment(team.merchant._id, { status: PaymentStatus.FAILED });
			await expect(
				stateMachine.transition(
					payment,
					{ to: PaymentStatus.CAPTURED, event: { type: StepStatus.PAYMENT_CAPTURED } },
					ctx
				)
			).rejects.toMatchObject({ statusCode: 409, code: 'INVALID_PAYMENT_STATE' });
			expect(await PaymentEvent.countDocuments()).toBe(0);
		});

		it('uses optimistic concurrency: a stale read changes nothing', async () => {
			const payment = await createPayment(team.merchant._id, { status: PaymentStatus.AUTHORIZED });
			await Payment.updateOne({ _id: payment._id }, { $inc: { version: 1 } });

			const result = await stateMachine.transition(
				payment,
				{ to: PaymentStatus.CANCELLED, event: { type: StepStatus.PAYMENT_CANCELLED } },
				ctx
			);
			expect(result).toBeNull();
			expect((await Payment.findById(payment._id).lean()).status).toBe('AUTHORIZED');
			expect(await PaymentEvent.countDocuments()).toBe(0);
		});

		it('rolls the status change back when the ledger posting fails', async () => {
			const payment = await createPayment(team.merchant._id, { status: PaymentStatus.AUTHORIZED });
			mocks.postCapture.mockRejectedValue(new Error('ledger down'));
			await expect(
				stateMachine.transition(
					payment,
					{
						to: PaymentStatus.CAPTURED,
						set: { amountCaptured: payment.amount },
						capture: { gatewayFee: 0, platformFee: 0 },
						event: { type: StepStatus.PAYMENT_CAPTURED },
						webhook: { type: 'payment.captured' },
					},
					ctx
				)
			).rejects.toThrow('ledger down');
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ status: 'AUTHORIZED', amountCaptured: 0 });
			expect(await PaymentEvent.countDocuments()).toBe(0);
			expect(mocks.dispatch).not.toHaveBeenCalled();
		});

		it('computes capture fees that never exceed the captured amount (property)', () => {
			fc.assert(
				fc.property(
					fc.integer({ min: 1, max: 100000000000 }),
					fc.option(fc.integer({ min: 0, max: 100000000000 }), { nil: null }),
					fc.integer({ min: 0, max: 10000 }),
					fc.integer({ min: 0, max: 1000000 }),
					(amount, gatewayFee, platformFeeBps, platformFeeFixed) => {
						const fees = stateMachine.computeCaptureFees(amount, gatewayFee, { platformFeeBps, platformFeeFixed });
						for (const value of Object.values(fees)) expect(Number.isSafeInteger(value) && value >= 0).toBe(true);
						expect(fees.totalFee).toBe(fees.gatewayFee + fees.platformFee);
						expect(fees.totalFee).toBeLessThanOrEqual(amount);
					}
				)
			);
		});
	});

	describe('payment.resolve_timeout', () => {
		it('voids a late success on a gateway the payment moved away from (no double charge)', async () => {
			const payment = await createPayment(team.merchant._id, { gatewayCode: 'sim_alpha', gatewayRef: 'fake_winner' });
			const attempt = await addAttempt(payment, { status: 'TIMEOUT' });
			await asyncResolution.enqueueAttemptResolution(payment._id, attempt._id, { delayMs: 0 });
			gateways.sim_bravo.script('fetchStatus', {
				outcome: 'SUCCESS',
				gatewayStatus: 'CAPTURED',
				gatewayRef: 'fake_late',
				amount: 500000,
				fee: 10000,
			});

			await queue.runUntilIdle({ names: ['payment.resolve_timeout'] });

			expect(gateways.sim_bravo.calls.fetchStatus[0]).toEqual({ attemptId: attempt._id });
			expect(gateways.sim_bravo.calls.voidPayment[0]).toMatchObject({ gatewayRef: 'fake_late' });
			expect(await PaymentAttempt.findById(attempt._id).lean()).toMatchObject({
				resolution: 'VOIDED',
				gatewayRef: 'fake_late',
			});
			// The payment the merchant was told about is untouched.
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				status: 'CAPTURED',
				gatewayCode: 'sim_alpha',
			});
			const resolved = await PaymentEvent.findOne({ type: StepStatus.TIMEOUT_RESOLVED }).lean();
			expect(resolved.data).toEqual({ attemptId: attempt._id, gatewayCode: 'sim_bravo', resolution: 'VOIDED' });
		});

		it('records FAILED when the gateway never saw the attempt, and is idempotent', async () => {
			const payment = await createPayment(team.merchant._id, { status: PaymentStatus.FAILED });
			const attempt = await addAttempt(payment, { status: 'TIMEOUT' });
			gateways.sim_bravo.script('fetchStatus', {
				outcome: 'FAILED',
				error: { code: 'TRANSACTION_NOT_FOUND', message: 'unknown' },
			});

			const first = await asyncResolution.resolveTimedOutAttempt(payment._id, attempt._id, ctx);
			const second = await asyncResolution.resolveTimedOutAttempt(payment._id, attempt._id, ctx);
			expect(first).toEqual({ resolved: true, resolution: 'FAILED' });
			expect(second).toEqual({ resolved: true, resolution: 'FAILED' });
			expect(gateways.sim_bravo.calls.fetchStatus).toHaveLength(1);
			expect(gateways.sim_bravo.calls.voidPayment).toHaveLength(0);
		});

		it('retries while the gateway cannot answer', async () => {
			const payment = await createPayment(team.merchant._id, { status: PaymentStatus.FAILED });
			const attempt = await addAttempt(payment, { status: 'TIMEOUT' });
			gateways.sim_bravo.script('fetchStatus', { outcome: 'TIMEOUT' });
			const { jobId } = await asyncResolution.enqueueAttemptResolution(payment._id, attempt._id, { delayMs: 0 });

			await queue.runUntilIdle({ names: ['payment.resolve_timeout'] });
			const job = await Job.findById(jobId).lean();
			expect(job).toMatchObject({ status: 'QUEUED', attempts: 1 });
			expect((await PaymentAttempt.findById(attempt._id).lean()).resolution).toBeNull();
		});
	});

	describe('payment.poll_status and pending expiry', () => {
		it('keeps polling while the gateway says PENDING', async () => {
			const payment = await createPayment(team.merchant._id, { status: PaymentStatus.PENDING, gatewayRef: 'fake_p' });
			gateways.sim_bravo.script('fetchStatus', {
				outcome: 'PENDING',
				gatewayStatus: 'PENDING',
				gatewayRef: 'fake_p',
			});
			const { jobId } = await asyncResolution.enqueuePendingPoll(payment._id);

			await queue.runUntilIdle({ ignoreRunAt: true, maxJobs: 1, names: ['payment.poll_status'] }).catch(() => 0);
			const job = await Job.findById(jobId).lean();
			expect(job.status).toBe('QUEUED');
			expect(new Date(job.runAt).getTime()).toBeGreaterThan(Date.now() - 1000);
			expect((await Payment.findById(payment._id).lean()).status).toBe('PENDING');
		});

		it('expires a payment that stayed pending too long: voided at the gateway, then FAILED', async () => {
			const old = new Date(Date.now() - config.payments.pendingMaxAgeMs - 1000);
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.PENDING,
				gatewayRef: 'fake_old',
				createdAt: old,
				acquirerCode: 'created',
				statusCode: 'PENDING',
				statusMessage: 'Waiting for the customer.',
				supplierMessage: 'Order created',
			});
			await Payment.collection.updateOne({ _id: payment._id }, { $set: { createdAt: old } });
			await addAttempt(payment, { status: 'PENDING', gatewayRef: 'fake_old' });
			gateways.sim_bravo.script('fetchStatus', {
				outcome: 'PENDING',
				gatewayStatus: 'PENDING',
				gatewayRef: 'fake_old',
			});

			const outcome = await asyncResolution.pollPendingPayment(payment._id, ctx);

			expect(outcome).toEqual({ resolved: true, status: 'FAILED' });
			expect(gateways.sim_bravo.calls.voidPayment[0]).toMatchObject({ gatewayRef: 'fake_old' });
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				status: 'FAILED',
				failure: { code: 'PENDING_EXPIRED' },
				// The last answer (still pending) no longer describes the payment.
				acquirerCode: null,
				statusCode: null,
				statusMessage: null,
				supplierMessage: null,
			});
			expect(mocks.dispatch.mock.calls[0][0].data.payment).toMatchObject({ statusCode: null, statusMessage: null });
			expect((await PaymentAttempt.findOne({ paymentId: payment._id }).lean()).resolution).toBe('VOIDED');
			expect(mocks.dispatch.mock.calls.map(([input]) => input.type)).toEqual(['payment.failed']);
		});

		describe('with the acquirer entry session timeout copied onto the payment', () => {
			const MINUTE = 60 * 1000;
			const pendingWith = async (sessionTimeoutSec, ageMs, gatewayRef) => {
				const createdAt = new Date(Date.now() - ageMs);
				const maxAgeMs = sessionTimeoutSec ? sessionTimeoutSec * 1000 : config.payments.pendingMaxAgeMs;
				const payment = await createPayment(team.merchant._id, { status: PaymentStatus.PENDING, gatewayRef });
				await Payment.collection.updateOne(
					{ _id: payment._id },
					{
						$set: {
							createdAt,
							sessionTimeoutSec,
							pendingExpiresAt: new Date(createdAt.getTime() + maxAgeMs),
						},
					}
				);
				await addAttempt(payment, { status: 'PENDING', gatewayRef });
				return payment;
			};
			const stillPending = (gatewayRef, raw) => ({
				outcome: 'PENDING',
				gatewayStatus: 'PENDING',
				gatewayRef,
				...(raw ? { raw } : {}),
			});

			it('expires at a short (2 min) timeout, well before the global default', async () => {
				const young = await pendingWith(120, 1 * MINUTE, 'fake_short_young');
				const old = await pendingWith(120, 2 * MINUTE + 1000, 'fake_short_old');
				gateways.sim_bravo.script('fetchStatus', stillPending('fake_short_young'), stillPending('fake_short_old'));

				expect(await asyncResolution.pollPendingPayment(young._id, ctx)).toEqual({
					resolved: false,
					status: 'PENDING',
				});
				expect(await asyncResolution.pollPendingPayment(old._id, ctx)).toEqual({ resolved: true, status: 'FAILED' });
				expect(gateways.sim_bravo.calls.voidPayment.map((call) => call.gatewayRef)).toEqual(['fake_short_old']);
				const failed = await Payment.findById(old._id).lean();
				expect(failed.failure).toMatchObject({ code: 'PENDING_EXPIRED' });
				expect(failed.failure.message).toBe(
					"The payment was still pending on sim_bravo after the 2-minute session timeout of the merchant's acquirer entry"
				);
				const event = await PaymentEvent.findOne({ paymentId: old._id, type: StepStatus.PENDING_EXPIRED }).lean();
				expect(event.data).toMatchObject({
					errorCode: 'PENDING_EXPIRED',
					timeoutSource: 'ACQUIRER',
					sessionTimeoutSec: 120,
					maxAgeMs: 120000,
					customerStillPaying: false,
				});
			});

			it('waits for a long (60 min) timeout past the global default, then expires', async () => {
				const payment = await pendingWith(3600, 20 * MINUTE, 'fake_long');
				gateways.sim_bravo.script('fetchStatus', stillPending('fake_long'), stillPending('fake_long'));

				expect(await asyncResolution.pollPendingPayment(payment._id, ctx)).toEqual({
					resolved: false,
					status: 'PENDING',
				});
				expect(gateways.sim_bravo.calls.voidPayment).toHaveLength(0);

				await Payment.collection.updateOne(
					{ _id: payment._id },
					{ $set: { createdAt: new Date(Date.now() - 61 * MINUTE) } }
				);
				expect(await asyncResolution.pollPendingPayment(payment._id, ctx)).toEqual({
					resolved: true,
					status: 'FAILED',
				});
				const failed = await Payment.findById(payment._id).lean();
				expect(failed.failure.message).toContain('60-minute session timeout');
			});

			it('keeps the still-paying x2 rule with a custom timeout', async () => {
				const payment = await pendingWith(120, 3 * MINUTE, 'fake_paying');
				gateways.sim_bravo.script('fetchStatus', stillPending('fake_paying', { inProgress: true }));
				// 3 min > 2 min, but < 2 x 2 min while the customer is still paying.
				expect(await asyncResolution.pollPendingPayment(payment._id, ctx)).toEqual({
					resolved: false,
					status: 'PENDING',
				});
				expect(gateways.sim_bravo.calls.voidPayment).toHaveLength(0);

				await Payment.collection.updateOne(
					{ _id: payment._id },
					{ $set: { createdAt: new Date(Date.now() - 4 * MINUTE - 1000) } }
				);
				gateways.sim_bravo.script('fetchStatus', stillPending('fake_paying', { inProgress: true }));
				expect(await asyncResolution.pollPendingPayment(payment._id, ctx)).toEqual({
					resolved: true,
					status: 'FAILED',
				});
				const event = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.PENDING_EXPIRED }).lean();
				expect(event.data).toMatchObject({ maxAgeMs: 240000, customerStillPaying: true, sessionTimeoutSec: 120 });
				expect(event.message).toContain('doubled while the customer was still paying');
			});

			it('the default (null) states PayFlow default in the failure', async () => {
				const payment = await pendingWith(null, config.payments.pendingMaxAgeMs + 1000, 'fake_default');
				gateways.sim_bravo.script('fetchStatus', stillPending('fake_default'));
				expect(await asyncResolution.pollPendingPayment(payment._id, ctx)).toEqual({
					resolved: true,
					status: 'FAILED',
				});
				const event = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.PENDING_EXPIRED }).lean();
				expect(event.data).toMatchObject({
					timeoutSource: 'DEFAULT',
					sessionTimeoutSec: null,
					maxAgeMs: config.payments.pendingMaxAgeMs,
				});
				expect(event.message).toContain("PayFlow's default");
			});

			it('enqueuePendingPoll sizes the poll budget from the max age it is given', async () => {
				const { jobId } = await asyncResolution.enqueuePendingPoll('pay_budget', { maxAgeMs: 120000 });
				const job = await Job.findById(jobId).lean();
				expect(job.maxAttempts).toBe(Math.ceil((2 * 120000) / config.payments.pendingPollMs) + 5);
			});
		});
	});

	describe('payment.sweep_authorized', () => {
		const RELEASED = {
			outcome: 'FAILED',
			gatewayStatus: 'VOIDED',
			retryable: false,
			error: { code: 'INVALID_STATE', message: 'released without a capture' },
		};
		const aged = async (overrides = {}) => {
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.AUTHORIZED,
				captureMode: 'manual',
				...overrides,
			});
			const old = new Date(Date.now() - config.payments.authorizedCheckAfterMs - 1000);
			await Payment.collection.updateOne({ _id: payment._id }, { $set: { authorizedAt: old } });
			return Payment.findById(payment._id).lean();
		};

		it('cancels an old AUTHORIZED payment whose authorization the gateway released; nothing is booked', async () => {
			const released = await aged();
			const held = await aged();
			const fresh = await createPayment(team.merchant._id, { status: PaymentStatus.AUTHORIZED, captureMode: 'manual' });
			gateways.sim_bravo.script('fetchStatus', RELEASED, { outcome: 'SUCCESS', gatewayStatus: 'AUTHORIZED' });

			const summary = await asyncResolution.sweepAuthorizedPayments(ctx);

			expect(summary).toMatchObject({ examined: 2, cancelled: 1, errors: 0 });
			expect(gateways.sim_bravo.calls.fetchStatus.map((call) => call.gatewayRef)).toEqual([
				released.gatewayRef,
				held.gatewayRef,
			]);
			const cancelled = await Payment.findById(released._id).lean();
			expect(cancelled).toMatchObject({ status: 'CANCELLED', amountCaptured: 0 });
			expect(cancelled.cancelledAt).toBeTruthy();
			const event = await PaymentEvent.findOne({ paymentId: released._id, type: StepStatus.PAYMENT_CANCELLED }).lean();
			expect(event).toMatchObject({
				fromStatus: 'AUTHORIZED',
				toStatus: 'CANCELLED',
				data: { reason: 'AUTHORIZATION_RELEASED', gatewayStatus: 'VOIDED' },
			});
			expect(mocks.postCapture).not.toHaveBeenCalled();
			expect(mocks.dispatch.mock.calls.map(([input]) => [input.type, input.paymentId])).toEqual([
				['payment.cancelled', released._id],
			]);

			const stillHeld = await Payment.findById(held._id).lean();
			expect(stillHeld.status).toBe('AUTHORIZED');
			expect(stillHeld.authorizationCheckedAt).toBeTruthy();
			expect((await Payment.findById(fresh._id).lean()).status).toBe('AUTHORIZED');

			// A payment checked a moment ago waits for authorizedRecheckMs before it is asked again.
			const again = await asyncResolution.sweepAuthorizedPayments(ctx);
			expect(again).toMatchObject({ examined: 0, cancelled: 0 });
			expect(gateways.sim_bravo.calls.fetchStatus).toHaveLength(2);
		});

		const CAPTURED = { outcome: 'SUCCESS', gatewayStatus: 'CAPTURED' };

		it('books a capture made at the acquirer once, with its fee and one webhook', async () => {
			const payment = await aged();
			gateways.sim_bravo.script('fetchStatus', { ...CAPTURED, amount: 500000, fee: 9000 });

			expect(await asyncResolution.sweepAuthorizedPayments(ctx)).toEqual({
				examined: 1,
				captured: 1,
				cancelled: 0,
				errors: 0,
			});
			await asyncResolution.sweepAuthorizedPayments(ctx);

			const booked = await Payment.findById(payment._id).lean();
			expect(booked).toMatchObject({ status: 'CAPTURED', amountCaptured: 500000, fees: { gatewayFee: 9000 } });
			expect(mocks.postCapture).toHaveBeenCalledTimes(1);
			expect(mocks.postCapture.mock.calls[0][0]).toMatchObject({ amount: 500000, gatewayFee: 9000 });
			expect(mocks.dispatch.mock.calls.map(([input]) => input.type)).toEqual(['payment.captured']);
			const event = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.PAYMENT_CAPTURED }).lean();
			expect(event).toMatchObject({ fromStatus: 'AUTHORIZED', message: 'Payment captured on sim_bravo' });
			expect(event.data).not.toHaveProperty('reportedAmount');
			expect(gateways.sim_bravo.calls.fetchStatus).toHaveLength(1);
		});

		it.each([
			['part of the authorization is booked as that part', 200000, 200000],
			['more than authorized is never booked', 700000, 500000],
			['a missing amount books the authorized amount', null, 500000],
		])('a capture of another amount is flagged: %s', async (_title, reported, bookedAmount) => {
			const payment = await aged();
			gateways.sim_bravo.script('fetchStatus', { ...CAPTURED, amount: reported });

			expect(await asyncResolution.sweepAuthorizedPayments(ctx)).toMatchObject({ captured: 1, errors: 0 });

			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				status: 'CAPTURED',
				amountAuthorized: 500000,
				amountCaptured: bookedAmount,
			});
			expect(mocks.postCapture.mock.calls.map(([input]) => input.amount)).toEqual([bookedAmount]);
			const event = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.PAYMENT_CAPTURED }).lean();
			expect(event.message).toContain('the reported amount is not the authorized amount');
			expect(event.data).toMatchObject({
				amount: bookedAmount,
				reportedAmount: reported,
				amountAuthorized: 500000,
			});
		});

		it('leaves the payment alone when the gateway cannot answer', async () => {
			const unknown = await aged();
			gateways.sim_bravo.script('fetchStatus', { outcome: 'TIMEOUT' });
			const summary = await asyncResolution.sweepAuthorizedPayments(ctx);
			expect(summary).toMatchObject({ examined: 1, cancelled: 0 });
			expect((await Payment.findById(unknown._id).lean()).status).toBe('AUTHORIZED');
			expect(mocks.dispatch).not.toHaveBeenCalled();
		});

		it('runs as the recurring job payment.sweep_authorized', async () => {
			const released = await aged();
			gateways.sim_bravo.script('fetchStatus', RELEASED);
			await queue.enqueue(JobNames.PAYMENT_SWEEP_AUTHORIZED, {});
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_SWEEP_AUTHORIZED] });
			expect((await Payment.findById(released._id).lean()).status).toBe('CANCELLED');
			const job = await Job.findOne({ name: JobNames.PAYMENT_SWEEP_AUTHORIZED }).lean();
			expect(job).toMatchObject({ status: 'COMPLETED', result: { cancelled: 1 } });
		});
	});

	describe('payment.sweep_stuck', () => {
		it('fails a payment abandoned in CREATED after resolving its unanswered attempt', async () => {
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.CREATED,
				gatewayCode: null,
				gatewayRef: null,
				attemptCount: 1,
			});
			const stale = new Date(Date.now() - config.payments.stuckAfterMs - 1000);
			await Payment.collection.updateOne({ _id: payment._id }, { $set: { updatedAt: stale } });
			const attempt = await addAttempt(payment, { status: 'INITIATED' });
			gateways.sim_bravo.script('fetchStatus', {
				outcome: 'SUCCESS',
				gatewayStatus: 'AUTHORIZED',
				gatewayRef: 'fake_orphan',
				amount: 500000,
			});
			const fresh = await createPayment(team.merchant._id, { status: PaymentStatus.CREATED, gatewayCode: null });

			const summary = await asyncResolution.sweepStuckPayments(ctx);

			expect(summary).toMatchObject({ examined: 1, failedCreated: 1, errors: 0 });
			expect(gateways.sim_bravo.calls.voidPayment[0]).toMatchObject({ gatewayRef: 'fake_orphan' });
			expect((await PaymentAttempt.findById(attempt._id).lean()).resolution).toBe('VOIDED');
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				status: 'FAILED',
				failure: { code: 'ALL_GATEWAYS_FAILED', gatewayCode: 'sim_bravo' },
			});
			expect((await Payment.findById(fresh._id).lean()).status).toBe('CREATED');
		});

		it('selects PENDING payments by their own pendingExpiresAt, and legacy ones by the updatedAt rule', async () => {
			const MINUTE = 60 * 1000;
			const pending = async (gatewayRef, set) => {
				const payment = await createPayment(team.merchant._id, { status: PaymentStatus.PENDING, gatewayRef });
				await Payment.collection.updateOne({ _id: payment._id }, { $set: set });
				return payment;
			};
			const now = Date.now();
			// Past its own 2-minute expiry (+ the 60 s grace), although updated a moment ago.
			await pending('fake_sw_expired', {
				createdAt: new Date(now - 4 * MINUTE),
				sessionTimeoutSec: 120,
				pendingExpiresAt: new Date(now - 2 * MINUTE),
				updatedAt: new Date(now),
			});
			// A 60-minute timeout not reached yet, although not updated for longer than the global rule.
			await pending('fake_sw_long', {
				createdAt: new Date(now - 30 * MINUTE),
				sessionTimeoutSec: 3600,
				pendingExpiresAt: new Date(now + 30 * MINUTE),
				updatedAt: new Date(now - 30 * MINUTE),
			});
			// Inside the grace period of its expiry.
			await pending('fake_sw_grace', {
				createdAt: new Date(now - 2 * MINUTE - 30000),
				sessionTimeoutSec: 120,
				pendingExpiresAt: new Date(now - 30000),
				updatedAt: new Date(now),
			});
			// Made before pendingExpiresAt existed: the former updatedAt rule.
			const legacyAge = config.payments.pendingMaxAgeMs + 2 * MINUTE;
			await pending('fake_sw_legacy', {
				createdAt: new Date(now - legacyAge),
				updatedAt: new Date(now - legacyAge),
			});
			await pending('fake_sw_legacy_fresh', { createdAt: new Date(now), updatedAt: new Date(now) });
			gateways.sim_bravo.script(
				'fetchStatus',
				{ outcome: 'PENDING', gatewayStatus: 'PENDING' },
				{ outcome: 'PENDING', gatewayStatus: 'PENDING' }
			);

			const summary = await asyncResolution.sweepStuckPayments(ctx);

			expect(summary).toMatchObject({ examined: 2, resolvedPending: 2, errors: 0 });
			expect(gateways.sim_bravo.calls.fetchStatus.map((call) => call.gatewayRef)).toEqual([
				'fake_sw_expired',
				'fake_sw_legacy',
			]);
			const statuses = await Payment.find({}, { gatewayRef: 1, status: 1 }).lean();
			expect(Object.fromEntries(statuses.map((item) => [item.gatewayRef, item.status]))).toEqual({
				fake_sw_expired: 'FAILED',
				fake_sw_long: 'PENDING',
				fake_sw_grace: 'PENDING',
				fake_sw_legacy: 'FAILED',
				fake_sw_legacy_fresh: 'PENDING',
			});
		});

		it.each([
			['past pendingExpiresAt', (old) => ({ pendingExpiresAt: old })],
			['made before pendingExpiresAt existed', () => ({ pendingExpiresAt: null })],
		])('more unresolvable payments than one batch never keep the others out (%s)', async (_title, timing) => {
			const old = new Date(Date.now() - config.payments.pendingMaxAgeMs - 10 * 60 * 1000);
			const total = 103;
			await Payment.insertMany(
				Array.from({ length: total }, (_, index) => ({
					merchantId: team.merchant._id,
					amount: 500000,
					currency: 'INR',
					method: 'card',
					status: PaymentStatus.PENDING,
					gatewayCode: 'sim_bravo',
					gatewayRef: `fake_rot_${index}`,
					createdBy: { type: 'system', id: 'test' },
				}))
			);
			await Payment.collection.updateMany({}, { $set: { createdAt: old, updatedAt: old, ...timing(old) } });
			const fetchStatus = jest.spyOn(gateways.sim_bravo, 'fetchStatus').mockRejectedValue(new Error('no answer'));
			jest.spyOn(gateways.sim_bravo, 'voidPayment').mockRejectedValue(new Error('no answer'));

			await asyncResolution.sweepStuckPayments(ctx);
			expect(await Payment.countDocuments({ pendingCheckedAt: { $ne: null } })).toBe(100);
			await asyncResolution.sweepStuckPayments(ctx);

			const asked = new Set(fetchStatus.mock.calls.map(([, request]) => request.gatewayRef));
			expect(asked.size).toBe(total);
			// The check is no change of the payment: neither its version nor updatedAt moves.
			expect(await Payment.countDocuments({ status: 'PENDING', version: 0, updatedAt: old })).toBe(total);
			expect(await Payment.countDocuments({ pendingCheckedAt: null })).toBe(0);
		});
	});

	describe('polling: priority and back-off', () => {
		const SECOND = 1000;
		const at = (ageMs, expiresInMs) => {
			const now = Date.now();
			return [
				{
					createdAt: new Date(now - ageMs),
					pendingExpiresAt: expiresInMs === null ? null : new Date(now + expiresInMs),
				},
				now,
			];
		};

		it('slows down after two minutes and never waits past pendingExpiresAt', () => {
			const { pendingPollMs } = config.payments;
			const delay = asyncResolution.pendingPollDelayMs;
			expect(delay(...at(10 * SECOND, 600 * SECOND))).toBe(pendingPollMs);
			expect(delay(...at(119 * SECOND, 600 * SECOND))).toBe(pendingPollMs);
			expect(delay(...at(121 * SECOND, 600 * SECOND))).toBe(3 * pendingPollMs);
			expect(delay(...at(121 * SECOND, 100))).toBe(100);
			// Past the expiry (the customer is still paying), and payments without the field.
			expect(delay(...at(900 * SECOND, -1 * SECOND))).toBe(3 * pendingPollMs);
			expect(delay(...at(900 * SECOND, null))).toBe(3 * pendingPollMs);
		});

		it('the poll job of an older payment is put back with the slower interval', async () => {
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.PENDING,
				gatewayRef: 'fake_slow',
			});
			const now = Date.now();
			await Payment.collection.updateOne(
				{ _id: payment._id },
				{ $set: { createdAt: new Date(now - 180 * SECOND), pendingExpiresAt: new Date(now + 600 * SECOND) } }
			);
			gateways.sim_bravo.script('fetchStatus', { outcome: 'PENDING', gatewayStatus: 'PENDING' });
			const { jobId } = await asyncResolution.enqueuePendingPoll(payment._id);
			await queue.runUntilIdle({ ignoreRunAt: true, maxJobs: 1, names: ['payment.poll_status'] }).catch(() => 0);
			const job = await Job.findById(jobId).lean();
			expect(job).toMatchObject({ status: 'QUEUED', priority: stateMachine.STATUS_POLL_PRIORITY });
			expect(new Date(job.runAt).getTime()).toBeGreaterThanOrEqual(now + 3 * config.payments.pendingPollMs);
		});

		it('a capture queued after many polls is claimed first', async () => {
			for (let index = 0; index < 5; index++) await asyncResolution.enqueuePendingPoll(`pay_poll_${index}`);
			await queue.enqueue(JobNames.PAYMENT_AUTO_CAPTURE, { paymentId: 'pay_missing' }, { delayMs: 60 * SECOND });
			const names = [JobNames.PAYMENT_POLL_STATUS, JobNames.PAYMENT_AUTO_CAPTURE];
			await queue.runUntilIdle({ ignoreRunAt: true, maxJobs: 1, names }).catch(() => 0);
			expect((await Job.findOne({ status: 'COMPLETED' }).lean()).name).toBe(JobNames.PAYMENT_AUTO_CAPTURE);
			expect(await Job.countDocuments({ name: JobNames.PAYMENT_POLL_STATUS, status: 'QUEUED' })).toBe(5);
		});
	});

	describe('late-charge watch of a closed payment', () => {
		const close = async (overrides = {}) => {
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.PENDING,
				gatewayRef: 'fake_closed',
				...overrides,
			});
			await stateMachine.transition(
				payment,
				{ to: PaymentStatus.CANCELLED, event: { type: StepStatus.PAYMENT_CANCELLED } },
				ctx
			);
			return Job.findOne({ 'payload.checkLateCharge': true }).lean();
		};
		const canCharge = (value) =>
			Object.defineProperty(gateways.sim_bravo, 'canChargeAfterClose', { get: () => value, configurable: true });

		it('is on for every acquirer that does not say otherwise', async () => {
			class NewAcquirer extends IGatewayClient {}
			expect(new NewAcquirer().canChargeAfterClose).toBe(true);

			canCharge(true);
			expect(await close()).toMatchObject({
				name: JobNames.PAYMENT_POLL_STATUS,
				priority: stateMachine.STATUS_POLL_PRIORITY,
			});
		});

		it('a charge it finds is reversed, on any acquirer', async () => {
			canCharge(true);
			await close();
			gateways.sim_bravo.script('fetchStatus', { outcome: 'SUCCESS', gatewayStatus: 'CAPTURED', amount: 500000 });
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_POLL_STATUS] });
			await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_REVERSE_LATE_CHARGE] });
			expect(gateways.sim_bravo.calls.voidPayment).toMatchObject([{ gatewayRef: 'fake_closed' }]);
		});

		it('is off when the acquirer opts out, without a reference, and for an unregistered acquirer', async () => {
			expect(await close()).toBeNull();
			canCharge(true);
			expect(await close({ gatewayRef: null })).toBeNull();
			expect(await close({ gatewayCode: 'gone_acquirer' })).toBeNull();
		});
	});
});
