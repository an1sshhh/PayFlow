/**
 * Step vocabulary. One label per thing that happens to a request or a payment.
 *  - `step` of every structured log line (AppLogger / extraLogger / enrichLog)
 *  - `type` of every PaymentEvent (the payment timeline shown in the panel)
 * Add new steps here (additive) instead of inventing ad-hoc strings.
 */
const StepStatus = Object.freeze({
	// Generic request steps
	REQUEST_RECEIVED: 'REQUEST_RECEIVED',
	RESPONSE_SENT: 'RESPONSE_SENT',
	INVALID_REQUEST: 'INVALID_REQUEST',
	RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
	UNHANDLED_ERROR: 'UNHANDLED_ERROR',
	// An expected error answered with its ApiError (4xx, or a deliberate 5xx such as
	// 503 GATEWAY_NOT_CONFIGURED): logged at info / warn, never as UNHANDLED_ERROR.
	REQUEST_REJECTED: 'REQUEST_REJECTED',

	// Auth
	API_KEY_AUTH_FAILED: 'API_KEY_AUTH_FAILED',
	// The encrypted copy of a merchant secret could not be opened / could not be stored.
	MERCHANT_SECRET_UNREADABLE: 'MERCHANT_SECRET_UNREADABLE',
	MERCHANT_SECRET_NOT_STORED: 'MERCHANT_SECRET_NOT_STORED',
	JWT_AUTH_FAILED: 'JWT_AUTH_FAILED',
	ACCESS_DENIED: 'ACCESS_DENIED',
	LOGIN_SUCCEEDED: 'LOGIN_SUCCEEDED',
	LOGIN_FAILED: 'LOGIN_FAILED',

	// Idempotency
	IDEMPOTENT_REPLAY: 'IDEMPOTENT_REPLAY',
	IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',

	// Payment timeline (PaymentEvent.type)
	PAYMENT_CREATED: 'PAYMENT_CREATED',
	ROUTING_DECIDED: 'ROUTING_DECIDED',
	ATTEMPT_STARTED: 'ATTEMPT_STARTED',
	ATTEMPT_SUCCEEDED: 'ATTEMPT_SUCCEEDED',
	ATTEMPT_FAILED: 'ATTEMPT_FAILED',
	ATTEMPT_TIMEOUT: 'ATTEMPT_TIMEOUT',
	ATTEMPT_PENDING: 'ATTEMPT_PENDING',
	FALLBACK_TRIGGERED: 'FALLBACK_TRIGGERED',
	PAYMENT_PENDING: 'PAYMENT_PENDING',
	PAYMENT_AUTHORIZED: 'PAYMENT_AUTHORIZED',
	PAYMENT_CAPTURED: 'PAYMENT_CAPTURED',
	PAYMENT_FAILED: 'PAYMENT_FAILED',
	PAYMENT_CANCELLED: 'PAYMENT_CANCELLED',
	CAPTURE_FAILED: 'CAPTURE_FAILED',
	VOID_FAILED: 'VOID_FAILED',
	REFUND_CREATED: 'REFUND_CREATED',
	REFUND_PROCESSED: 'REFUND_PROCESSED',
	REFUND_FAILED: 'REFUND_FAILED',
	// Log-only refund steps (not on the payment timeline): a refund the gateway has not decided
	// after the last poll, and a gateway outcome that contradicts a final refund.
	REFUND_UNRESOLVED: 'REFUND_UNRESOLVED',
	REFUND_GATEWAY_CONFLICT: 'REFUND_GATEWAY_CONFLICT',
	// The transaction sync found a processed refund PayFlow did not make (the acquirer's dashboard).
	EXTERNAL_REFUND_DETECTED: 'EXTERNAL_REFUND_DETECTED',
	STATUS_SYNCED: 'STATUS_SYNCED',
	GATEWAY_CALLBACK_RECEIVED: 'GATEWAY_CALLBACK_RECEIVED',
	TIMEOUT_RESOLVED: 'TIMEOUT_RESOLVED',
	PENDING_EXPIRED: 'PENDING_EXPIRED',
	// The gateway status mapping applied to an acquirer answer (docs/CONTRACT.md 8.6): mapped (and
	// possibly applied instead of the client's own outcome), mapped but not applicable from the
	// current state, or no mapping found (the client's outcome is kept).
	STATUS_MAPPED: 'STATUS_MAPPED',
	STATUS_MAPPING_NOT_APPLIED: 'STATUS_MAPPING_NOT_APPLIED',
	STATUS_MAPPING_FAILED: 'STATUS_MAPPING_FAILED',
	// A follow-up call of a payment / refund was made with the merchant's CURRENT credentials, which
	// belong to another account (fingerprint) than the one the payment / refund was made with.
	ACQUIRER_ACCOUNT_CHANGED: 'ACQUIRER_ACCOUNT_CHANGED',
	// Hosted checkout method restriction (docs/CONTRACT.md 8.8): nothing would be left to show
	// (merchant methods x acquirer services x declared method is empty), so the acquirer's page
	// was opened without a restriction; and the method the customer actually paid with differs
	// from the declared one or lies outside what the page allowed (the outcome is kept).
	CHECKOUT_METHODS_UNRESTRICTED: 'CHECKOUT_METHODS_UNRESTRICTED',
	PAID_METHOD_MISMATCH: 'PAID_METHOD_MISMATCH',
	// Risk controls at payment creation (docs/CONTRACT.md 8.9): a monitoring rule or a velocity
	// limit refused the payment (it becomes FAILED without a gateway call), or the payment reached
	// a velocity threshold (a warning; the payment goes on).
	RISK_RULE_BLOCKED: 'RISK_RULE_BLOCKED',
	VELOCITY_LIMIT_EXCEEDED: 'VELOCITY_LIMIT_EXCEEDED',
	VELOCITY_THRESHOLD_REACHED: 'VELOCITY_THRESHOLD_REACHED',
	CHARGEBACK_OPENED: 'CHARGEBACK_OPENED',
	CHARGEBACK_RESOLVED: 'CHARGEBACK_RESOLVED',

	// Gateways / routing
	GATEWAY_REQUEST: 'GATEWAY_REQUEST',
	GATEWAY_RESPONSE: 'GATEWAY_RESPONSE',
	GATEWAY_HEALTH_CHANGED: 'GATEWAY_HEALTH_CHANGED',
	GATEWAY_CIRCUIT_CHANGED: 'GATEWAY_CIRCUIT_CHANGED',
	GATEWAY_DOWNTIME_STARTED: 'GATEWAY_DOWNTIME_STARTED',
	GATEWAY_DOWNTIME_ENDED: 'GATEWAY_DOWNTIME_ENDED',

	// Webhooks
	WEBHOOK_DISPATCHED: 'WEBHOOK_DISPATCHED',
	WEBHOOK_DELIVERED: 'WEBHOOK_DELIVERED',
	WEBHOOK_DELIVERY_FAILED: 'WEBHOOK_DELIVERY_FAILED',
	WEBHOOK_DELIVERY_EXHAUSTED: 'WEBHOOK_DELIVERY_EXHAUSTED',
	INBOUND_CALLBACK_RECEIVED: 'INBOUND_CALLBACK_RECEIVED',
	INBOUND_CALLBACK_DUPLICATE: 'INBOUND_CALLBACK_DUPLICATE',
	INBOUND_CALLBACK_REJECTED: 'INBOUND_CALLBACK_REJECTED',

	// Ledger / settlement
	LEDGER_POSTED: 'LEDGER_POSTED',
	SETTLEMENT_GENERATED: 'SETTLEMENT_GENERATED',
	GATEWAY_SYNC_FAILED: 'GATEWAY_SYNC_FAILED',

	// Infrastructure
	JOB_STARTED: 'JOB_STARTED',
	JOB_COMPLETED: 'JOB_COMPLETED',
	JOB_RETRY_SCHEDULED: 'JOB_RETRY_SCHEDULED',
	JOB_DEAD: 'JOB_DEAD',
	JOB_STALLED: 'JOB_STALLED',
	LOCK_LEASE_LOST: 'LOCK_LEASE_LOST',
	SERVER_STARTED: 'SERVER_STARTED',
	SERVER_STOPPED: 'SERVER_STOPPED',
	DB_CONNECTED: 'DB_CONNECTED',
	DB_ERROR: 'DB_ERROR',
	DB_INDEXES_SYNCED: 'DB_INDEXES_SYNCED',
});

