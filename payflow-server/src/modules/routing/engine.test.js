const engine = require('./engine.js');
const { DEFAULT_SIM_GATEWAYS } = require('../../../tests/fixtures/simulatedGateway');
const config = require('../../config.js');
const { CircuitState, HealthStatus } = require('../../types/gatewayOutcome.js');
const { RoutingRejectionReason, RoutingSource, RoutingStrategy } = require('../../types/routingStrategy.js');
const { emptyStats } = require('../gateway/metrics.js');

const NOW = new Date('2026-06-01T10:00:00.000Z');

/** The three simulated (test fixture) gateways as stored documents (healthy, closed circuits). */
function fixtureGateways(overrides = {}) {
	return DEFAULT_SIM_GATEWAYS.map((gateway) => ({
		...JSON.parse(JSON.stringify(gateway)),
		health: { status: HealthStatus.UP, lastLatencyMs: null },
		circuit: { state: CircuitState.CLOSED, consecutiveFailures: 0, nextProbeAt: null },
		...(overrides[gateway.code] ?? {}),
	}));
}

/** Window stats: `success` of `n` resolved attempts with an average latency. */
function stats(success, n, avgLatencyMs) {
	return {
		...emptyStats(),
		attempts: n,
		success,
		declined: n - success,
		latencySumMs: avgLatencyMs * n,
		latencyCount: n,
	};
}

// sim_bravo: best success rate, mid fee, mid latency; sim_charlie: fastest, most expensive; sim_alpha: cheapest, slowest, weakest.
const STATS = new Map([
	['sim_bravo', stats(95, 100, 200)],
	['sim_charlie', stats(80, 100, 100)],
	['sim_alpha', stats(60, 100, 500)],
]);

const SETTINGS = { routing: { fallbackEnabled: true, maxAttempts: 3 } };

const VERIFIED_AT = new Date('2026-05-01T00:00:00.000Z');

/** The merchant's acquirer entries: ACTIVE and verified, priorities as the fixture's platform order. */
function acquirerList(overrides = {}) {
	return [
		{ gatewayCode: 'sim_bravo', title: 'Bravo', priority: 1 },
		{ gatewayCode: 'sim_charlie', title: 'Charlie', priority: 2 },
		{ gatewayCode: 'sim_alpha', title: 'Alpha', priority: 3 },
	]
		.map((entry) => ({ status: 'ACTIVE', verifiedAt: VERIFIED_AT, ...entry, ...(overrides[entry.gatewayCode] ?? {}) }))
		.filter((entry) => overrides[entry.gatewayCode] !== null);
}

/** INR 1,000.00 card payment: fees sim_bravo 2000, sim_charlie 3200, sim_alpha 1750. */
const CARD = { amount: 100000, currency: 'INR', method: 'card', cardNetwork: 'visa', excludeGateways: [] };

function rank(params = {}) {
	return engine.rankGateways({
		gateways: params.gateways ?? fixtureGateways(),
		settings: params.settings ?? SETTINGS,
		acquirers: params.acquirers ?? acquirerList(),
		rules: params.rules ?? [],
		input: { ...CARD, ...(params.input ?? {}) },
		statsByCode: params.statsByCode ?? STATS,
		now: params.now ?? NOW,
	});
}

const order = (decision) => decision.candidates.map((candidate) => candidate.gatewayCode);

function rule(fields) {
	return {
		_id: fields._id ?? `rule_${fields.name}`,
		merchantId: 'mer_a',
		enabled: true,
		priority: 100,
		conditions: { amountMin: null, amountMax: null, methods: [], currencies: [], cardNetworks: [] },
		strategy: RoutingStrategy.PRIORITY,
		preferredGateways: [],
		forcedGateways: [],
		blockedGateways: [],
		createdAt: new Date('2026-01-01T00:00:00.000Z'),
		...fields,
	};
}

