const { syncGatewayTransactions } = require('./transactionSync.js');
const { systemContext } = require('../../shared/utils/context.js');
const { unwrap } = require('../../shared/utils/serviceResult.js');
const { JobNames } = require('../../types/jobNames.js');

/**
 * Background job of the settlement module (docs/CONTRACT.md section 11).
 *
 *   GATEWAY_TRANSACTIONS_SYNC { gatewayCodes?, periodStart?, periodEnd? }  recurring (hourly):
 *       refreshes gateway_transactions from the acquirers for the last 48 hours (fees and refunds
 *       Razorpay reports after the fact), so settlements are generated from current records.
 */

const SYNC_EVERY_MS = 60 * 60 * 1000;
const SYNC_LOOKBACK_MS = 48 * 60 * 60 * 1000;

/**
 * Called once from src/shared/queue/RegisterJobs.js when the app is loaded.
 * @param {import('../../shared/queue/JobQueue.js').MongoJobQueue} queue
 */
function registerJobs(queue) {
	queue.registerHandler(JobNames.GATEWAY_TRANSACTIONS_SYNC, async (payload, job) => {
		const periodEnd = payload?.periodEnd ? new Date(payload.periodEnd) : new Date();
		const periodStart = payload?.periodStart
			? new Date(payload.periodStart)
			: new Date(periodEnd.getTime() - SYNC_LOOKBACK_MS);
		return unwrap(
			await syncGatewayTransactions(
				{ gatewayCodes: payload?.gatewayCodes, periodStart, periodEnd },
				systemContext(job.jobId, JobNames.GATEWAY_TRANSACTIONS_SYNC)
			)
		);
	});
}

/**
 * Called from src/index.js after the database is connected (never in tests).
 * @param {import('../../shared/queue/JobQueue.js').MongoJobQueue} queue
 */
async function scheduleRecurringJobs(queue) {
	await queue.schedule(JobNames.GATEWAY_TRANSACTIONS_SYNC, SYNC_EVERY_MS);
}

module.exports = { registerJobs, scheduleRecurringJobs };
