const asyncResolution = require('./asyncResolution.js');
const paymentService = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const paymentDBO = require('../../database/dbo/paymentDBO.js');
const { RetryJobLater } = require('../../shared/queue/index.js');
const { systemContext } = require('../../shared/utils/context.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { JobNames } = require('../../types/jobNames.js');

/**
 * Background jobs of the payment module (docs/CONTRACT.md 8.5 and 11). Every handler is
 * idempotent and tolerates a payment / attempt that is missing or already final.
 */

const SWEEP_EVERY_MS = 60 * 1000;
const SWEEP_AUTHORIZED_EVERY_MS = 10 * 60 * 1000;
const LOCKED_RETRY_MS = 1000;

/** A payment that is busy right now (another request holds its lock) is simply tried again soon. */
function retryWhenLocked(error) {
	if (ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED) {
		throw new RetryJobLater(LOCKED_RETRY_MS, 'payment is locked by another operation');
	}
	throw error;
}

/**
 * `payment.poll_status { paymentId }` - resolves a payment a gateway holds PENDING; polls again
 * (asyncResolution.pendingPollDelayMs) until the gateway answers or the payment expires.
 */
async function pollStatus(payload, job) {
	const ctx = systemContext(job.jobId, JobNames.PAYMENT_POLL_STATUS);
	if (payload.checkLateCharge) {
		const resolved = await asyncResolution.checkLateCharge(payload.paymentId, ctx).catch(retryWhenLocked);
		if (!resolved && !job.isLastAttempt) throw new RetryJobLater(5 * 60 * 1000, 'checking for late charges');
		return { resolved };
	}
	const outcome = await asyncResolution.pollPendingPayment(payload.paymentId, ctx).catch(retryWhenLocked);
	if (!outcome.resolved) {
		const payment = await paymentDBO.findPaymentById(payload.paymentId);
		throw new RetryJobLater(asyncResolution.pendingPollDelayMs(payment), 'payment is still pending');
	}
	return outcome;
}

/**
 * `payment.resolve_timeout { paymentId, attemptId }` - finds out what happened to an attempt
 * that timed out; a late charge is voided. Unresolved -> retried with backoff (maxAttempts 5).
 */
async function resolveTimeout(payload, job) {
	const ctx = systemContext(job.jobId, JobNames.PAYMENT_RESOLVE_TIMEOUT);
	const outcome = await asyncResolution
		.resolveTimedOutAttempt(payload.paymentId, payload.attemptId, ctx)
		.catch(retryWhenLocked);
	if (!outcome.resolved) throw new Error(`attempt ${payload.attemptId} is not resolved yet: ${outcome.reason}`);
	return outcome;
}

/** `payment.sweep_stuck {}` (recurring) - fails abandoned CREATED payments, resolves old PENDING ones. */
async function sweepStuck(payload, job) {
	return asyncResolution.sweepStuckPayments(systemContext(job.jobId, JobNames.PAYMENT_SWEEP_STUCK));
}

/**
 * `payment.sweep_authorized {}` (recurring) - checks old AUTHORIZED payments with fetchStatus: books
 * a capture made outside PayFlow, cancels those whose authorization the acquirer released.
 */
async function sweepAuthorized(payload, job) {
	return asyncResolution.sweepAuthorizedPayments(systemContext(job.jobId, JobNames.PAYMENT_SWEEP_AUTHORIZED));
}

/**
 * `payment.auto_capture { paymentId }` - captures a payment of a merchant in captureMode auto that
 * became AUTHORIZED through the hosted checkout or a callback (acquirers that leave the capture
 * to PayFlow, e.g. Razorpay). No-op once the payment is no longer AUTHORIZED.
 */
async function autoCapture(payload, job) {
	const ctx = systemContext(job.jobId, JobNames.PAYMENT_AUTO_CAPTURE);
	const outcome = await paymentService.autoCapturePayment(payload.paymentId, ctx).catch(retryWhenLocked);
	if (outcome.retry) throw new Error(`capture of ${payload.paymentId} failed: ${outcome.reason}`);
	return outcome;
}

/**
 * `payment.reverse_late_charge { paymentId, gatewayCode, gatewayRef }` - voids a charge a gateway
 * reported after the payment was already FAILED / CANCELLED. Retried with backoff until it works.
 */
async function reverseLateCharge(payload, job) {
	const ctx = systemContext(job.jobId, JobNames.PAYMENT_REVERSE_LATE_CHARGE);
	const outcome = await paymentService.reverseLateCharge(payload, ctx);
	if (!outcome.reversed && outcome.reason !== 'payment is not failed or cancelled') {
		throw new Error(`late charge of ${payload.paymentId} not reversed yet: ${outcome.reason}`);
	}
	return outcome;
}

/**
 * Called once from src/shared/queue/RegisterJobs.js when the app is loaded.
 * @param {import('../../shared/queue/JobQueue.js').MongoJobQueue} queue
 */
function registerJobs(queue) {
	queue.registerHandler(JobNames.PAYMENT_POLL_STATUS, pollStatus);
	queue.registerHandler(JobNames.PAYMENT_RESOLVE_TIMEOUT, resolveTimeout);
	queue.registerHandler(JobNames.PAYMENT_SWEEP_STUCK, sweepStuck);
	queue.registerHandler(JobNames.PAYMENT_SWEEP_AUTHORIZED, sweepAuthorized);
	queue.registerHandler(JobNames.PAYMENT_AUTO_CAPTURE, autoCapture);
	queue.registerHandler(JobNames.PAYMENT_REVERSE_LATE_CHARGE, reverseLateCharge);
}

/**
 * Called from src/index.js after the database is connected (never in tests).
 * @param {import('../../shared/queue/JobQueue.js').MongoJobQueue} queue
 */
async function scheduleRecurringJobs(queue) {
	await queue.schedule(JobNames.PAYMENT_SWEEP_STUCK, SWEEP_EVERY_MS);
	await queue.schedule(JobNames.PAYMENT_SWEEP_AUTHORIZED, SWEEP_AUTHORIZED_EVERY_MS);
}

module.exports = { registerJobs, scheduleRecurringJobs };