describe('routing engine - manual priority on a fixed fixture', () => {
	it("without a rule, follows the merchant's acquirer priority whatever the metrics say", () => {
		// sim_alpha has the lowest fee, sim_charlie the lowest latency: neither changes the order.
		const decision = rank();
		expect(decision.strategy).toBe(RoutingStrategy.PRIORITY);
		expect(decision.source).toBe(RoutingSource.MERCHANT_PRIORITY);
		expect(decision.rule).toBeNull();
		expect(order(decision)).toEqual(['sim_bravo', 'sim_charlie', 'sim_alpha']);
		expect(decision.candidates.map((candidate) => candidate.score)).toEqual([1, 0.5, 0]);
		expect(decision.candidates.map((candidate) => candidate.rank)).toEqual([1, 2, 3]);
		expect(decision.candidates[0].reasons).toContain('Priority 1 (merchant acquirer "Bravo", priority 1)');
		expect(decision).not.toHaveProperty('weights');
	});

	it("the merchant's priority replaces the gateway's platform priority", () => {
		const decision = rank({
			acquirers: acquirerList({ sim_alpha: { priority: 1 }, sim_bravo: { priority: 7 }, sim_charlie: { priority: 5 } }),
		});
		expect(order(decision)).toEqual(['sim_alpha', 'sim_charlie', 'sim_bravo']);
		expect(decision.candidates.map((candidate) => candidate.priority)).toEqual([1, 5, 7]);
	});

	it('a gateway with a poor success rate keeps its priority position', () => {
		const decision = rank({
			statsByCode: new Map([
				['sim_bravo', stats(10, 100, 900)],
				['sim_charlie', stats(99, 100, 50)],
				['sim_alpha', stats(99, 100, 50)],
			]),
		});
		expect(order(decision)).toEqual(['sim_bravo', 'sim_charlie', 'sim_alpha']);
	});

	it('follows the preferred order of the matched rule, then the merchant priority', () => {
		const decision = rank({ rules: [rule({ name: 'order', preferredGateways: ['sim_alpha', 'sim_charlie'] })] });
		expect(decision.source).toBe(RoutingSource.RULE);
		expect(decision.rule.name).toBe('order');
		expect(order(decision)).toEqual(['sim_alpha', 'sim_charlie', 'sim_bravo']);
		expect(decision.candidates.map((candidate) => candidate.priority)).toEqual([1, 2, 3]);
	});

	it('a matched rule without a preferred order keeps the merchant priority', () => {
		const decision = rank({ rules: [rule({ name: 'no-order', blockedGateways: ['sim_charlie'] })] });
		expect(decision.source).toBe(RoutingSource.RULE);
		expect(order(decision)).toEqual(['sim_bravo', 'sim_alpha']);
	});

	it('smooths small samples in the reported success rate', () => {
		// sim_alpha: 2 of 2 (raw 100 %) - sim_bravo: 190 of 200 (raw 95 %)
		const decision = rank({
			statsByCode: new Map([
				['sim_bravo', stats(190, 200, 200)],
				['sim_alpha', stats(2, 2, 200)],
				['sim_charlie', emptyStats()],
			]),
		});
		const alpha = decision.candidates.find((candidate) => candidate.gatewayCode === 'sim_alpha');
		const charlie = decision.candidates.find((candidate) => candidate.gatewayCode === 'sim_charlie');
		expect(alpha.successRate).toBe(0.9167); // (2 + 9) / 12
		expect(charlie.successRate).toBe(config.routing.priorSuccessRate); // no traffic = the prior
		expect(charlie.sampleSize).toBe(0);
	});

	it('every candidate explains its position and reports success rate, fee and latency', () => {
		const [first] = rank().candidates;
		expect(first.reasons[0]).toBe('PRIORITY: position 1 of 3');
		expect(first.reasons.join(' | ')).toMatch(/Success rate 94.55%/);
		expect(first.reasons.join(' | ')).toMatch(/Estimated fee INR 20.00 \(200 bps\)/);
		expect(first.reasons.join(' | ')).toMatch(/Average latency 200 ms/);
		expect(rank().candidates.map((candidate) => candidate.estimatedFee)).toEqual([2000, 3200, 1750]);
	});

	it('identical priorities are ordered by gateway code, whatever the input order', () => {
		const clones = fixtureGateways();
		const expected = ['sim_alpha', 'sim_bravo', 'sim_charlie'];
		for (const permutation of [clones, [...clones].reverse(), [clones[1], clones[2], clones[0]]]) {
			const decision = rank({
				gateways: permutation,
				acquirers: acquirerList({
					sim_alpha: { priority: 1 },
					sim_bravo: { priority: 1 },
					sim_charlie: { priority: 1 },
				}),
			});
			expect(order(decision)).toEqual(expected);
		}
	});
});

