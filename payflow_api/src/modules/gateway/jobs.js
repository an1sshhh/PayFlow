const gatewayService = require('./service.js');
const config = require('../../config.js');
const { systemContext } = require('../../shared/utils/context.js');
const { unwrap } = require('../../shared/utils/serviceResult.js');
const { JobNames } = require('../../types/jobNames.js');

/**
 * Background jobs of the gateway module (docs/CONTRACT.md 11):
 *  - gateway.health_check  recurring every config.gateways.healthCheckIntervalMs: probes every
 *                          enabled, configured gateway and updates its health / downtime records
 * The handler is idempotent.
 */

/**
 * Called once from src/shared/queue/RegisterJobs.js when the app is loaded.
 * @param {import('../../shared/queue/JobQueue.js').MongoJobQueue} queue
 */
function registerJobs(queue) {
	queue.registerHandler(JobNames.GATEWAY_HEALTH_CHECK, async (payload, job) =>
		unwrap(await gatewayService.runHealthChecks(systemContext(job.jobId, JobNames.GATEWAY_HEALTH_CHECK)))
	);
}

/**
 * Called from src/index.js after the database is connected (never in tests).
 * @param {import('../../shared/queue/JobQueue.js').MongoJobQueue} queue
 */
async function scheduleRecurringJobs(queue) {
	await queue.schedule(JobNames.GATEWAY_HEALTH_CHECK, config.gateways.healthCheckIntervalMs);
}

module.exports = { registerJobs, scheduleRecurringJobs };
