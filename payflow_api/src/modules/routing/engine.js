const config = require('../../config.js');
const { calcFee, effectiveBps, formatMinor } = require('../../shared/utils/money.js');
const { CircuitState, HealthStatus } = require('../../types/gatewayOutcome.js');
const {
	DefaultRoutingWeights,
	RoutingRejectionReason,
	RoutingSource,
	RoutingStrategy,
} = require('../../types/routingStrategy.js');
const { isBlocking, isProbeDue } = require('../gateway/circuitBreaker.js');
const { averageLatency, emptyStats, resolvedCount, round4, smoothedSuccessRate } = require('../gateway/metrics.js');

/**
 * The pure part of smart routing (docs/CONTRACT.md 12.2): rule matching, eligibility, scoring and
 * ranking. No database access and no clock of its own, so every decision can be reproduced from
 * a fixture. routing/service.js loads the inputs and stores the side effects.
 */

const STRATEGIES = Object.values(RoutingStrategy);
const WEIGHT_KEYS = ['successRate', 'cost', 'latency', 'priority'];

/** @returns {string} 0.9412 -> "94.12%" */
const percent = (rate) => `${(Math.round(rate * 10000) / 100).toFixed(2)}%`;

/**
 * @param {object} rule RoutingRule (lean)
 * @param {{ amount: number, currency: string, method: string, cardNetwork?: string|null }} input
 * @returns {boolean} true when every condition that is set holds
 */
function ruleMatches(rule, input) {
	const conditions = rule?.conditions ?? {};
	if (conditions.amountMin != null && input.amount < conditions.amountMin) return false;
	if (conditions.amountMax != null && input.amount > conditions.amountMax) return false;
	if (conditions.methods?.length > 0 && !conditions.methods.includes(input.method)) return false;
	if (conditions.currencies?.length > 0 && !conditions.currencies.includes(input.currency)) return false;
	if (conditions.cardNetworks?.length > 0) {
		// A rule about card networks never matches a payment that has none.
		if (!input.cardNetwork || !conditions.cardNetworks.includes(input.cardNetwork)) return false;
	}
	return true;
}

/**
 * Evaluation order: priority ascending, a merchant's own rules before global ones at equal
 * priority, then oldest first (id as the final, stable tie-break).
 * @param {object[]} rules
 * @returns {object[]} a new, sorted array
 */
function sortRules(rules) {
	const time = (rule) => (rule.createdAt ? new Date(rule.createdAt).getTime() : 0);
	return [...rules].sort(
		(a, b) =>
			(a.priority ?? 100) - (b.priority ?? 100) ||
			(a.merchantId == null ? 1 : 0) - (b.merchantId == null ? 1 : 0) ||
			time(a) - time(b) ||
			String(a._id).localeCompare(String(b._id))
	);
}

/**
 * @param {object[]} rules enabled rules of the merchant and the global ones (any order)
 * @param {object} input RoutingInput
 * @returns {object|null} the first matching rule
 */
function selectRule(rules, input) {
	return sortRules(rules).find((rule) => ruleMatches(rule, input)) ?? null;
}

/**
 * Strategy resolution: request override -> matched rule -> merchant default -> platform default.
 * @returns {{ strategy: string, source: string }}
 */
function resolveStrategy(input, rule, settings) {
	if (STRATEGIES.includes(input.strategyOverride)) {
		return { strategy: input.strategyOverride, source: RoutingSource.REQUEST_OVERRIDE };
	}
	if (rule && STRATEGIES.includes(rule.strategy)) return { strategy: rule.strategy, source: RoutingSource.RULE };
	const merchantDefault = settings?.routing?.defaultStrategy;
	if (STRATEGIES.includes(merchantDefault))
		return { strategy: merchantDefault, source: RoutingSource.MERCHANT_DEFAULT };
	const platformDefault = STRATEGIES.includes(config.routing.defaultStrategy)
		? config.routing.defaultStrategy
		: RoutingStrategy.SUCCESS_RATE;
	return { strategy: platformDefault, source: RoutingSource.PLATFORM_DEFAULT };
}

