/**
 * Transaction Notification Job Handler
 *
 * This handler integrates with the scheduler framework to send email notifications
 * for transaction status changes. It reuses the TxnNotificationService which contains
 * the same business logic as the original scheduler/sevices/txn_notification.js.
 *
 * Flow:
 * 1. Load TxnNotificationService
 * 2. Execute the full notification cycle (find merchants → process orders → send emails)
 * 3. Return results to scheduler framework
 *
 * Configuration loaded from merchant.txn_email_notifications:
 * - enabled: boolean
 * - recipients: [{ email, statuses }]
 * - max_retries: number
 * - last_update_time: number (hours)
 */

const TxnNotificationService = require('../../../../services/txn-notification.service');

/**
 * Transaction Notification Handler Function
 * Invoked by the scheduler with (payload, step) signature
 *
 * @param {object} payload - Job configuration passed by scheduler
 * @param {object} step - Step recorder for audit trail
 */
async function txnNotificationHandler(payload, step) {
    try {

        step.success('Initialize Transaction Notification Service', {
            serviceName: 'TxnNotificationService'
        });

        // Execute the full notification cycle
        const service = new TxnNotificationService();
        const result = await service.execute();

        // Record the result in step recorder
        if (result.status === 'completed' || result.status === 'partial') {
            step.success('Execute Transaction Notification Cycle', {
                processed: result.processed,
                failed: result.failed,
                durationMs: result.durationMs
            });
        } else {
            step.fail('Execute Transaction Notification Cycle', new Error(result.message));

            // Record partial achievement
            if (result.processed > 0) {
                step.success('Partial Result', {
                    processed: result.processed,
                    failed: result.failed,
                    durationMs: result.durationMs
                });
            }
        }

        return {
            status: result.status,
            message: result.message,
            processed: result.processed,
            failed: result.failed,
            durationMs: result.durationMs,
            executedAt: new Date().toISOString()
        };

    } catch (error) {

        if (step && typeof step.fail === 'function') {
            step.fail('Transaction Notification Execution', error);
        }

        return {
            status: 'failed',
            message: error.message,
            error: error.message,
            executedAt: new Date().toISOString()
        };
    }
}

module.exports = txnNotificationHandler;
