/**
 * Status Check Job Handler
 *
 * This handler integrates with the scheduler framework to poll transaction
 * statuses via the hosted page API. It reuses the StatusCheckService which
 * contains the same business logic as the original scheduler/sevices/pollstatus.js.
 *
 * Flow:
 * 1. Load StatusCheckService
 * 2. Execute the full polling cycle (find eligible orders → check status → update)
 * 3. Return results to scheduler framework
 *
 * Configuration is loaded dynamically from server config (no merchant config needed).
 */

const StatusCheckService = require('../../../../services/status-check.service');

/**
 * Status Check Handler Function
 * Invoked by the scheduler with (payload, step) signature
 *
 * @param {object} payload - Job configuration passed by scheduler
 * @param {object} step - Step recorder for audit trail
 */
async function statusCheckHandler(payload, step) {
    try {

        step.success('Initialize Status Check Service', {
            serviceName: 'StatusCheckService'
        });

        // Execute the full polling cycle
        const service = new StatusCheckService();
        const result = await service.execute();

        // Record the result in step recorder
        if (result.status === 'completed' || result.status === 'partial') {
            step.success('Execute Status Check Cycle', {
                ordersChecked: result.ordersChecked,
                successCount: result.successCount,
                errorCount: result.errorCount,
                durationMs: result.durationMs
            });
        } else {
            step.fail('Execute Status Check Cycle', new Error(result.message));

            // Also record what was achieved
            if (result.ordersChecked > 0) {
                step.success('Partial Result', {
                    ordersChecked: result.ordersChecked,
                    durationMs: result.durationMs
                });
            }
        }


        return {
            status: result.status,
            message: result.message,
            ordersChecked: result.ordersChecked,
            successCount: result.successCount,
            errorCount: result.errorCount,
            durationMs: result.durationMs,
            executedAt: new Date().toISOString()
        };

    } catch (error) {

        if (step && typeof step.fail === 'function') {
            step.fail('Status Check Execution', error);
        }

        return {
            status: 'failed',
            message: error.message,
            error: error.message,
            executedAt: new Date().toISOString()
        };
    }
}

module.exports = statusCheckHandler;
