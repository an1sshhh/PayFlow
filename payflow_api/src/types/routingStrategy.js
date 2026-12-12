/** How candidates are scored. */
const RoutingStrategy = Object.freeze({
	SUCCESS_RATE: 'SUCCESS_RATE', // highest recent authorization success rate first
	LOWEST_COST: 'LOWEST_COST', // lowest estimated gateway fee first
	PRIORITY: 'PRIORITY', // explicit order (rule gatewayOrder, then gateway.priority)
	WEIGHTED: 'WEIGHTED', // weighted blend of success rate, cost, latency and priority
});

/** Where the strategy of a decision came from. */
const RoutingSource = Object.freeze({
	REQUEST_OVERRIDE: 'REQUEST_OVERRIDE',
	RULE: 'RULE',
	MERCHANT_DEFAULT: 'MERCHANT_DEFAULT',
	PLATFORM_DEFAULT: 'PLATFORM_DEFAULT',
});

/** Why a gateway was not a candidate (RoutingDecision.rejected[].reason). */
const RoutingRejectionReason = Object.freeze({
	EXCLUDED_BY_REQUEST: 'EXCLUDED_BY_REQUEST',
	GATEWAY_DISABLED: 'GATEWAY_DISABLED',
	GATEWAY_NOT_CONFIGURED: 'GATEWAY_NOT_CONFIGURED',
	NOT_ENABLED_FOR_MERCHANT: 'NOT_ENABLED_FOR_MERCHANT',
	BLOCKED_BY_RULE: 'BLOCKED_BY_RULE',
	NOT_ALLOWED_BY_RULE: 'NOT_ALLOWED_BY_RULE',
	METHOD_NOT_SUPPORTED: 'METHOD_NOT_SUPPORTED',
	CURRENCY_NOT_SUPPORTED: 'CURRENCY_NOT_SUPPORTED',
	AMOUNT_OUT_OF_RANGE: 'AMOUNT_OUT_OF_RANGE',
	GATEWAY_DOWN: 'GATEWAY_DOWN',
	CIRCUIT_OPEN: 'CIRCUIT_OPEN',
});

/** Default weights of the WEIGHTED strategy (each 0-100). */
const DefaultRoutingWeights = Object.freeze({ successRate: 50, cost: 30, latency: 10, priority: 10 });

module.exports = { RoutingStrategy, RoutingSource, RoutingRejectionReason, DefaultRoutingWeights };
