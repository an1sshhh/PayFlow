const gatewayEvents = require('./gatewayEvents.js');
const { callForPayment } = require('./merchantAccount.js');
const { describeTimeout, pendingMaxAgeMsOf } = require('./sessionTimeout.js');
const stateMachine = require('./stateMachine.js');
const statusResolution = require('./statusResolution.js');
const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const paymentAttemptDBO = require('../../database/dbo/paymentAttemptDBO.js');
const paymentDBO = require('../../database/dbo/paymentDBO.js');
const { withTransaction } = require('../../database/index.js');
const Payment = require('../../database/models/payment.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { queue } = require('../../shared/queue/index.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const {
	AttemptResolution,
	AttemptStatus,
	GatewayErrorCode,
	GatewayOperation,
	GatewayOutcome,
	GatewayTxnStatus,
	PaymentFailureCode,
} = require('../../types/gatewayOutcome.js');
const { JobNames } = require('../../types/jobNames.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { GatewayCallbackTypes, WebhookEventTypes } = require('../../types/webhookTypes.js');

/**
 * Asynchronous resolution of payments (docs/CONTRACT.md 8.5): the bodies of the background jobs
 * `payment.poll_status`, `payment.resolve_timeout`, `payment.sweep_stuck` and
 * `payment.sweep_authorized`.
 *
 * Two rules hold everywhere in this file:
 *  - an unknown outcome is never ASSUMED: the gateway is asked, and while it cannot answer the
 *    work is retried later
 *  - a payment the merchant has already been told about is never resurrected: a charge that turns
 *    up late on a gateway PayFlow gave up on is voided there (no double charge)
 */

const SWEEP_BATCH_SIZE = 100;
const SWEEP_PENDING_GRACE_MS = 60 * 1000;
const RESOLVE_TIMEOUT_DELAY_MS = 10 * 1000;
const RESOLVE_TIMEOUT_MAX_ATTEMPTS = 5;
// A PENDING payment whose customer is still paying at the gateway (the gateway reports
// `raw.inProgress`) expires only after this many times its max age (sessionTimeout.js: the
// acquirer entry's session timeout, else config.payments.pendingMaxAgeMs).
const IN_PROGRESS_MAX_AGE_FACTOR = 2;
// Most customers finish within two minutes: until then a PENDING payment is polled every
// config.payments.pendingPollMs, afterwards SLOW_POLL_FACTOR times less often.
const FAST_POLL_AGE_MS = 2 * 60 * 1000;
const SLOW_POLL_FACTOR = 3;
// PaymentEvent data.reason of an AUTHORIZED payment cancelled because the acquirer released the
// authorization without a capture (Razorpay auto-refunds an uncaptured payment).
const AUTHORIZATION_RELEASED = 'AUTHORIZATION_RELEASED';

const lockOptions = () => ({ ttlMs: config.payments.lockTtlMs, waitMs: config.payments.lockWaitMs });

/** Enqueues the job that finds out what really happened to an attempt with an unknown outcome. */
async function enqueueAttemptResolution(paymentId, attemptId, options = {}) {
	return queue.enqueue(
		JobNames.PAYMENT_RESOLVE_TIMEOUT,
		{ paymentId, attemptId },
		{
			delayMs: options.delayMs ?? RESOLVE_TIMEOUT_DELAY_MS,
			dedupeKey: `${JobNames.PAYMENT_RESOLVE_TIMEOUT}:${attemptId}`,
			maxAttempts: RESOLVE_TIMEOUT_MAX_ATTEMPTS,
			session: options.session,
		}
	);
}

/**
 * Enqueues the status poll of a payment a gateway holds PENDING. Every poll that finds it still
 * pending counts as an attempt, so the budget covers the longest a payment can stay PENDING: up to
 * IN_PROGRESS_MAX_AGE_FACTOR x its max age while the customer is still paying at the gateway.
 * @param {string} paymentId
 * @param {{ session?: object, maxAgeMs?: number }} [options] maxAgeMs: the payment's max age
 *        (sessionTimeout.js), default config.payments.pendingMaxAgeMs
 */
async function enqueuePendingPoll(paymentId, options = {}) {
	const { pendingPollMs, pendingMaxAgeMs } = config.payments;
	const maxAgeMs = options.maxAgeMs > 0 ? options.maxAgeMs : pendingMaxAgeMs;
	return queue.enqueue(
		JobNames.PAYMENT_POLL_STATUS,
		{ paymentId },
		{
			delayMs: pendingPollMs,
			dedupeKey: `${JobNames.PAYMENT_POLL_STATUS}:${paymentId}`,
			maxAttempts: Math.ceil((IN_PROGRESS_MAX_AGE_FACTOR * maxAgeMs) / pendingPollMs) + 5,
			priority: stateMachine.STATUS_POLL_PRIORITY,
			session: options.session,
		}
	);
}

/**
 * When to poll a payment that is still PENDING again: slower once it is older than
 * FAST_POLL_AGE_MS, but never later than its pendingExpiresAt.
 * @param {object} payment lean payment
 * @param {number} [now]
 * @returns {number} ms
 */
function pendingPollDelayMs(payment, now = Date.now()) {
	const { pendingPollMs } = config.payments;
	const age = now - new Date(payment.createdAt).getTime();
	const delay = age < FAST_POLL_AGE_MS ? pendingPollMs : SLOW_POLL_FACTOR * pendingPollMs;
	const untilExpiry = payment.pendingExpiresAt ? new Date(payment.pendingExpiresAt).getTime() - now : 0;
	return untilExpiry > 0 ? Math.min(delay, untilExpiry) : delay;
}

/**
 * Finds out what happened to ONE attempt whose outcome is unknown and records it. The caller
 * holds the payment lock.
 *
 *   gateway has no such transaction, or it failed  -> resolution FAILED
 *   gateway authorized / captured / holds it       -> the charge is voided -> resolution VOIDED
 *   gateway cannot answer, or the void failed      -> unresolved (the caller retries later)
 *
 * @param {object} payment lean payment
 * @param {object} attempt lean attempt
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ resolved: boolean, resolution: string|null, reason?: string }>}
 */
async function resolveAttemptOutcome(payment, attempt, ctx) {
	if (attempt.resolution) return { resolved: true, resolution: attempt.resolution };
	if (![AttemptStatus.INITIATED, AttemptStatus.TIMEOUT].includes(attempt.status)) {
		return { resolved: true, resolution: null };
	}

	// The attempt's own gateway, with the merchant's current account (compared with the attempt's).
	const attemptAccount = { gatewayCode: attempt.gatewayCode, expected: attempt.acquirerAccount ?? null };
	const status = await callForPayment(
		payment,
		GatewayOperation.FETCH_STATUS,
		ctx,
		(client) => client.fetchStatus(ctx.requestId, { attemptId: attempt._id }),
		attemptAccount
	);

	let resolution = null;
	const gatewayHoldsIt =
		[GatewayOutcome.SUCCESS, GatewayOutcome.PENDING].includes(status.outcome) &&
		[GatewayTxnStatus.AUTHORIZED, GatewayTxnStatus.CAPTURED, GatewayTxnStatus.PENDING].includes(status.gatewayStatus);

	if (gatewayHoldsIt) {
		const isLiveTransaction =
			status.gatewayRef &&
			status.gatewayRef === payment.gatewayRef &&
			attempt.gatewayCode === payment.gatewayCode &&
			![PaymentStatus.FAILED, PaymentStatus.CANCELLED].includes(payment.status);
		if (isLiveTransaction) {
			// The transaction the payment itself stands on: it is the result, not a stray charge.
			resolution = AttemptResolution.SUCCESS;
		} else {
			if (!status.gatewayRef) return { resolved: false, resolution: null, reason: 'gateway reference unknown' };
			const voided = await callForPayment(
				payment,
				GatewayOperation.VOID,
				ctx,
				(client) =>
					client.voidPayment(ctx.requestId, {
						paymentId: payment._id,
						merchantId: payment.merchantId,
						gatewayRef: status.gatewayRef,
						currency: payment.currency,
						simulate: null,
					}),
				attemptAccount
			);
			if (voided.outcome !== GatewayOutcome.SUCCESS) {
				extraLogger(
					ctx.requestId,
					payment,
					{ attemptId: attempt._id, gatewayCode: attempt.gatewayCode, errorCode: voided.error?.code ?? null },
					StepStatus.VOID_FAILED,
					'error'
				);
				return { resolved: false, resolution: null, reason: 'late charge could not be voided yet' };
			}
			resolution = AttemptResolution.VOIDED;
		}
	} else if (
		status.outcome === GatewayOutcome.FAILED &&
		(status.error?.code === GatewayErrorCode.TRANSACTION_NOT_FOUND ||
			[GatewayTxnStatus.FAILED, GatewayTxnStatus.VOIDED].includes(status.gatewayStatus))
	) {
		resolution = AttemptResolution.FAILED;
	} else {
		return { resolved: false, resolution: null, reason: 'gateway could not report the status' };
	}

	await withTransaction(async (session) => {
		const updated = await paymentAttemptDBO.resolveAttempt(
			attempt._id,
			{ resolution, gatewayRef: status.gatewayRef },
			{ session }
		);
		if (!updated) return;
		await stateMachine.recordEvent(
			payment,
			{
				type: StepStatus.TIMEOUT_RESOLVED,
				gatewayCode: attempt.gatewayCode,
				attemptId: attempt._id,
				message: `Attempt ${attempt.sequence} on ${attempt.gatewayCode} resolved as ${resolution}`,
				data: { attemptId: attempt._id, gatewayCode: attempt.gatewayCode, resolution },
			},
			ctx,
			{ session }
		);
	});
	extraLogger(
		ctx.requestId,
		payment,
		{ attemptId: attempt._id, gatewayCode: attempt.gatewayCode, resolution },
		StepStatus.TIMEOUT_RESOLVED
	);
	return { resolved: true, resolution };
}

/**
 * Body of `payment.resolve_timeout`: what really happened to an attempt that timed out.
 * @param {string} paymentId
 * @param {string} attemptId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ resolved: boolean, resolution: string|null, reason?: string }>}
 * @throws {ApiError} 409 RESOURCE_LOCKED while the payment is busy (the job retries)
 */
async function resolveTimedOutAttempt(paymentId, attemptId, ctx) {
	const found = await paymentAttemptDBO.findAttemptById(attemptId, { paymentId });
	if (!found) return { resolved: true, resolution: null, reason: 'attempt not found' };
	if (found.resolution) return { resolved: true, resolution: found.resolution };

	return lockManager.withLock(
		lockKey.payment(paymentId),
		async () => {
			const [payment, attempt] = await Promise.all([
				paymentDBO.findPaymentById(paymentId),
				paymentAttemptDBO.findAttemptById(attemptId, { paymentId }),
			]);
			if (!payment || !attempt) return { resolved: true, resolution: null, reason: 'payment not found' };
			return resolveAttemptOutcome(payment, attempt, ctx);
		},
		lockOptions()
	);
}

/**
 * The void of an expiring payment found an authorization the customer completed meanwhile
 * (`raw.released`: Razorpay has no void and leaves it to be released): the payment was paid, so
 * the gateway is asked again and the authorization is applied instead of failing the payment.
 * @returns {Promise<{ applied: boolean }>} applied false: no answer yet, try again later
 */
async function applyAuthorizationFoundByVoid(payment, ctx) {
	const answer = await callForPayment(payment, GatewayOperation.FETCH_STATUS, ctx, (client) =>
		client.fetchStatus(ctx.requestId, { gatewayRef: payment.gatewayRef })
	);
	const status = await statusResolution.resolvePaymentResult(payment, answer, ctx, statusResolution.AnswerSite.STATUS);
	const event = gatewayEvents.eventFromStatusResult(payment, status);
	if (!event || event.type === GatewayCallbackTypes.PAYMENT_FAILED) return { applied: false };
	await gatewayEvents.applyPaymentEvent(payment._id, event, ctx);
	return { applied: true };
}

/**
 * PENDING -> FAILED (PENDING_EXPIRED) once the gateway confirmed that it abandoned the payment.
 * Never when the gateway's answer shows a live charge: an authorization the void found is applied
 * instead (the customer paid). The failure message and the event data state the timeout used.
 * @param {object} payment
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {{ customerStillPaying?: boolean }} [options] the limit was doubled (still paying)
 * @returns {Promise<object|null>} the payment after the change, null when nothing was decided yet
 */
async function expirePendingPayment(payment, ctx, options = {}) {
	const voided = await callForPayment(payment, GatewayOperation.VOID, ctx, (client) =>
		client.voidPayment(ctx.requestId, {
			paymentId: payment._id,
			merchantId: payment.merchantId,
			gatewayRef: payment.gatewayRef,
			currency: payment.currency,
			simulate: null,
		})
	);
	if (voided.outcome !== GatewayOutcome.SUCCESS) {
		extraLogger(
			ctx.requestId,
			payment,
			{ gatewayCode: payment.gatewayCode, errorCode: voided.error?.code ?? null },
			StepStatus.VOID_FAILED,
			'warn'
		);
		return null;
	}
	if (Array.isArray(voided.raw?.released) && voided.raw.released.length > 0) {
		extraLogger(
			ctx.requestId,
			payment,
			{
				message: 'pending payment not expired: the gateway holds an authorization for it',
				released: voided.raw.released,
			},
			StepStatus.STATUS_SYNCED,
			'warn'
		);
		const { applied } = await applyAuthorizationFoundByVoid(payment, ctx);
		return applied ? paymentDBO.findPaymentById(payment._id) : null;
	}

	const timeout = describeTimeout(payment);
	const factor = options.customerStillPaying ? IN_PROGRESS_MAX_AGE_FACTOR : 1;
	const limitText =
		timeout.source === 'ACQUIRER'
			? `the ${timeout.minutes}-minute session timeout of the merchant's acquirer entry`
			: `PayFlow's default ${timeout.minutes}-minute session timeout`;
	const message =
		`The payment was still pending on ${payment.gatewayCode} after ${limitText}` +
		(factor > 1 ? ' (doubled while the customer was still paying)' : '');
	const updated = await stateMachine.transition(
		payment,
		{
			to: PaymentStatus.FAILED,
			set: {
				failure: {
					code: PaymentFailureCode.PENDING_EXPIRED,
					message,
					gatewayCode: payment.gatewayCode,
					retryable: true,
				},
				failedAt: new Date(),
				...statusResolution.NO_ACQUIRER_STATUS,
			},
			event: {
				type: StepStatus.PENDING_EXPIRED,
				gatewayCode: payment.gatewayCode,
				message,
				data: {
					errorCode: PaymentFailureCode.PENDING_EXPIRED,
					timeoutSource: timeout.source,
					sessionTimeoutSec: payment.sessionTimeoutSec ?? null,
					maxAgeMs: timeout.maxAgeMs * factor,
					customerStillPaying: Boolean(options.customerStillPaying),
				},
			},
			within: async (session) => {
				const attempts = await paymentAttemptDBO.listAttemptsOfPayment(payment._id, { session });
				const pending = attempts.find((item) => item.status === AttemptStatus.PENDING && !item.resolution);
				if (pending) {
					await paymentAttemptDBO.resolveAttempt(pending._id, { resolution: AttemptResolution.VOIDED }, { session });
				}
			},
			webhook: { type: WebhookEventTypes.PAYMENT_FAILED },
		},
		ctx
	);
	if (updated) extraLogger(ctx.requestId, updated, { gatewayCode: payment.gatewayCode }, StepStatus.PENDING_EXPIRED);
	return updated;
}

/**
 * Asks the gateway about a PENDING payment and applies the answer. The caller holds the lock.
 * @returns {Promise<{ resolved: boolean, status: string|null }>}
 */
async function resolvePendingPayment(payment, ctx) {
	const answer = await callForPayment(payment, GatewayOperation.FETCH_STATUS, ctx, (client) =>
		client.fetchStatus(ctx.requestId, { gatewayRef: payment.gatewayRef })
	);
	const result = await statusResolution.resolvePaymentResult(payment, answer, ctx, statusResolution.AnswerSite.STATUS);
	const event = gatewayEvents.eventFromStatusResult(payment, result);
	if (event) {
		await gatewayEvents.applyPaymentEvent(payment._id, event, ctx);
		const current = await paymentDBO.findPaymentById(payment._id);
		return { resolved: current?.status !== PaymentStatus.PENDING, status: current?.status ?? null };
	}

	// The payment's own max age: its acquirer entry's session timeout, else the global default.
	const age = Date.now() - new Date(payment.createdAt).getTime();
	// A customer still in the middle of paying at the gateway (OTP / UPI step) is given more time.
	const customerStillPaying = result.outcome === GatewayOutcome.PENDING && result.raw?.inProgress === true;
	const maxAge = pendingMaxAgeMsOf(payment) * (customerStillPaying ? IN_PROGRESS_MAX_AGE_FACTOR : 1);
	if (age >= maxAge) {
		const expired = await expirePendingPayment(payment, ctx, { customerStillPaying });
		if (expired) return { resolved: expired.status !== PaymentStatus.PENDING, status: expired.status };
	}
	return { resolved: false, status: PaymentStatus.PENDING };
}

// Check closed orders for up to 24 hours. An authorization can still turn into a capture.
async function checkLateCharge(paymentId, ctx) {
	return lockManager.withLock(
		lockKey.payment(paymentId),
		async () => {
			const payment = await paymentDBO.findPaymentById(paymentId);
			if (!payment || ![PaymentStatus.FAILED, PaymentStatus.CANCELLED].includes(payment.status)) return true;
			const answer = await callForPayment(payment, GatewayOperation.FETCH_STATUS, ctx, (client) =>
				client.fetchStatus(ctx.requestId, { gatewayRef: payment.gatewayRef })
			);
			const event = gatewayEvents.eventFromStatusResult(payment, answer);
			if (event?.type !== GatewayCallbackTypes.PAYMENT_CAPTURED) return false;
			await gatewayEvents.applyPaymentEvent(paymentId, event, ctx);
			return true;
		},
		lockOptions()
	);
}

/**
 * Body of `payment.poll_status`: resolves a payment a gateway holds PENDING.
 * @param {string} paymentId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ resolved: boolean, status: string|null }>} resolved false = still pending,
 *          poll again later
 * @throws {ApiError} 409 RESOURCE_LOCKED while the payment is busy (the job retries)
 */
async function pollPendingPayment(paymentId, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId);
	if (!payment || payment.status !== PaymentStatus.PENDING) {
		return { resolved: true, status: payment?.status ?? null };
	}
	return lockManager.withLock(
		lockKey.payment(paymentId),
		async () => {
			const current = await paymentDBO.findPaymentById(paymentId);
			if (!current || current.status !== PaymentStatus.PENDING) {
				return { resolved: true, status: current?.status ?? null };
			}
			return resolvePendingPayment(current, ctx);
		},
		lockOptions()
	);
}

/** Fails a payment that was left in CREATED by a process that stopped in the middle of creating it. */
async function failAbandonedPayment(paymentId, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId);
	if (!payment || payment.status !== PaymentStatus.CREATED) return false;

	const attempts = await paymentAttemptDBO.listUnresolvedAttempts(paymentId);
	for (const attempt of attempts) {
		let outcome = { resolved: false };
		try {
			outcome = await resolveAttemptOutcome(payment, attempt, ctx);
		} catch (error) {
			extraLogger(ctx.requestId, payment, { attemptId: attempt._id, error }, StepStatus.UNHANDLED_ERROR, 'error');
		}
		// Not answered yet: the resolve job keeps asking after the payment has been failed.
		if (!outcome.resolved) await enqueueAttemptResolution(paymentId, attempt._id, { delayMs: 0 });
	}

	const lastAttempt = (await paymentAttemptDBO.listAttemptsOfPayment(paymentId)).pop();
	const message = 'The payment was not completed: processing stopped before a gateway confirmed it';
	const updated = await stateMachine.transition(
		payment,
		{
			to: PaymentStatus.FAILED,
			set: {
				failure: {
					code: PaymentFailureCode.ALL_GATEWAYS_FAILED,
					message,
					gatewayCode: lastAttempt?.gatewayCode ?? null,
					retryable: true,
				},
				failedAt: new Date(),
			},
			event: {
				type: StepStatus.PAYMENT_FAILED,
				gatewayCode: lastAttempt?.gatewayCode ?? null,
				message,
				data: { errorCode: PaymentFailureCode.ALL_GATEWAYS_FAILED, sweep: true },
			},
			webhook: { type: WebhookEventTypes.PAYMENT_FAILED },
		},
		ctx
	);
	if (updated) extraLogger(ctx.requestId, updated, { sweep: true }, StepStatus.PAYMENT_FAILED, 'warn');
	return Boolean(updated);
}

