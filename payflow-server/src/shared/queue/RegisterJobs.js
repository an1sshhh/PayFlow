const { queue } = require('./index.js');
const gatewayJobs = require('../../modules/gateway/jobs.js');
const paymentJobs = require('../../modules/payment/jobs.js');
const reconciliationJobs = require('../../modules/reconciliation/jobs.js');
const refundJobs = require('../../modules/refund/jobs.js');
const webhookJobs = require('../../modules/webhook/jobs.js');

// Every module that owns background jobs has a jobs.js exporting:
//   registerJobs(queue)            - queue.registerHandler(JobNames.X, handler) for each of its jobs
//   scheduleRecurringJobs(queue)   - optional, async: queue.schedule(JobNames.X, everyMs) for recurring ones
// To add a module: add its jobs.js here (keep the list alphabetical).
const jobModules = [gatewayJobs, paymentJobs, reconciliationJobs, refundJobs, webhookJobs];

let registered = false;

/**
 * Registers every job handler with the process-wide queue. Called once from src/app.js, so the
 * handlers exist wherever the app is loaded (server and tests). Registration touches no database.
 */
function registerJobs() {
	if (registered) return;
	for (const jobModule of jobModules) {
		jobModule.registerJobs(queue);
	}
	registered = true;
}

/**
 * Declares the recurring jobs (health checks, sweeps). Called from src/index.js after the
 * database is connected - never in tests, which trigger those jobs explicitly.
 */
async function scheduleRecurringJobs() {
	for (const jobModule of jobModules) {
		if (typeof jobModule.scheduleRecurringJobs === 'function') {
			await jobModule.scheduleRecurringJobs(queue);
		}
	}
}

module.exports = { registerJobs, scheduleRecurringJobs };
