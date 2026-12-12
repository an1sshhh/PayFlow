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

const SETTINGS = {
	routing: {
		defaultStrategy: RoutingStrategy.SUCCESS_RATE,
		weights: { successRate: 50, cost: 30, latency: 10, priority: 10 },
		enabledGateways: [],
	},
};

/** INR 1,000.00 card payment: fees sim_bravo 2000, sim_charlie 3200, sim_alpha 1750. */
const CARD = { amount: 100000, currency: 'INR', method: 'card', cardNetwork: 'visa', excludeGateways: [] };

function rank(params = {}) {
	return engine.rankGateways({
		gateways: params.gateways ?? fixtureGateways(),
		settings: params.settings ?? SETTINGS,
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
		strategy: RoutingStrategy.SUCCESS_RATE,
		preferredGateways: [],
		forcedGateways: [],
		blockedGateways: [],
		weights: null,
		createdAt: new Date('2026-01-01T00:00:00.000Z'),
		...fields,
	};
}

describe('routing engine - strategies on a fixed fixture', () => {
	it('SUCCESS_RATE ranks by smoothed success rate', () => {
		const decision = rank({ input: { strategyOverride: RoutingStrategy.SUCCESS_RATE } });
		expect(order(decision)).toEqual(['sim_bravo', 'sim_charlie', 'sim_alpha']);
		// (95 + 0.9 * 10) / (100 + 10)
		expect(decision.candidates[0]).toMatchObject({ score: 0.9455, successRate: 0.9455, sampleSize: 100, rank: 1 });
		expect(decision.source).toBe(RoutingSource.REQUEST_OVERRIDE);
	});

	it('LOWEST_COST ranks by the estimated fee for this amount and method', () => {
		const decision = rank({ input: { strategyOverride: RoutingStrategy.LOWEST_COST } });
		expect(order(decision)).toEqual(['sim_alpha', 'sim_bravo', 'sim_charlie']);
		expect(decision.candidates.map((candidate) => candidate.estimatedFee)).toEqual([1750, 2000, 3200]);
		expect(decision.candidates.map((candidate) => candidate.costBps)).toEqual([175, 200, 320]);
		expect(decision.candidates.map((candidate) => candidate.score)).toEqual([1, 0.8276, 0]);
	});

	it('PRIORITY follows the gateway priority', () => {
		const decision = rank({ input: { strategyOverride: RoutingStrategy.PRIORITY } });
		expect(order(decision)).toEqual(['sim_bravo', 'sim_charlie', 'sim_alpha']);
		expect(decision.candidates.map((candidate) => candidate.score)).toEqual([1, 0.5, 0]);
	});

	it('PRIORITY follows the preferred order of the matched rule', () => {
		const decision = rank({
			rules: [
				rule({ name: 'order', strategy: RoutingStrategy.PRIORITY, preferredGateways: ['sim_alpha', 'sim_charlie'] }),
			],
		});
		expect(order(decision)).toEqual(['sim_alpha', 'sim_charlie', 'sim_bravo']);
		expect(decision.candidates.map((candidate) => candidate.priority)).toEqual([1, 2, 3]);
	});

	it('WEIGHTED blends the four scores with the merchant weights', () => {
		const decision = rank({ input: { strategyOverride: RoutingStrategy.WEIGHTED } });
		// sim_bravo (50*.9455 + 30*.8276 + 10*.75 + 10*1) / 100 = 0.8960, sim_alpha 0.6136, sim_charlie 0.5545
		expect(order(decision)).toEqual(['sim_bravo', 'sim_alpha', 'sim_charlie']);
		expect(decision.candidates.map((candidate) => candidate.score)).toEqual([0.896, 0.6136, 0.5545]);
		expect(decision.weights).toEqual({ successRate: 50, cost: 30, latency: 10, priority: 10 });
	});

	it('WEIGHTED with latency-only weights from a rule picks the fastest gateway', () => {
		const decision = rank({
			rules: [
				rule({
					name: 'fast',
					strategy: RoutingStrategy.WEIGHTED,
					weights: { successRate: 0, cost: 0, latency: 100, priority: 0 },
				}),
			],
		});
		expect(order(decision)).toEqual(['sim_charlie', 'sim_bravo', 'sim_alpha']);
		expect(decision.weights).toEqual({ successRate: 0, cost: 0, latency: 100, priority: 0 });
		expect(decision.source).toBe(RoutingSource.RULE);
	});

	it('weights fall back to the defaults when neither the rule nor the merchant has usable ones', () => {
		const decision = rank({
			settings: {
				routing: {
					defaultStrategy: RoutingStrategy.WEIGHTED,
					weights: { successRate: 0, cost: 0, latency: 0, priority: 0 },
				},
			},
		});
		expect(decision.source).toBe(RoutingSource.MERCHANT_DEFAULT);
		expect(decision.weights).toEqual({ successRate: 50, cost: 30, latency: 10, priority: 10 });
	});

	it('uses the platform default when the merchant has no strategy', () => {
		const decision = rank({ settings: { routing: {} } });
		expect(decision.source).toBe(RoutingSource.PLATFORM_DEFAULT);
		expect(decision.strategy).toBe(config.routing.defaultStrategy);
	});

	it('smooths small samples so that a new gateway is not ranked on luck', () => {
		// sim_alpha: 2 of 2 (raw 100 %) - sim_bravo: 190 of 200 (raw 95 %)
		const decision = rank({
			statsByCode: new Map([
				['sim_bravo', stats(190, 200, 200)],
				['sim_alpha', stats(2, 2, 200)],
				['sim_charlie', emptyStats()],
			]),
		});
		expect(order(decision)[0]).toBe('sim_bravo');
		const alpha = decision.candidates.find((candidate) => candidate.gatewayCode === 'sim_alpha');
		const charlie = decision.candidates.find((candidate) => candidate.gatewayCode === 'sim_charlie');
		expect(alpha.successRate).toBe(0.9167); // (2 + 9) / 12
		expect(charlie.successRate).toBe(config.routing.priorSuccessRate); // no traffic = the prior
		expect(charlie.sampleSize).toBe(0);
	});

	it('every candidate carries a score breakdown in words', () => {
		const decision = rank({ input: { strategyOverride: RoutingStrategy.WEIGHTED } });
		const [first] = decision.candidates;
		expect(first.reasons[0]).toMatch(/^WEIGHTED: success 0.9455 x 50/);
		expect(first.reasons.join(' | ')).toMatch(/Estimated fee INR 20.00 \(200 bps\)/);
		expect(first.reasons.join(' | ')).toMatch(/Average latency 200 ms/);
	});
});

describe('routing engine - determinism on ties', () => {
	it('SUCCESS_RATE ties are broken by lower fee, then priority', () => {
		const decision = rank({ statsByCode: new Map(), input: { strategyOverride: RoutingStrategy.SUCCESS_RATE } });
		expect(decision.candidates.map((candidate) => candidate.score)).toEqual([0.9, 0.9, 0.9]);
		expect(order(decision)).toEqual(['sim_alpha', 'sim_bravo', 'sim_charlie']);
	});

	it('LOWEST_COST ties are broken by higher success rate', () => {
		const flatFees = fixtureGateways();
		for (const gateway of flatFees) gateway.fees.card = { percentBps: 200, fixed: 0 };
		const decision = rank({ gateways: flatFees, input: { strategyOverride: RoutingStrategy.LOWEST_COST } });
		expect(order(decision)).toEqual(['sim_bravo', 'sim_charlie', 'sim_alpha']);
	});

	it('identical gateways are ordered by code, whatever the input order', () => {
		const clones = fixtureGateways().map((gateway) => ({
			...gateway,
			priority: 1,
			fees: { ...gateway.fees, card: { percentBps: 100, fixed: 0 } },
		}));
		const expected = ['sim_alpha', 'sim_bravo', 'sim_charlie'];
		for (const strategy of Object.values(RoutingStrategy)) {
			for (const permutation of [clones, [...clones].reverse(), [clones[1], clones[2], clones[0]]]) {
				const decision = rank({ gateways: permutation, statsByCode: new Map(), input: { strategyOverride: strategy } });
				expect(order(decision)).toEqual(expected);
			}
		}
	});
});

describe('routing engine - rules', () => {
	it('evaluates rules by priority; the first match wins and non-matching rules are skipped', () => {
		const rules = [
			rule({ name: 'upi-only', priority: 1, conditions: { methods: ['upi'] }, strategy: RoutingStrategy.PRIORITY }),
			rule({ name: 'big', priority: 20, conditions: { amountMin: 50000 }, strategy: RoutingStrategy.LOWEST_COST }),
			rule({
				name: 'cards',
				priority: 10,
				conditions: { methods: ['card'] },
				strategy: RoutingStrategy.WEIGHTED,
				weights: { successRate: 1, cost: 0, latency: 0, priority: 0 },
			}),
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

	it('the request override sets the strategy but the matched rule still constrains the gateways', () => {
		const decision = rank({
			rules: [rule({ name: 'no-charlie', strategy: RoutingStrategy.PRIORITY, blockedGateways: ['sim_charlie'] })],
			input: { strategyOverride: RoutingStrategy.LOWEST_COST },
		});
		expect(decision.strategy).toBe(RoutingStrategy.LOWEST_COST);
		expect(decision.source).toBe(RoutingSource.REQUEST_OVERRIDE);
		expect(decision.rule.name).toBe('no-charlie');
		expect(order(decision)).toEqual(['sim_alpha', 'sim_bravo']);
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
		expect(
			reasonOf(rank({ settings: { routing: { ...SETTINGS.routing, enabledGateways: ['sim_bravo'] } } }), 'sim_alpha')
		).toBe(RoutingRejectionReason.NOT_ENABLED_FOR_MERCHANT);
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

	it('a DEGRADED gateway pays the score penalty', () => {
		const decision = rank({
			gateways: fixtureGateways({ sim_bravo: { health: { status: HealthStatus.DEGRADED } } }),
		});
		const razorpay = decision.candidates.find((candidate) => candidate.gatewayCode === 'sim_bravo');
		expect(razorpay.score).toBe(Math.round(0.9454545 * config.routing.degradedPenalty * 10000) / 10000);
		expect(order(decision)).toEqual(['sim_charlie', 'sim_bravo', 'sim_alpha']);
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