/** @returns {boolean} weights object with numeric keys summing to more than 0 */
function usableWeights(weights) {
	if (!weights || typeof weights !== 'object') return false;
	return WEIGHT_KEYS.reduce((sum, key) => sum + (Number(weights[key]) || 0), 0) > 0;
}

/**
 * Weights of the WEIGHTED strategy: the rule's, else the merchant's, else the defaults.
 * @returns {{ successRate: number, cost: number, latency: number, priority: number }}
 */
function resolveWeights(rule, settings) {
	const source = [rule?.weights, settings?.routing?.weights, DefaultRoutingWeights].find(usableWeights);
	return Object.fromEntries(WEIGHT_KEYS.map((key) => [key, Number(source[key]) || 0]));
}

/**
 * The eligibility checks of docs/CONTRACT.md 12.2, in order. The first that fails decides.
 * @returns {{ reason: string, detail: string }|null} null = eligible
 */
function rejectionOf(gateway, { input, settings, rule, now }) {
	const code = gateway.code;
	const reject = (reason, detail) => ({ reason, detail });
	const enabledForMerchant = settings?.routing?.enabledGateways ?? [];

	if ((input.excludeGateways ?? []).includes(code)) {
		return reject(RoutingRejectionReason.EXCLUDED_BY_REQUEST, 'Excluded by the request');
	}
	if (gateway.enabled === false) return reject(RoutingRejectionReason.GATEWAY_DISABLED, 'Disabled on the platform');
	if (gateway.configured === false) {
		return reject(
			RoutingRejectionReason.GATEWAY_NOT_CONFIGURED,
			gateway.configurationStatus ? `Not usable: ${gateway.configurationStatus}` : 'No client or credentials configured'
		);
	}
	if (enabledForMerchant.length > 0 && !enabledForMerchant.includes(code)) {
		return reject(RoutingRejectionReason.NOT_ENABLED_FOR_MERCHANT, "Not in the merchant's enabled gateways");
	}
	if (rule?.blockedGateways?.includes(code)) {
		return reject(RoutingRejectionReason.BLOCKED_BY_RULE, `Blocked by rule "${rule.name}"`);
	}
	if (rule?.forcedGateways?.length > 0 && !rule.forcedGateways.includes(code)) {
		return reject(
			RoutingRejectionReason.NOT_ALLOWED_BY_RULE,
			`Rule "${rule.name}" only allows ${rule.forcedGateways.join(', ')}`
		);
	}
	if (!gateway.supportedMethods?.includes(input.method) || !gateway.fees?.[input.method]) {
		return reject(RoutingRejectionReason.METHOD_NOT_SUPPORTED, `Does not support ${input.method} payments`);
	}
	if (!gateway.supportedCurrencies?.includes(input.currency)) {
		return reject(RoutingRejectionReason.CURRENCY_NOT_SUPPORTED, `Does not support ${input.currency}`);
	}
	const min = gateway.limits?.minAmount ?? 0;
	const max = gateway.limits?.maxAmount ?? Number.MAX_SAFE_INTEGER;
	if (input.amount < min || input.amount > max) {
		return reject(
			RoutingRejectionReason.AMOUNT_OUT_OF_RANGE,
			`Amount ${formatMinor(input.amount, input.currency)} is outside ${formatMinor(min, input.currency)} - ${formatMinor(max, input.currency)}`
		);
	}
	if (gateway.health?.status === HealthStatus.DOWN) {
		return reject(RoutingRejectionReason.GATEWAY_DOWN, 'Health checks report the gateway DOWN');
	}
	if (isBlocking(gateway.circuit, now)) {
		const until = gateway.circuit.nextProbeAt ? new Date(gateway.circuit.nextProbeAt).toISOString() : 'unknown';
		return reject(
			RoutingRejectionReason.CIRCUIT_OPEN,
			`Circuit open until ${until} (${gateway.circuit.reason ?? 'failures'})`
		);
	}
	return null;
}

/** @private 1 - (value - min) / (max - min); a zero range scores everybody 1 */
function normalizedLowIsGood(value, min, max) {
	return max === min ? 1 : 1 - (value - min) / (max - min);
}