/** Runs `fn` under the payment lock; a payment that is busy right now is simply left for the next sweep. */
async function withLockOrSkip(paymentId, fn) {
	try {
		return await lockManager.withLock(lockKey.payment(paymentId), fn, { ttlMs: config.payments.lockTtlMs, waitMs: 0 });
	} catch (error) {
		if (ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED) return null;
		throw error;
	}
}

/**
 * Body of `payment.sweep_stuck` (recurring): the safety net behind the request path and the poll job.
 *  - CREATED for longer than config.payments.stuckAfterMs: the process died while creating the
 *    payment. Its unanswered attempts are resolved (late charges voided), then it is FAILED.
 *  - PENDING more than 60 s past its own `pendingExpiresAt` (payments made before that field
 *    existed: not updated for pendingMaxAgeMs + 60 s): resolved exactly like `payment.poll_status`.
 * PENDING payments are taken least recently checked first (`pendingCheckedAt`), so those that cannot
 * be resolved never keep the others out. One payment that cannot be handled never stops the sweep.
 *
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ examined: number, failedCreated: number, resolvedPending: number, errors: number }>}
 */
async function sweepStuckPayments(ctx) {
	const now = Date.now();
	const summary = { examined: 0, failedCreated: 0, resolvedPending: 0, errors: 0 };

	const firstIds = (query, sort) => query.sort(sort).limit(SWEEP_BATCH_SIZE).select('_id').lean().exec();
	const [stuckCreated, expiredPending, legacyPending] = await Promise.all([
		Payment.find({ status: PaymentStatus.CREATED, updatedAt: { $lt: new Date(now - config.payments.stuckAfterMs) } })
			.sort({ updatedAt: 1 })
			.limit(SWEEP_BATCH_SIZE)
			.select('_id')
			.lean()
			.exec(),
		// PENDING past its own pendingExpiresAt (index { status, pendingCheckedAt, pendingExpiresAt })
		firstIds(
			Payment.find({
				status: PaymentStatus.PENDING,
				pendingExpiresAt: { $ne: null, $lt: new Date(now - SWEEP_PENDING_GRACE_MS) },
			}),
			{ pendingCheckedAt: 1, pendingExpiresAt: 1 }
		),
		// Payments made before pendingExpiresAt existed: the former updatedAt rule
		firstIds(
			Payment.find({
				status: PaymentStatus.PENDING,
				pendingExpiresAt: null,
				updatedAt: { $lt: new Date(now - config.payments.pendingMaxAgeMs - SWEEP_PENDING_GRACE_MS) },
			}),
			{ pendingCheckedAt: 1, updatedAt: 1 }
		),
	]);
	const stuckPending = [...expiredPending, ...legacyPending];

	for (const { _id: paymentId } of stuckCreated) {
		summary.examined++;
		try {
			const failed = await withLockOrSkip(paymentId, () => failAbandonedPayment(paymentId, ctx));
			if (failed) summary.failedCreated++;
		} catch (error) {
			summary.errors++;
			extraLogger(ctx.requestId, { paymentId }, { sweep: 'CREATED', error }, StepStatus.UNHANDLED_ERROR, 'error');
		}
	}

	for (const { _id: paymentId } of stuckPending) {
		summary.examined++;
		try {
			const outcome = await withLockOrSkip(paymentId, async () => {
				const current = await paymentDBO.findPaymentById(paymentId);
				if (!current || current.status !== PaymentStatus.PENDING) return { resolved: false };
				try {
					return await resolvePendingPayment(current, ctx);
				} finally {
					await paymentDBO.markPendingChecked(paymentId, new Date());
				}
			});
			if (outcome?.resolved) summary.resolvedPending++;
		} catch (error) {
			summary.errors++;
			extraLogger(ctx.requestId, { paymentId }, { sweep: 'PENDING', error }, StepStatus.UNHANDLED_ERROR, 'error');
		}
	}

	return summary;
}

