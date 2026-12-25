const config = require('../../config.js');
const { calcFee, effectiveBps, formatMinor } = require('../../shared/utils/money.js');
const { GatewayCredentialStatus } = require('../../types/gatewayCredentialStatus.js');
const { CircuitState, HealthStatus } = require('../../types/gatewayOutcome.js');
const { RoutingRejectionReason, RoutingSource, RoutingStrategy } = require('../../types/routingStrategy.js');
const { isBlocking, isProbeDue } = require('../gateway/circuitBreaker.js');
const { averageLatency, emptyStats, resolvedCount, round4, smoothedSuccessRate } = require('../gateway/metrics.js');
const { isRoutable } = require('../merchant/acquirers.js');

/**
 * The pure part of routing (docs/CONTRACT.md 12.2): rule matching, eligibility and ranking. No
 * database access and no clock of its own, so every decision can be reproduced from a fixture.
 * routing/service.js loads the inputs and stores the side effects.
 *
 * Routing is manual: the order is the matching rule's preferred gateways, then the merchant's
 * acquirer priority (the only order when no rule matches). Success rate, fee and latency are
 * reported in each candidate's reasons; they never change the order.
 */

// Priority of an entry stored without one (only before the boot migration ran): last.
const MAX_ACQUIRER_PRIORITY = 999;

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
 * What decided the order: the matched rule, else the merchant's acquirer priority.
 * @returns {{ strategy: string, source: string }}
 */
function resolveStrategy(rule) {
	return {
		strategy: RoutingStrategy.PRIORITY,
		source: rule ? RoutingSource.RULE : RoutingSource.MERCHANT_PRIORITY,
	};
}

/**
 * Why the merchant's acquirer list does not allow a gateway (payments turned off, no entry, entry
 * DISABLED, credentials never verified), or null when its entry is ACTIVE and verified.
 * @param {object|undefined} acquirer the merchant's entry for the gateway (lean, no secret)
 * @param {object|null} settings MerchantSettings
 * @returns {string|null} the detail of NO_MERCHANT_ACQUIRER
 */
function merchantAcquirerProblem(acquirer, settings) {
	if (settings?.paymentsEnabled === false) return 'Payments are turned off for this merchant';
	if (!acquirer) return 'No acquirer entry for this merchant';
	if (isRoutable(acquirer)) return null;
	if (acquirer.status !== GatewayCredentialStatus.ACTIVE) return "The merchant's acquirer entry is disabled";
	return "The merchant's credentials for this acquirer are not verified";
}

/**
 * The eligibility checks of docs/CONTRACT.md 12.2, in order. The first that fails decides.
 * @param {object} gateway
 * @param {{ input: object, settings: object|null, rule: object|null, now: Date,
 *           acquirers: Map<string, object> }} context acquirers = the merchant's entries by gateway code
 * @returns {{ reason: string, detail: string }|null} null = eligible
 */
