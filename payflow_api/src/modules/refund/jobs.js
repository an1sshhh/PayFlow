const service = require('./service.js');
const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { RetryJobLater } = require('../../shared/queue/index.js');
const { systemContext } = require('../../shared/utils/context.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { JobNames } = require('../../types/jobNames.js');

/**
 * Background jobs of the refund module (docs/CONTRACT.md 8.5 and 11).
 *
 * `refund.poll_status { refundId }` - finishes a refund that is still PENDING (the gateway kept
 * it pending, or the refund call timed out / never reached the gateway). Polls every
 * config.payments.pendingPollMs at first, then backs off to hourly (service.refundPollDelayMs).
 * The refund is never failed for want of an answer: after the last attempt it stays PENDING with
 * its reservation (error REFUND_UNRESOLVED, also when the payment was busy on that attempt) and
 * the job ends DEAD.
 *
 * `refund.sweep_pending {}` (recurring, hourly) - asks the gateway about PENDING refunds that no
 * poll job looks after any more, every hour without end (service.sweepPendingRefunds).
 */

const SWEEP_PENDING_EVERY_MS = 60 * 60 * 1000;

async function pollStatus(payload, job) {
	const ctx = systemContext(job.jobId, JobNames.REFUND_POLL_STATUS);
	let result;
	try {
		result = await service.pollRefundStatus(payload.refundId, ctx, { isLastAttempt: job.isLastAttempt });
	} catch (error) {
		if (ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED) {
			if (!job.isLastAttempt) {
				throw new RetryJobLater(config.payments.pendingPollMs, 'payment is locked by another operation');
			}
			await service.reportUnresolvedRefundById(
				payload.refundId,
				ctx,
				'the payment was busy on the last poll of a pending refund'
			);
		}
		throw error;
	}
	if (!result.data.resolved) {
		if (job.isLastAttempt) throw new Error('refund is still pending at the gateway after the last poll; left PENDING');
		throw new RetryJobLater(service.refundPollDelayMs(job.attempt ?? 1), 'refund is still pending');
	}
	return result.data;
}

/** `refund.sweep_pending {}` (recurring) - PENDING refunds without a live poll job are asked again. */
async function sweepPending(payload, job) {
	return service.sweepPendingRefunds(systemContext(job.jobId, JobNames.REFUND_SWEEP_PENDING));
}

/**
 * Called once from src/shared/queue/RegisterJobs.js when the app is loaded.
 * @param {import('../../shared/queue/JobQueue.js').MongoJobQueue} queue
 */
function registerJobs(queue) {
	queue.registerHandler(JobNames.REFUND_POLL_STATUS, pollStatus);
	queue.registerHandler(JobNames.REFUND_SWEEP_PENDING, sweepPending);
}

/**
 * Called from src/index.js after the database is connected (never in tests).
 * @param {import('../../shared/queue/JobQueue.js').MongoJobQueue} queue
 */
async function scheduleRecurringJobs(queue) {
	await queue.schedule(JobNames.REFUND_SWEEP_PENDING, SWEEP_PENDING_EVERY_MS);
}

module.exports = { registerJobs, scheduleRecurringJobs };