/** Steps that may appear as PaymentEvent.type (the payment timeline). */
const PaymentEventTypes = Object.freeze([
	StepStatus.PAYMENT_CREATED,
	StepStatus.ROUTING_DECIDED,
	StepStatus.ATTEMPT_STARTED,
	StepStatus.ATTEMPT_SUCCEEDED,
	StepStatus.ATTEMPT_FAILED,
	StepStatus.ATTEMPT_TIMEOUT,
	StepStatus.ATTEMPT_PENDING,
	StepStatus.FALLBACK_TRIGGERED,
	StepStatus.PAYMENT_PENDING,
	StepStatus.PAYMENT_AUTHORIZED,
	StepStatus.PAYMENT_CAPTURED,
	StepStatus.PAYMENT_FAILED,
	StepStatus.PAYMENT_CANCELLED,
	StepStatus.CAPTURE_FAILED,
	StepStatus.VOID_FAILED,
	StepStatus.REFUND_CREATED,
	StepStatus.REFUND_PROCESSED,
	StepStatus.REFUND_FAILED,
	StepStatus.EXTERNAL_REFUND_DETECTED,
	StepStatus.STATUS_SYNCED,
	StepStatus.GATEWAY_CALLBACK_RECEIVED,
	StepStatus.TIMEOUT_RESOLVED,
	StepStatus.PENDING_EXPIRED,
	StepStatus.STATUS_MAPPED,
	StepStatus.STATUS_MAPPING_NOT_APPLIED,
	StepStatus.STATUS_MAPPING_FAILED,
	StepStatus.ACQUIRER_ACCOUNT_CHANGED,
	StepStatus.CHECKOUT_METHODS_UNRESTRICTED,
	StepStatus.PAID_METHOD_MISMATCH,
	StepStatus.RISK_RULE_BLOCKED,
	StepStatus.VELOCITY_LIMIT_EXCEEDED,
	StepStatus.VELOCITY_THRESHOLD_REACHED,
	StepStatus.CHARGEBACK_OPENED,
	StepStatus.CHARGEBACK_RESOLVED,
]);

module.exports = { StepStatus, PaymentEventTypes };
