/**
 * How candidates are ordered. Routing is manual only (docs/CONTRACT.md 12.2): the rule's preferred
 * gateways first, then the merchant's acquirer priority. Decisions and rules stored before
 * 2026-12-20 may still carry SUCCESS_RATE, LOWEST_COST or WEIGHTED; rules are migrated at boot.
 */
const RoutingStrategy = Object.freeze({
	PRIORITY: 'PRIORITY',
});

/**
 * What decided the order: a matching rule, or the merchant's acquirer priority (no rule matched).
 * Decisions stored before 2026-12-20 may carry REQUEST_OVERRIDE, MERCHANT_DEFAULT or PLATFORM_DEFAULT.
 */
const RoutingSource = Object.freeze({
	RULE: 'RULE',
	MERCHANT_PRIORITY: 'MERCHANT_PRIORITY',
});

/** Why a gateway was not a candidate (RoutingDecision.rejected[].reason). */
const RoutingRejectionReason = Object.freeze({
	EXCLUDED_BY_REQUEST: 'EXCLUDED_BY_REQUEST',
	GATEWAY_DISABLED: 'GATEWAY_DISABLED',
	GATEWAY_NOT_CONFIGURED: 'GATEWAY_NOT_CONFIGURED',
	NO_MERCHANT_ACQUIRER: 'NO_MERCHANT_ACQUIRER', // no ACTIVE, verified acquirer entry (or payments turned off)
	BLOCKED_BY_RULE: 'BLOCKED_BY_RULE',
	NOT_ALLOWED_BY_RULE: 'NOT_ALLOWED_BY_RULE',
	METHOD_NOT_SUPPORTED: 'METHOD_NOT_SUPPORTED',
	CURRENCY_NOT_SUPPORTED: 'CURRENCY_NOT_SUPPORTED',
	AMOUNT_OUT_OF_RANGE: 'AMOUNT_OUT_OF_RANGE',
	GATEWAY_DOWN: 'GATEWAY_DOWN',
	CIRCUIT_OPEN: 'CIRCUIT_OPEN',
});

module.exports = { RoutingStrategy, RoutingSource, RoutingRejectionReason };
