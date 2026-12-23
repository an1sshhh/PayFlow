/**
 * Background job names (Job.name). Payloads are documented in docs/CONTRACT.md section 11.
 * The owning module registers the handler in its jobs.js (see src/shared/queue/RegisterJobs.js).
 */
const JobNames = Object.freeze({
	WEBHOOK_DELIVER: 'webhook.deliver', // { deliveryId }
	PAYMENT_POLL_STATUS: 'payment.poll_status', // { paymentId }
	PAYMENT_RESOLVE_TIMEOUT: 'payment.resolve_timeout', // { paymentId, attemptId }
	PAYMENT_SWEEP_STUCK: 'payment.sweep_stuck', // {} recurring
	PAYMENT_SWEEP_AUTHORIZED: 'payment.sweep_authorized', // {} recurring
	PAYMENT_AUTO_CAPTURE: 'payment.auto_capture', // { paymentId }
	PAYMENT_REVERSE_LATE_CHARGE: 'payment.reverse_late_charge', // { paymentId, gatewayCode, gatewayRef }
	REFUND_POLL_STATUS: 'refund.poll_status', // { refundId }
	REFUND_SWEEP_PENDING: 'refund.sweep_pending', // {} recurring
	GATEWAY_HEALTH_CHECK: 'gateway.health_check', // {} recurring
	RECONCILIATION_RUN: 'reconciliation.run', // { reportId }
	RECONCILIATION_SYNC: 'reconciliation.sync_transactions', // { gatewayCodes?, periodStart?, periodEnd? } recurring
});

const JobStatus = Object.freeze({
	QUEUED: 'QUEUED',
	ACTIVE: 'ACTIVE',
	COMPLETED: 'COMPLETED',
	DEAD: 'DEAD',
});

const JobBackoffType = Object.freeze({
	EXPONENTIAL: 'exponential',
	FIXED: 'fixed',
});

module.exports = { JobNames, JobStatus, JobBackoffType };