describe('routing engine - rules', () => {
	it('evaluates rules by priority; the first match wins and non-matching rules are skipped', () => {
		const rules = [
			rule({ name: 'upi-only', priority: 1, conditions: { methods: ['upi'] } }),
			rule({ name: 'big', priority: 20, conditions: { amountMin: 50000 } }),
			rule({ name: 'cards', priority: 10, conditions: { methods: ['card'] } }),
		];
		const selected = engine.selectRule(rules, CARD);
		expect(selected.name).toBe('cards');
		expect(rank({ rules }).rule.name).toBe('cards');
		expect(rank({ rules, input: { method: 'netbanking', cardNetwork: null } }).rule.name).toBe('big');
		expect(rank({ rules, input: { amount: 1000, method: 'netbanking', cardNetwork: null } }).rule).toBeNull();
	});

	it("at equal priority a merchant's rule wins over a global rule, then the older rule", () => {
		const global = rule({ name: 'global', merchantId: null, priority: 5, createdAt: new Date('2025-01-01') });
		const newer = rule({ name: 'newer', priority: 5, createdAt: new Date('2026-03-01') });
		const older = rule({ name: 'older', priority: 5, createdAt: new Date('2026-02-01') });
		expect(engine.sortRules([global, newer, older]).map((entry) => entry.name)).toEqual(['older', 'newer', 'global']);
		expect(engine.selectRule([global, newer], CARD).name).toBe('newer');
		expect(engine.selectRule([global], CARD).name).toBe('global');
	});

	it('amount bounds are inclusive; every set condition must hold', () => {
		const bounded = rule({ name: 'b', conditions: { amountMin: 1000, amountMax: 2000, currencies: ['INR'] } });
		expect(engine.ruleMatches(bounded, { ...CARD, amount: 1000 })).toBe(true);
		expect(engine.ruleMatches(bounded, { ...CARD, amount: 2000 })).toBe(true);
		expect(engine.ruleMatches(bounded, { ...CARD, amount: 2001 })).toBe(false);
		expect(engine.ruleMatches(bounded, { ...CARD, amount: 1500, currency: 'USD' })).toBe(false);
	});

	it('a card-network rule never matches a payment without a network', () => {
		const visa = rule({ name: 'visa', conditions: { cardNetworks: ['visa'] } });
		expect(engine.ruleMatches(visa, CARD)).toBe(true);
		expect(engine.ruleMatches(visa, { ...CARD, cardNetwork: 'rupay' })).toBe(false);
		expect(engine.ruleMatches(visa, { ...CARD, cardNetwork: null })).toBe(false);
	});

	it('blocked gateways are rejected with the rule named', () => {
		const decision = rank({ rules: [rule({ name: 'no-charlie', blockedGateways: ['sim_charlie'] })] });
		expect(decision.rule.name).toBe('no-charlie');
		expect(order(decision)).toEqual(['sim_bravo', 'sim_alpha']);
		expect(decision.rejected).toEqual([
			{
				gatewayCode: 'sim_charlie',
				reason: RoutingRejectionReason.BLOCKED_BY_RULE,
				detail: 'Blocked by rule "no-charlie"',
			},
		]);
	});

	it('forced gateways are the only ones allowed', () => {
		const decision = rank({ rules: [rule({ name: 'only-alpha', forcedGateways: ['sim_alpha'] })] });
		expect(order(decision)).toEqual(['sim_alpha']);
		expect(decision.rejected.map((entry) => entry.reason)).toEqual([
			RoutingRejectionReason.NOT_ALLOWED_BY_RULE,
			RoutingRejectionReason.NOT_ALLOWED_BY_RULE,
		]);
	});
});