/**
 * true when a status read says the acquirer released the authorization without a capture: the
 * transaction is VOIDED on its side (Razorpay: payment `refunded` with `captured: false`). Only a
 * status read (fetchStatus) is trusted for this, never a capture or void answer on its own.
 * @param {import('./gateways/IGatewayClient').GatewayResult|null} status
 */
function isReleasedAuthorization(status) {
	return status?.outcome === GatewayOutcome.FAILED && status.gatewayStatus === GatewayTxnStatus.VOIDED;
}

/**
 * AUTHORIZED -> CANCELLED because the acquirer released the authorization without a capture.
 * Nothing was captured, so there is no ledger posting; the merchant gets `payment.cancelled`.
 * The caller holds the payment lock and has confirmed the release with a status read.
 *
 * @param {object} payment lean payment (AUTHORIZED)
 * @param {import('./gateways/IGatewayClient').GatewayResult} status the status read that found it
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {{ events?: object[] }} [extra] more timeline entries written in the same transaction
 * @returns {Promise<object|null>} the cancelled payment; null when it was no longer AUTHORIZED
 */
async function cancelReleasedAuthorization(payment, status, ctx, extra = {}) {
	const message = `The authorization was released by ${payment.gatewayCode} without a capture`;
	const updated = await stateMachine.transition(
		payment,
		{
			to: PaymentStatus.CANCELLED,
			set: { cancelledAt: new Date() },
			events: extra.events,
			event: {
				type: StepStatus.PAYMENT_CANCELLED,
				gatewayCode: payment.gatewayCode,
				message,
				data: {
					reason: AUTHORIZATION_RELEASED,
					previousStatus: payment.status,
					gatewayStatus: status.gatewayStatus,
					gatewayRef: payment.gatewayRef,
				},
			},
			webhook: { type: WebhookEventTypes.PAYMENT_CANCELLED },
		},
		ctx
	);
	if (updated) {
		extraLogger(
			ctx.requestId,
			updated,
			{ gatewayCode: payment.gatewayCode, reason: AUTHORIZATION_RELEASED },
			StepStatus.PAYMENT_CANCELLED,
			'warn'
		);
	}
	return updated;
}

