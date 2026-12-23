const {
	MongoJobQueue,
	UnrecoverableJobError,
	RetryJobLater,
	computeBackoffMs,
	DEFAULT_JOB_MAX_ATTEMPTS,
	DEFAULT_JOB_BACKOFF,
} = require('./JobQueue.js');

/**
 * The process-wide job queue.
 *
 *   const { queue, RetryJobLater } = require('../../shared/queue');
 *   await queue.enqueue(JobNames.WEBHOOK_DELIVER, { deliveryId }, { dedupeKey: `whd:${deliveryId}`, session });
 *
 * Handlers are registered by each module's jobs.js through src/shared/queue/RegisterJobs.js.
 * The worker loop is started only by src/index.js; tests drain the queue with
 * `queue.runUntilIdle()`.
 */
const queue = new MongoJobQueue();

module.exports = {
	queue,
	MongoJobQueue,
	UnrecoverableJobError,
	RetryJobLater,
	computeBackoffMs,
	DEFAULT_JOB_MAX_ATTEMPTS,
	DEFAULT_JOB_BACKOFF,
};