/** @private comparator of the strategy's tie-break (after equal rounded scores) */
function tieBreak(strategy) {
	const byPriority = (a, b) => a.priority - b.priority;
	if (strategy === RoutingStrategy.SUCCESS_RATE) {
		return (a, b) => a.estimatedFee - b.estimatedFee || byPriority(a, b);
	}
	if (strategy === RoutingStrategy.LOWEST_COST) {
		return (a, b) => b.successRateRaw - a.successRateRaw || byPriority(a, b);
	}
	if (strategy === RoutingStrategy.WEIGHTED) return byPriority;
	return () => 0;
}

/** @private one line explaining the strategy's score */
function scoreReason(strategy, entry, weights) {
	switch (strategy) {
		case RoutingStrategy.SUCCESS_RATE:
			return `SUCCESS_RATE: score = smoothed success rate ${entry.successRate}`;
		case RoutingStrategy.LOWEST_COST:
			return `LOWEST_COST: score ${round4(entry.costScore)} (0 = most expensive eligible gateway, 1 = cheapest)`;
		case RoutingStrategy.PRIORITY:
			return `PRIORITY: score ${round4(entry.priorityScore)} from priority position ${entry.position}`;
		default:
			return (
				`WEIGHTED: success ${round4(entry.successScore)} x ${weights.successRate}, cost ${round4(entry.costScore)} x ${weights.cost}, ` +
				`latency ${round4(entry.latencyScore)} x ${weights.latency}, priority ${round4(entry.priorityScore)} x ${weights.priority}`
			);
	}
}

/**
 * Ranks the gateways for one payment.
 *
 * @param {object} params
 * @param {object[]} params.gateways        every gateway document (lean)
 * @param {object|null} params.settings     MerchantSettings (lean)
 * @param {object[]} params.rules           enabled rules of the merchant + global rules
 * @param {object} params.input             RoutingInput (docs/CONTRACT.md 9.2)
 * @param {Map<string, import('../gateway/metrics').WindowStats>} params.statsByCode
 *        metrics of the routing window per gateway, for the payment's method
 * @param {Date} params.now
 * @returns {{ strategy: string, source: string, rule: object|null, weights: object|null,
 *             candidates: object[], rejected: object[], probes: string[] }}
 *          candidates are RoutingCandidate objects (rank order); probes = codes ranked as circuit probes
 */
