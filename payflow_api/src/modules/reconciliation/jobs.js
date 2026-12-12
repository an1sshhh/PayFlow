const service = require('./service.js');
const { systemContext } = require('../../shared/utils/context.js');
const { unwrap } = require('../../shared/utils/serviceResult.js');
const { JobNames } = require('../../types/jobNames.js');

/**
 * Background jobs of the reconciliation module (docs/CONTRACT.md section 11).
 *
 *   reconciliation.run { reportId }  enqueued by POST /core/reconciliation/run, maxAttempts 3.
 *   reconciliation.sync_transactions { gatewayCodes?, periodStart?, periodEnd? }  recurring (hourly):
 *                                    refreshes gateway_transactions from the acquirers for the last
 *                                    48 hours (fees and refunds Razorpay reports after the fact).
 *
 * The handler is idempotent: a report that already COMPLETED or FAILED is left alone, and a report
 * left RUNNING by a crashed worker is run again from scratch (its partial discrepancies replaced).
 */

const SYNC_EVERY_MS = 60 * 60 * 1000;
const SYNC_LOOKBACK_MS = 48 * 60 * 60 * 1000;

/**
 * Called once from src/shared/queue/RegisterJobs.js when the app is loaded.
 * @param {import('../../shared/queue/JobQueue.js').MongoJobQueue} queue
 */
function registerJobs(queue) {
	queue.registerHandler(JobNames.RECONCILIATION_RUN, async (payload, job) =>
		unwrap(await service.runReport(payload?.reportId, job))
	);
	queue.registerHandler(JobNames.RECONCILIATION_SYNC, async (payload, job) => {
		const periodEnd = payload?.periodEnd ? new Date(payload.periodEnd) : new Date();
		const periodStart = payload?.periodStart
			? new Date(payload.periodStart)
			: new Date(periodEnd.getTime() - SYNC_LOOKBACK_MS);
		return unwrap(
			await service.syncGatewayTransactions(
				{ gatewayCodes: payload?.gatewayCodes, periodStart, periodEnd },
				systemContext(job.jobId, JobNames.RECONCILIATION_SYNC)
			)
		);
	});
}

/**
 * Called from src/index.js after the database is connected (never in tests).
 * @param {import('../../shared/queue/JobQueue.js').MongoJobQueue} queue
 */
async function scheduleRecurringJobs(queue) {
	await queue.schedule(JobNames.RECONCILIATION_SYNC, SYNC_EVERY_MS);
}

module.exports = { registerJobs, scheduleRecurringJobs };
