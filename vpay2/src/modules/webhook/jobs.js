const { handleDeliveryJob } = require('./deliveryWorker.js');
const { JobNames } = require('../../types/jobNames.js');

/**
 * Background jobs of the webhook module (docs/CONTRACT.md sections 11 and 12.4).
 *
 *   webhook.deliver { deliveryId }   one HTTP attempt of one delivery. Enqueued by dispatchEvent,
 *                                    replay and send-test (attempt 1) and by the handler itself
 *                                    (attempt n + 1, delayed by the retry backoff). The dedupe key
 *                                    `webhook.deliver:<deliveryId>:<n>` makes each attempt one job.
 *
 * The handler is idempotent: see ./deliveryWorker.js.
 */

/**
 * Called once from src/shared/queue/RegisterJobs.js when the app is loaded.
 * @param {import('../../shared/queue/JobQueue.js').MongoJobQueue} queue
 */
function registerJobs(queue) {
	queue.registerHandler(JobNames.WEBHOOK_DELIVER, handleDeliveryJob);
}

module.exports = { registerJobs };