function rankGateways({ gateways, settings, rules, input, statsByCode, now }) {
	const rule = selectRule(rules ?? [], input);
	const { strategy, source } = resolveStrategy(input, rule, settings);
	const weights = strategy === RoutingStrategy.WEIGHTED ? resolveWeights(rule, settings) : null;
	const preferredByRule = rule?.preferredGateways ?? [];

	const rejected = [];
	const eligible = [];
	for (const gateway of [...gateways].sort((a, b) => a.code.localeCompare(b.code))) {
		const rejection = rejectionOf(gateway, { input, settings, rule, now });
		if (rejection) rejected.push({ gatewayCode: gateway.code, ...rejection });
		else eligible.push(gateway);
	}

	// Raw numbers per eligible gateway.
	const entries = eligible.map((gateway) => {
		const stats = statsByCode?.get(gateway.code) ?? emptyStats();
		const estimatedFee = calcFee(input.amount, gateway.fees[input.method]);
		const rulePosition = preferredByRule.indexOf(gateway.code);
		const successRateRaw = smoothedSuccessRate(stats);
		return {
			gateway,
			gatewayCode: gateway.code,
			successRateRaw,
			successRate: round4(successRateRaw),
			sampleSize: resolvedCount(stats),
			avgLatencyMs: averageLatency(stats, gateway.health?.lastLatencyMs ?? null),
			estimatedFee,
			costBps: effectiveBps(input.amount, estimatedFee),
			priority: rulePosition >= 0 ? rulePosition + 1 : preferredByRule.length + (gateway.priority ?? 100),
			preferredByRule: rulePosition >= 0,
			healthStatus: gateway.health?.status ?? HealthStatus.UP,
			circuitState: gateway.circuit?.state ?? CircuitState.CLOSED,
			isProbe: isProbeDue(gateway.circuit, now),
		};
	});

	// Normalized component scores over the eligible set.
	const fees = entries.map((entry) => entry.estimatedFee);
	const latencies = entries.map((entry) => entry.avgLatencyMs);
	const byPriority = [...entries].sort((a, b) => a.priority - b.priority || a.gatewayCode.localeCompare(b.gatewayCode));
	for (const entry of entries) {
		entry.position = byPriority.indexOf(entry) + 1;
		entry.successScore = entry.successRateRaw;
		entry.costScore = normalizedLowIsGood(entry.estimatedFee, Math.min(...fees), Math.max(...fees));
		entry.latencyScore = normalizedLowIsGood(entry.avgLatencyMs, Math.min(...latencies), Math.max(...latencies));
		entry.priorityScore = entries.length <= 1 ? 1 : 1 - (entry.position - 1) / (entries.length - 1);

		let score;
		if (strategy === RoutingStrategy.SUCCESS_RATE) score = entry.successScore;
		else if (strategy === RoutingStrategy.LOWEST_COST) score = entry.costScore;
		else if (strategy === RoutingStrategy.PRIORITY) score = entry.priorityScore;
		else {
			const total = WEIGHT_KEYS.reduce((sum, key) => sum + weights[key], 0);
			score =
				(weights.successRate * entry.successScore +
					weights.cost * entry.costScore +
					weights.latency * entry.latencyScore +
					weights.priority * entry.priorityScore) /
				total;
		}
		entry.degraded = entry.healthStatus === HealthStatus.DEGRADED;
		if (entry.degraded) score *= config.routing.degradedPenalty;
		entry.score = round4(score);
	}

	const breakTie = tieBreak(strategy);
	const ordered = [...entries].sort(
		(a, b) =>
			(a.isProbe ? 1 : 0) - (b.isProbe ? 1 : 0) ||
			b.score - a.score ||
			breakTie(a, b) ||
			a.gatewayCode.localeCompare(b.gatewayCode)
	);

	// The request's preferred gateway goes first when it is eligible.
	const preferredIndex = input.preferredGateway
		? ordered.findIndex((entry) => entry.gatewayCode === input.preferredGateway)
		: -1;
	if (preferredIndex > 0) ordered.unshift(...ordered.splice(preferredIndex, 1));

	const candidates = ordered.map((entry, index) => {
		const reasons = [
			scoreReason(strategy, entry, weights),
			`Success rate ${percent(entry.successRateRaw)} (smoothed over ${entry.sampleSize} resolved attempt${entry.sampleSize === 1 ? '' : 's'} in the last ${config.routing.windowMinutes} min)`,
			`Estimated fee ${formatMinor(entry.estimatedFee, input.currency)} (${entry.costBps} bps)`,
			`Average latency ${entry.avgLatencyMs} ms`,
			entry.preferredByRule
				? `Priority ${entry.priority} (position ${entry.priority} in rule "${rule.name}")`
				: `Priority ${entry.priority}`,
		];
		if (entry.degraded) reasons.push(`Health DEGRADED: score multiplied by ${config.routing.degradedPenalty}`);
		if (entry.isProbe) reasons.push('Circuit recovering: tried as a probe after the healthy gateways');
		if (index === 0 && preferredIndex > 0) reasons.push('Preferred by the request: moved to rank 1');
		return {
			gatewayCode: entry.gatewayCode,
			rank: index + 1,
			score: entry.score,
			successRate: entry.successRate,
			sampleSize: entry.sampleSize,
			avgLatencyMs: entry.avgLatencyMs,
			estimatedFee: entry.estimatedFee,
			costBps: entry.costBps,
			priority: entry.priority,
			healthStatus: entry.healthStatus,
			circuitState: entry.circuitState,
			reasons,
		};
	});

	return {
		strategy,
		source,
		rule,
		weights,
		candidates,
		rejected,
		probes: ordered.filter((entry) => entry.isProbe).map((entry) => entry.gatewayCode),
	};
}

module.exports = {
	WEIGHT_KEYS,
	ruleMatches,
	sortRules,
	selectRule,
	resolveStrategy,
	resolveWeights,
	usableWeights,
	rejectionOf,
	rankGateways,
};