/**
 * Applies a status read to an AUTHORIZED payment. Captured at the acquirer without PayFlow (its
 * dashboard, a delayed auto-capture of the account) -> CAPTURED like a `payment.captured` callback:
 * the ledger posting, the fees and the webhook. Released without a capture -> CANCELLED. Anything
 * else changes nothing. The caller holds the payment lock.
 *
 * @param {object} payment lean payment (AUTHORIZED)
 * @param {import('./gateways/IGatewayClient').GatewayResult} status the status read, already mapped
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ captured: boolean, cancelled: boolean }>}
 */
async function applyStatusToAuthorized(payment, status, ctx) {
	if (isReleasedAuthorization(status)) {
		return { captured: false, cancelled: Boolean(await cancelReleasedAuthorization(payment, status, ctx)) };
	}
	const event = gatewayEvents.eventFromStatusResult(payment, status);
	if (event?.type !== GatewayCallbackTypes.PAYMENT_CAPTURED) return { captured: false, cancelled: false };
	const { applied } = await gatewayEvents.applyPaymentEvent(payment._id, event, ctx);
	return { captured: applied, cancelled: false };
}

/**
 * Asks the acquirer about ONE AUTHORIZED payment and applies its answer (applyStatusToAuthorized).
 * The caller holds the payment lock.
 * @returns {Promise<{ captured: boolean, cancelled: boolean }>}
 */
