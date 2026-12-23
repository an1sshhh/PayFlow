/** Normalized outcome of one gateway call (GatewayResult.outcome). */
const GatewayOutcome = Object.freeze({
	SUCCESS: 'SUCCESS',
	FAILED: 'FAILED',
	PENDING: 'PENDING',
	TIMEOUT: 'TIMEOUT',
});

/** Operation a GatewayResult belongs to. */
const GatewayOperation = Object.freeze({
	AUTHORIZE: 'AUTHORIZE',
	CAPTURE: 'CAPTURE',
	VOID: 'VOID',
	REFUND: 'REFUND',
	FETCH_STATUS: 'FETCH_STATUS',
	FETCH_REFUND_STATUS: 'FETCH_REFUND_STATUS',
});

/**
 * Codes of the acquirers PayFlow ships (Gateway.code; GatewayFactory keys are these upper-cased).
 * PayFlow ships exactly one real acquirer. The owner onboards more (docs/ACQUIRERS.md): a new
 * acquirer adds its code here, a client in src/modules/payment/gateways/<code>/ and a gateway row.
 */
const GatewayCode = Object.freeze({
	RAZORPAY: 'razorpay',
});

const GatewayCodes = Object.freeze(Object.values(GatewayCode));

/**
 * Shape every gateway code has (lowercase, digits, underscores). Request validation checks codes
 * against this pattern; whether a gateway with that code exists is decided by the services.
 */
const GATEWAY_CODE_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;

/** Normalized gateway error codes (GatewayResult.error.code). */
const GatewayErrorCode = Object.freeze({
	// Retryable: the gateway did not process the request; another gateway may succeed.
	GATEWAY_UNAVAILABLE: 'GATEWAY_UNAVAILABLE',
	GATEWAY_ERROR: 'GATEWAY_ERROR',
	GATEWAY_TIMEOUT: 'GATEWAY_TIMEOUT',
	RATE_LIMITED: 'RATE_LIMITED',
	// Not retryable: a decision about this payment; falling back would not change it.
	CARD_DECLINED: 'CARD_DECLINED',
	INSUFFICIENT_FUNDS: 'INSUFFICIENT_FUNDS',
	EXPIRED_CARD: 'EXPIRED_CARD',
	INVALID_CARD: 'INVALID_CARD',
	AUTHENTICATION_FAILED: 'AUTHENTICATION_FAILED',
	FRAUD_SUSPECTED: 'FRAUD_SUSPECTED',
	LIMIT_EXCEEDED: 'LIMIT_EXCEEDED',
	INVALID_REQUEST: 'INVALID_REQUEST',
	INVALID_STATE: 'INVALID_STATE',
	TRANSACTION_NOT_FOUND: 'TRANSACTION_NOT_FOUND',
	AMOUNT_EXCEEDS_AUTHORIZED: 'AMOUNT_EXCEEDS_AUTHORIZED',
	REFUND_EXCEEDS_CAPTURED: 'REFUND_EXCEEDS_CAPTURED',
});

const RetryableGatewayErrorCodes = Object.freeze([
	GatewayErrorCode.GATEWAY_UNAVAILABLE,
	GatewayErrorCode.GATEWAY_ERROR,
	GatewayErrorCode.GATEWAY_TIMEOUT,
	GatewayErrorCode.RATE_LIMITED,
]);

/** @returns {boolean} true when a different gateway may succeed (drives automatic fallback) */
function isRetryableGatewayError(code) {
	return RetryableGatewayErrorCodes.includes(code);
}

/** Payment.failure.code = any GatewayErrorCode or one of these. */
const PaymentFailureCode = Object.freeze({
	...GatewayErrorCode,
	NO_GATEWAY_AVAILABLE: 'NO_GATEWAY_AVAILABLE',
	ALL_GATEWAYS_FAILED: 'ALL_GATEWAYS_FAILED',
	PENDING_EXPIRED: 'PENDING_EXPIRED',
	// A staff user closed a stuck CREATED / PENDING payment (docs/CONTRACT.md 8.10).
	MANUALLY_CLOSED: 'MANUALLY_CLOSED',
	// Refused at creation, before routing, by the merchant's risk controls (docs/CONTRACT.md 8.9):
	// no gateway is called. `failure.details` says why.
	RISK_RULE_BLOCKED: 'RISK_RULE_BLOCKED',
	VELOCITY_LIMIT_EXCEEDED: 'VELOCITY_LIMIT_EXCEEDED',
});

/** Status of one PaymentAttempt (one authorize call to one gateway). */
const AttemptStatus = Object.freeze({
	INITIATED: 'INITIATED',
	SUCCESS: 'SUCCESS',
	FAILED: 'FAILED',
	PENDING: 'PENDING',
	TIMEOUT: 'TIMEOUT',
});

/** Final truth of a PENDING / TIMEOUT attempt once it is known (PaymentAttempt.resolution). */
const AttemptResolution = Object.freeze({
	SUCCESS: 'SUCCESS',
	FAILED: 'FAILED',
	VOIDED: 'VOIDED',
});

/** State of a record in the gateway's own books, as the gateway reports it (GatewayTransaction.status). */
const GatewayTxnStatus = Object.freeze({
	PENDING: 'PENDING',
	AUTHORIZED: 'AUTHORIZED',
	CAPTURED: 'CAPTURED',
	FAILED: 'FAILED',
	VOIDED: 'VOIDED',
	PROCESSED: 'PROCESSED', // refunds
});

const GatewayTxnKind = Object.freeze({
	PAYMENT: 'PAYMENT',
	REFUND: 'REFUND',
});

const HealthStatus = Object.freeze({
	UP: 'UP',
	DEGRADED: 'DEGRADED',
	DOWN: 'DOWN',
});

const CircuitState = Object.freeze({
	CLOSED: 'CLOSED',
	OPEN: 'OPEN',
	HALF_OPEN: 'HALF_OPEN',
});

/** Who detected a downtime window (GatewayDowntime.detectedBy). */
const DowntimeSource = Object.freeze({
	HEALTH_CHECK: 'HEALTH_CHECK',
	CIRCUIT_BREAKER: 'CIRCUIT_BREAKER',
	MANUAL: 'MANUAL',
});

module.exports = {
	GatewayOutcome,
	GatewayOperation,
	GatewayCode,
	GatewayCodes,
	GATEWAY_CODE_PATTERN,
	GatewayErrorCode,
	RetryableGatewayErrorCodes,
	isRetryableGatewayError,
	PaymentFailureCode,
	AttemptStatus,
	AttemptResolution,
	GatewayTxnStatus,
	GatewayTxnKind,
	HealthStatus,
	CircuitState,
	DowntimeSource,
};
