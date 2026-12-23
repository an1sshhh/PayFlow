const fc = require('fast-check');

const asyncResolution = require('./asyncResolution.js');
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
			});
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
	});
});