async function checkAuthorizedPayment(paymentId, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId);
	if (!payment || payment.status !== PaymentStatus.AUTHORIZED || !payment.gatewayCode || !payment.gatewayRef) {
		return { captured: false, cancelled: false };
	}
	const answer = await callForPayment(payment, GatewayOperation.FETCH_STATUS, ctx, (client) =>
		client.fetchStatus(ctx.requestId, { gatewayRef: payment.gatewayRef })
	);
	const status = await statusResolution.resolvePaymentResult(payment, answer, ctx, statusResolution.AnswerSite.STATUS);
	const outcome = await applyStatusToAuthorized(payment, status, ctx);
	if (!outcome.captured && !outcome.cancelled) await paymentDBO.markAuthorizationChecked(paymentId, new Date());
	return outcome;
}

/**
 * Body of `payment.sweep_authorized` (recurring): an authorization the acquirer released without a
 * capture (Razorpay refunds an uncaptured payment after its auto-capture window), or captured
 * without PayFlow, must not leave the payment AUTHORIZED forever. AUTHORIZED payments authorized longer than
 * config.payments.authorizedCheckAfterMs ago, and not checked within authorizedRecheckMs, are read
 * with fetchStatus (least recently checked first, SWEEP_BATCH_SIZE per run); a captured one is
 * booked as CAPTURED, a released one is CANCELLED. A payment busy right now is left for the next
 * run; one that cannot be handled never stops the sweep.
 *
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ examined: number, captured: number, cancelled: number, errors: number }>}
 */