describe('routing engine - eligibility', () => {
	const reasonOf = (decision, code) => decision.rejected.find((entry) => entry.gatewayCode === code)?.reason;

	it('rejects gateways for each contract reason', () => {
		expect(reasonOf(rank({ input: { excludeGateways: ['sim_alpha'] } }), 'sim_alpha')).toBe(
			RoutingRejectionReason.EXCLUDED_BY_REQUEST
		);
		expect(reasonOf(rank({ gateways: fixtureGateways({ sim_alpha: { enabled: false } }) }), 'sim_alpha')).toBe(
			RoutingRejectionReason.GATEWAY_DISABLED
		);
		const unconfigured = rank({
			gateways: fixtureGateways({ sim_alpha: { configured: false, configurationStatus: 'not configured' } }),
		});
		expect(reasonOf(unconfigured, 'sim_alpha')).toBe(RoutingRejectionReason.GATEWAY_NOT_CONFIGURED);
		expect(unconfigured.rejected.find((entry) => entry.gatewayCode === 'sim_alpha').detail).toMatch(/not configured/);
		expect(reasonOf(rank({ acquirers: acquirerList({ sim_alpha: null }) }), 'sim_alpha')).toBe(
			RoutingRejectionReason.NO_MERCHANT_ACQUIRER
		);
		expect(reasonOf(rank({ input: { method: 'upi', cardNetwork: null } }), 'sim_charlie')).toBe(
			RoutingRejectionReason.METHOD_NOT_SUPPORTED
		);
		expect(reasonOf(rank({ input: { currency: 'USD' } }), 'sim_bravo')).toBe(
			RoutingRejectionReason.CURRENCY_NOT_SUPPORTED
		);
		expect(reasonOf(rank({ input: { amount: 1000 } }), 'sim_charlie')).toBe(RoutingRejectionReason.AMOUNT_OUT_OF_RANGE);
		expect(
			reasonOf(
				rank({ gateways: fixtureGateways({ sim_alpha: { health: { status: HealthStatus.DOWN } } }) }),
				'sim_alpha'
			)
		).toBe(RoutingRejectionReason.GATEWAY_DOWN);
		const open = {
			state: CircuitState.OPEN,
			nextProbeAt: new Date(NOW.getTime() + 1000),
			reason: '5 consecutive failures',
		};
		expect(reasonOf(rank({ gateways: fixtureGateways({ sim_alpha: { circuit: open } }) }), 'sim_alpha')).toBe(
			RoutingRejectionReason.CIRCUIT_OPEN
		);
	});

	it("only the merchant's ACTIVE, verified acquirer entries are eligible, and only with payments on", () => {
		const detailOf = (decision, code) => decision.rejected.find((entry) => entry.gatewayCode === code);
		const decision = rank({
			acquirers: acquirerList({
				sim_alpha: null,
				sim_bravo: { status: 'DISABLED' },
				sim_charlie: { verifiedAt: null },
			}),
		});
		expect(decision.candidates).toEqual([]);
		expect(detailOf(decision, 'sim_alpha')).toEqual({
			gatewayCode: 'sim_alpha',
			reason: RoutingRejectionReason.NO_MERCHANT_ACQUIRER,
			detail: 'No acquirer entry for this merchant',
		});
		expect(detailOf(decision, 'sim_bravo').detail).toBe("The merchant's acquirer entry is disabled");
		expect(detailOf(decision, 'sim_charlie').detail).toBe(
			"The merchant's credentials for this acquirer are not verified"
		);

		const paymentsOff = rank({ settings: { ...SETTINGS, paymentsEnabled: false } });
		expect(paymentsOff.candidates).toEqual([]);
		expect(paymentsOff.rejected.map((entry) => entry.detail)).toEqual(
			Array(3).fill('Payments are turned off for this merchant')
		);
		// A gateway disabled on the platform keeps that reason: platform checks come first.
		expect(
			reasonOf(rank({ gateways: fixtureGateways({ sim_alpha: { enabled: false } }), acquirers: [] }), 'sim_alpha')
		).toBe(RoutingRejectionReason.GATEWAY_DISABLED);
	});

	it('the first failing check decides the reason', () => {
		const decision = rank({
			gateways: fixtureGateways({ sim_charlie: { enabled: false } }),
			input: { method: 'upi', cardNetwork: null, excludeGateways: ['sim_charlie'] },
		});
		expect(reasonOf(decision, 'sim_charlie')).toBe(RoutingRejectionReason.EXCLUDED_BY_REQUEST);
	});

	it('a fee of null means the method is not offered', () => {
		const gateways = fixtureGateways();
		gateways.find((gateway) => gateway.code === 'sim_alpha').fees.card = null;
		expect(reasonOf(rank({ gateways }), 'sim_alpha')).toBe(RoutingRejectionReason.METHOD_NOT_SUPPORTED);
	});

	it('an open circuit past its probe time is a probe ranked after every closed circuit', () => {
		const due = { state: CircuitState.OPEN, nextProbeAt: new Date(NOW.getTime() - 1), reason: 'x' };
		const decision = rank({ gateways: fixtureGateways({ sim_bravo: { circuit: due } }) });
		expect(order(decision)).toEqual(['sim_charlie', 'sim_alpha', 'sim_bravo']);
		expect(decision.candidates[2]).toMatchObject({ circuitState: CircuitState.OPEN });
		expect(decision.candidates[2].reasons.join(' ')).toMatch(/probe/);
		expect(decision.probes).toEqual(['sim_bravo']);

		const halfOpen = rank({
			gateways: fixtureGateways({ sim_bravo: { circuit: { state: CircuitState.HALF_OPEN } } }),
		});
		expect(order(halfOpen)).toEqual(['sim_charlie', 'sim_alpha', 'sim_bravo']);
	});

	it('a DEGRADED gateway keeps its priority position', () => {
		const decision = rank({
			gateways: fixtureGateways({ sim_bravo: { health: { status: HealthStatus.DEGRADED } } }),
		});
		expect(order(decision)).toEqual(['sim_bravo', 'sim_charlie', 'sim_alpha']);
		expect(decision.candidates[0].score).toBe(1);
		expect(decision.candidates[0].reasons).toContain('Health DEGRADED: kept at its priority position');
	});

	it("the request's preferred gateway moves to rank 1 only when it is eligible", () => {
		expect(order(rank({ input: { preferredGateway: 'sim_alpha' } }))[0]).toBe('sim_alpha');
		const ineligible = rank({ input: { preferredGateway: 'sim_charlie', method: 'upi', cardNetwork: null } });
		expect(order(ineligible)).toEqual(['sim_bravo', 'sim_alpha']);
	});

	it('every gateway down -> no candidates, every reason reported', () => {
		const down = { health: { status: HealthStatus.DOWN } };
		const decision = rank({ gateways: fixtureGateways({ sim_bravo: down, sim_charlie: down, sim_alpha: down }) });
		expect(decision.candidates).toEqual([]);
		expect(decision.rejected).toHaveLength(3);
		expect(new Set(decision.rejected.map((entry) => entry.reason))).toEqual(
			new Set([RoutingRejectionReason.GATEWAY_DOWN])
		);
	});
});