function rejectionOf(gateway, { input, settings, rule, now, acquirers }) {
	const code = gateway.code;
	const reject = (reason, detail) => ({ reason, detail });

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
	const acquirerProblem = merchantAcquirerProblem(acquirers?.get(code), settings);
	if (acquirerProblem) return reject(RoutingRejectionReason.NO_MERCHANT_ACQUIRER, acquirerProblem);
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

/**
 * Ranks the gateways for one payment.
 *
 * @param {object} params
 * @param {object[]} params.gateways        every gateway document (lean)
 * @param {object|null} params.settings     MerchantSettings (lean)
 * @param {object[]} params.acquirers       the merchant's acquirer entries (lean, no secret):
 *        only ACTIVE, verified entries are eligible, and their `priority` is the gateway's priority
 * @param {object[]} params.rules           enabled rules of the merchant + global rules
 * @param {object} params.input             RoutingInput (docs/CONTRACT.md 9.2)
 * @param {Map<string, import('../gateway/metrics').WindowStats>} params.statsByCode
 *        metrics of the routing window per gateway, for the payment's method
 * @param {Date} params.now
 * @returns {{ strategy: string, source: string, rule: object|null,
 *             candidates: object[], rejected: object[], probes: string[] }}
 *          candidates are RoutingCandidate objects (rank order); probes = codes ranked as circuit probes
 */
function rankGateways({ gateways, settings, acquirers, rules, input, statsByCode, now }) {
	const rule = selectRule(rules ?? [], input);
	const { strategy, source } = resolveStrategy(rule);
	const preferredByRule = rule?.preferredGateways ?? [];
	const acquirerByCode = new Map((acquirers ?? []).map((entry) => [entry.gatewayCode, entry]));

	const rejected = [];
	const eligible = [];
	for (const gateway of [...gateways].sort((a, b) => a.code.localeCompare(b.code))) {
		const rejection = rejectionOf(gateway, { input, settings, rule, now, acquirers: acquirerByCode });
		if (rejection) rejected.push({ gatewayCode: gateway.code, ...rejection });
		else eligible.push(gateway);
	}

	// Raw numbers per eligible gateway.
	const entries = eligible.map((gateway) => {
		const stats = statsByCode?.get(gateway.code) ?? emptyStats();
		const estimatedFee = calcFee(input.amount, gateway.fees[input.method]);
		const rulePosition = preferredByRule.indexOf(gateway.code);
		const successRateRaw = smoothedSuccessRate(stats);
		const acquirer = acquirerByCode.get(gateway.code);
		return {
			gateway,
			gatewayCode: gateway.code,
			acquirerTitle: acquirer.title ?? gateway.code,
			merchantPriority: acquirer.priority ?? MAX_ACQUIRER_PRIORITY,
			successRateRaw,
			successRate: round4(successRateRaw),
			sampleSize: resolvedCount(stats),
			avgLatencyMs: averageLatency(stats, gateway.health?.lastLatencyMs ?? null),
			estimatedFee,
			costBps: effectiveBps(input.amount, estimatedFee),
			priority:
				rulePosition >= 0 ? rulePosition + 1 : preferredByRule.length + (acquirer.priority ?? MAX_ACQUIRER_PRIORITY),
			preferredByRule: rulePosition >= 0,
			healthStatus: gateway.health?.status ?? HealthStatus.UP,
			circuitState: gateway.circuit?.state ?? CircuitState.CLOSED,
			isProbe: isProbeDue(gateway.circuit, now),
		};
	});

	// Position by priority (gateway code as the stable tie-break); the score is that position,
	// normalized: 1 for the first, 0 for the last.
	const byPriority = [...entries].sort((a, b) => a.priority - b.priority || a.gatewayCode.localeCompare(b.gatewayCode));
	for (const entry of entries) {
		entry.position = byPriority.indexOf(entry) + 1;
		entry.score = round4(entries.length <= 1 ? 1 : 1 - (entry.position - 1) / (entries.length - 1));
		entry.degraded = entry.healthStatus === HealthStatus.DEGRADED;
	}

	// Circuit probes go after the healthy gateways; otherwise the priority order stands.
	const ordered = [...entries].sort((a, b) => (a.isProbe ? 1 : 0) - (b.isProbe ? 1 : 0) || a.position - b.position);

	// The request's preferred gateway goes first when it is eligible.
	const preferredIndex = input.preferredGateway
		? ordered.findIndex((entry) => entry.gatewayCode === input.preferredGateway)
		: -1;
	if (preferredIndex > 0) ordered.unshift(...ordered.splice(preferredIndex, 1));

	const candidates = ordered.map((entry, index) => {
		const reasons = [
			`PRIORITY: position ${entry.position} of ${entries.length}`,
			`Success rate ${percent(entry.successRateRaw)} (smoothed over ${entry.sampleSize} resolved attempt${entry.sampleSize === 1 ? '' : 's'} in the last ${config.routing.windowMinutes} min)`,
			`Estimated fee ${formatMinor(entry.estimatedFee, input.currency)} (${entry.costBps} bps)`,
			`Average latency ${entry.avgLatencyMs} ms`,
			entry.preferredByRule
				? `Priority ${entry.priority} (position ${entry.priority} in rule "${rule.name}")`
				: `Priority ${entry.priority} (merchant acquirer "${entry.acquirerTitle}", priority ${entry.merchantPriority}${preferredByRule.length > 0 ? `, after the rule's ${preferredByRule.length} preferred gateway(s)` : ''})`,
		];
		if (entry.degraded) reasons.push('Health DEGRADED: kept at its priority position');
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
		candidates,
		rejected,
		probes: ordered.filter((entry) => entry.isProbe).map((entry) => entry.gatewayCode),
	};
}

module.exports = {
	ruleMatches,
	sortRules,
	selectRule,
	resolveStrategy,
	rejectionOf,
	merchantAcquirerProblem,
	rankGateways,
};