async function sweepAuthorizedPayments(ctx) {
	const now = Date.now();
	const summary = { examined: 0, captured: 0, cancelled: 0, errors: 0 };
	const due = await Payment.find({
		status: PaymentStatus.AUTHORIZED,
		authorizedAt: { $lt: new Date(now - config.payments.authorizedCheckAfterMs) },
		$or: [
			{ authorizationCheckedAt: null },
			{ authorizationCheckedAt: { $lt: new Date(now - config.payments.authorizedRecheckMs) } },
		],
	})
		.sort({ authorizationCheckedAt: 1, authorizedAt: 1 })
		.limit(SWEEP_BATCH_SIZE)
		.select('_id')
		.lean()
		.exec();

	for (const { _id: paymentId } of due) {
		summary.examined++;
		try {
			const outcome = await withLockOrSkip(paymentId, () => checkAuthorizedPayment(paymentId, ctx));
			if (outcome?.captured) summary.captured++;
			if (outcome?.cancelled) summary.cancelled++;
		} catch (error) {
			summary.errors++;
			extraLogger(ctx.requestId, { paymentId }, { sweep: 'AUTHORIZED', error }, StepStatus.UNHANDLED_ERROR, 'error');
		}
	}
	return summary;
}

Object.assign(module.exports, {
	enqueueAttemptResolution,
	enqueuePendingPoll,
	pendingPollDelayMs,
	resolveAttemptOutcome,
	resolveTimedOutAttempt,
	pollPendingPayment,
	checkLateCharge,
	resolvePendingPayment,
	sweepStuckPayments,
	isReleasedAuthorization,
	cancelReleasedAuthorization,
	applyStatusToAuthorized,
	sweepAuthorizedPayments,
	AUTHORIZATION_RELEASED,
});
