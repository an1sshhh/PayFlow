const routingService = require('./service.js');
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createGateways,
	createMerchantWithTeam,
	asUser,
} = require('../../../tests/helpers');
const config = require('../../config.js');
const ActivityLog = require('../../database/models/activityLog.js');
const Gateway = require('../../database/models/gateway.js');
const GatewayDowntime = require('../../database/models/gatewayDowntime.js');
const GatewayMetric = require('../../database/models/gatewayMetric.js');
const RoutingRule = require('../../database/models/routingRule.js');
const { systemContext } = require('../../shared/utils/context.js');
const { CircuitState, DowntimeSource, HealthStatus } = require('../../types/gatewayOutcome.js');
const { RoutingRejectionReason, RoutingSource, RoutingStrategy } = require('../../types/routingStrategy.js');

const ctx = systemContext('test', 'routing.test');

const baseInput = (merchantId, extra = {}) => ({
	merchantId,
	amount: 100000,
	currency: 'INR',
	method: 'card',
	...extra,
});

/** Sum of every metric bucket of a gateway (a test may cross a bucket boundary). */
async function sumBuckets(gatewayCode) {
	const buckets = await GatewayMetric.find({ gatewayCode }).lean();
	const keys = ['attempts', 'success', 'declined', 'gatewayErrors', 'timeouts', 'pending', 'amountSuccess'];
	const sum = Object.fromEntries(keys.map((key) => [key, buckets.reduce((total, bucket) => total + bucket[key], 0)]));
	sum.latencyMaxMs = Math.max(0, ...buckets.map((bucket) => bucket.latencyMaxMs));
	return sum;
}

async function report(gatewayCode, outcome, extra = {}) {
	return routingService.reportOutcome({
		gatewayCode,
		method: 'card',
		outcome,
		latencyMs: 120,
		amount: 100000,
		...extra,
	});
}

describe('routing module', () => {
	useTestDb();
	beforeAll(() => registerSimulatedGateways());
	let team;
	let otherTeam;
	let admin;

	beforeEach(async () => {
		await clearTestDb();
		[team, otherTeam, admin] = await Promise.all([createMerchantWithTeam(), createMerchantWithTeam(), createAdmin()]);
		await createGateways();
	});

	const ruleBody = (fields = {}) => ({
		name: 'Cards to the cheapest',
		priority: 10,
		strategy: RoutingStrategy.LOWEST_COST,
		conditions: { methods: ['card'] },
		...fields,
	});

	describe('GET /core/routing/strategies', () => {
		it('lists the four strategies for any role', async () => {
			const res = await asUser(team.analyst).get('/core/routing/strategies');
			expect(res.status).toBe(200);
			expect(res.body.data.map((entry) => entry.strategy)).toEqual(Object.values(RoutingStrategy));
			expect(res.body.data[0]).toEqual(
				expect.objectContaining({ label: expect.any(String), description: expect.any(String) })
			);
		});

		it('requires authentication', async () => {
			const res = await require('../../../tests/helpers').api().get('/core/routing/strategies');
			expect(res.status).toBe(401);
		});
	});

	describe('routing rules CRUD', () => {
		it('a developer creates a rule for their merchant and the change is audited', async () => {
			const res = await asUser(team.developer).post('/core/routing/rules').send(ruleBody());
			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({
				merchantId: team.merchant._id,
				name: 'Cards to the cheapest',
				enabled: true,
				priority: 10,
				strategy: 'LOWEST_COST',
				conditions: { amountMin: null, amountMax: null, methods: ['card'], currencies: [], cardNetworks: [] },
				matchCount: 0,
				createdBy: team.developer._id,
			});
			expect(res.body.data.id).toMatch(/^rule_/);
			const activity = await ActivityLog.findOne({ resourceId: res.body.data.id }).lean();
			expect(activity).toMatchObject({ action: 'routing_rule.created', merchantId: team.merchant._id });
		});

		it('an analyst cannot create rules', async () => {
			const res = await asUser(team.analyst).post('/core/routing/rules').send(ruleBody());
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('FORBIDDEN');
		});

		it('validates the body (400) and the rule semantics (422)', async () => {
			const missing = await asUser(team.owner).post('/core/routing/rules').send({ name: 'x', strategy: 'PRIORITY' });
			expect(missing.status).toBe(400);
			expect(missing.body.error.code).toBe('VALIDATION_ERROR');
			expect(missing.body.error.details.issues.map((issue) => issue.path)).toContain('priority');

			const unknownKey = await asUser(team.owner)
				.post('/core/routing/rules')
				.send(ruleBody({ colour: 'blue' }));
			expect(unknownKey.status).toBe(400);

			const cases = [
				[{ forcedGateways: ['sim_alpha'], blockedGateways: ['sim_alpha'] }, 'blockedGateways'],
				[{ preferredGateways: ['sim_charlie'], blockedGateways: ['sim_charlie'] }, 'preferredGateways'],
				[{ conditions: { amountMin: 5000, amountMax: 100 } }, 'conditions.amountMax'],
				[{ strategy: 'WEIGHTED' }, 'weights'],
				[{ strategy: 'WEIGHTED', weights: { successRate: 0, cost: 0, latency: 0, priority: 0 } }, 'weights'],
				[{ conditions: { methods: ['upi'], cardNetworks: ['visa'] } }, 'conditions.cardNetworks'],
			];
			for (const [fields, path] of cases) {
				const res = await asUser(team.owner).post('/core/routing/rules').send(ruleBody(fields));
				expect(res.status).toBe(422);
				expect(res.body.error.code).toBe('INVALID_ROUTING_RULE');
				expect(res.body.error.details.issues.map((issue) => issue.path)).toContain(path);
			}
			expect(await RoutingRule.countDocuments()).toBe(0);
		});

		it('rejects a gateway that is not registered on the platform (422)', async () => {
			await Gateway.deleteOne({ code: 'sim_alpha' });
			const res = await asUser(team.owner)
				.post('/core/routing/rules')
				.send(ruleBody({ preferredGateways: ['sim_alpha'] }));
			expect(res.status).toBe(422);
			expect(res.body.error.details.issues[0].message).toMatch(/unknown gateway/);
		});

		it('an admin without a merchant creates a global rule; merchant users see it but cannot change it', async () => {
			const created = await asUser(admin)
				.post('/core/routing/rules')
				.send(ruleBody({ name: 'Global' }));
			expect(created.status).toBe(201);
			expect(created.body.data.merchantId).toBeNull();
			const ruleId = created.body.data.id;

			const seen = await asUser(team.analyst).get(`/core/routing/rules/${ruleId}`);
			expect(seen.status).toBe(200);
			const patch = await asUser(team.owner).patch(`/core/routing/rules/${ruleId}`).send({ enabled: false });
			expect(patch.status).toBe(403);
			const del = await asUser(team.owner).delete(`/core/routing/rules/${ruleId}`);
			expect(del.status).toBe(403);
			const adminPatch = await asUser(admin).patch(`/core/routing/rules/${ruleId}`).send({ enabled: false });
			expect(adminPatch.status).toBe(200);
			expect(adminPatch.body.data.enabled).toBe(false);
		});

		it("another merchant's rule is not found (404) for read, update and delete", async () => {
			const created = await asUser(otherTeam.owner).post('/core/routing/rules').send(ruleBody());
			const ruleId = created.body.data.id;
			for (const call of [
				asUser(team.owner).get(`/core/routing/rules/${ruleId}`),
				asUser(team.owner).patch(`/core/routing/rules/${ruleId}`).send({ enabled: false }),
				asUser(team.owner).delete(`/core/routing/rules/${ruleId}`),
				asUser(admin, { merchantId: team.merchant._id }).get(`/core/routing/rules/${ruleId}`),
			]) {
				const res = await call;
				expect(res.status).toBe(404);
				expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', details: { resource: 'RoutingRule', id: ruleId } });
			}
			expect(await RoutingRule.countDocuments({ _id: ruleId, enabled: true })).toBe(1);
		});

		it('lists by scope, filters and sorts; merchant users never see other merchants', async () => {
			await asUser(admin)
				.post('/core/routing/rules')
				.send(ruleBody({ name: 'G', priority: 1 }));
			await asUser(team.owner)
				.post('/core/routing/rules')
				.send(ruleBody({ name: 'B', priority: 30, strategy: 'PRIORITY' }));
			await asUser(team.owner)
				.post('/core/routing/rules')
				.send(ruleBody({ name: 'A', priority: 20, enabled: false }));
			await asUser(otherTeam.owner)
				.post('/core/routing/rules')
				.send(ruleBody({ name: 'Other', priority: 5 }));

			const all = await asUser(team.analyst).get('/core/routing/rules');
			expect(all.status).toBe(200);
			expect(all.body.data.map((rule) => rule.name)).toEqual(['G', 'A', 'B']);
			expect(all.body.pagination).toEqual({ currentPage: 1, limit: 20, totalPages: 1, totalItems: 3 });

			const own = await asUser(team.analyst).get('/core/routing/rules?scope=merchant&sort=-name');
			expect(own.body.data.map((rule) => rule.name)).toEqual(['B', 'A']);
			const global = await asUser(team.analyst).get('/core/routing/rules?scope=global');
			expect(global.body.data.map((rule) => rule.name)).toEqual(['G']);
			const enabledPriority = await asUser(team.analyst).get('/core/routing/rules?enabled=true&strategy=PRIORITY');
			expect(enabledPriority.body.data.map((rule) => rule.name)).toEqual(['B']);

			const everything = await asUser(admin).get('/core/routing/rules');
			expect(everything.body.pagination.totalItems).toBe(4);

			const badSort = await asUser(team.analyst).get('/core/routing/rules?sort=matchCount');
			expect(badSort.status).toBe(400);
			expect(badSort.body.error.code).toBe('VALIDATION_ERROR');
		});

		it('PATCH merges conditions per key and re-validates the whole rule', async () => {
			const created = await asUser(team.owner)
				.post('/core/routing/rules')
				.send(ruleBody({ conditions: { methods: ['card'], amountMin: 1000 } }));
			const ruleId = created.body.data.id;

			const res = await asUser(team.developer)
				.patch(`/core/routing/rules/${ruleId}`)
				.send({ conditions: { amountMax: 90000 }, blockedGateways: ['sim_charlie'] });
			expect(res.status).toBe(200);
			expect(res.body.data.conditions).toMatchObject({ methods: ['card'], amountMin: 1000, amountMax: 90000 });
			expect(res.body.data.blockedGateways).toEqual(['sim_charlie']);

			const invalid = await asUser(team.developer)
				.patch(`/core/routing/rules/${ruleId}`)
				.send({ conditions: { amountMax: 10 } });
			expect(invalid.status).toBe(422);
			const empty = await asUser(team.developer).patch(`/core/routing/rules/${ruleId}`).send({});
			expect(empty.status).toBe(400);
			const activity = await ActivityLog.find({ resourceId: ruleId }).sort({ createdAt: 1 }).lean();
			expect(activity.map((entry) => entry.action)).toEqual(['routing_rule.created', 'routing_rule.updated']);
		});

		it('DELETE removes the rule and answers its id', async () => {
			const created = await asUser(team.owner).post('/core/routing/rules').send(ruleBody());
			const ruleId = created.body.data.id;
			const res = await asUser(team.developer).delete(`/core/routing/rules/${ruleId}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toEqual({ id: ruleId });
			expect(await RoutingRule.countDocuments()).toBe(0);
			const again = await asUser(team.developer).delete(`/core/routing/rules/${ruleId}`);
			expect(again.status).toBe(404);
			const malformed = await asUser(team.developer).get('/core/routing/rules/not-a-rule');
			expect(malformed.status).toBe(400);
		});
	});

	describe('POST /core/routing/simulate', () => {
		it('returns the ranked decision with scores and reasons (dry run: no counter moves)', async () => {
			const rule = await asUser(team.owner)
				.post('/core/routing/rules')
				.send(ruleBody({ blockedGateways: ['sim_charlie'] }));
			const res = await asUser(team.analyst).post('/core/routing/simulate').send({ amount: 100000, method: 'card' });
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				strategy: 'LOWEST_COST',
				source: RoutingSource.RULE,
				ruleId: rule.body.data.id,
				ruleName: 'Cards to the cheapest',
				selected: 'sim_alpha',
				weights: null,
				rejected: [{ gatewayCode: 'sim_charlie', reason: 'BLOCKED_BY_RULE', detail: expect.any(String) }],
			});
			expect(res.body.data.candidates.map((candidate) => candidate.gatewayCode)).toEqual(['sim_alpha', 'sim_bravo']);
			expect(res.body.data.candidates[0]).toEqual(
				expect.objectContaining({ rank: 1, score: 1, estimatedFee: 1750, costBps: 175, reasons: expect.any(Array) })
			);
			expect(typeof res.body.data.decidedAt).toBe('string');
			const stored = await RoutingRule.findById(rule.body.data.id).lean();
			expect(stored.matchCount).toBe(0);
		});

		it('honours strategy override, preferred gateway and exclusions from the body', async () => {
			const res = await asUser(team.owner)
				.post('/core/routing/simulate')
				.send({
					amount: 100000,
					method: 'card',
					strategy: 'PRIORITY',
					preferredGateway: 'sim_alpha',
					excludeGateways: ['sim_charlie'],
				});
			expect(res.body.data.source).toBe(RoutingSource.REQUEST_OVERRIDE);
			expect(res.body.data.candidates.map((candidate) => candidate.gatewayCode)).toEqual(['sim_alpha', 'sim_bravo']);
			expect(res.body.data.rejected).toEqual([
				expect.objectContaining({ gatewayCode: 'sim_charlie', reason: RoutingRejectionReason.EXCLUDED_BY_REQUEST }),
			]);
		});

		it('needs a merchant: an admin must select one (400 MERCHANT_REQUIRED)', async () => {
			const res = await asUser(admin).post('/core/routing/simulate').send({ amount: 100000, method: 'card' });
			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('MERCHANT_REQUIRED');
			const scoped = await asUser(admin, { merchantId: team.merchant._id })
				.post('/core/routing/simulate')
				.send({ amount: 100000, method: 'card' });
			expect(scoped.status).toBe(200);
		});

		it('validates the body', async () => {
			const res = await asUser(team.owner).post('/core/routing/simulate').send({ amount: 10.5, method: 'cheque' });
			expect(res.status).toBe(400);
			expect(res.body.error.details.issues.map((issue) => issue.path).sort()).toEqual(['amount', 'method']);
		});

		it('every gateway down -> 200 with no candidates, a clear message and every reason', async () => {
			await Gateway.updateMany({}, { $set: { 'health.status': HealthStatus.DOWN } });
			const res = await asUser(team.owner).post('/core/routing/simulate').send({ amount: 100000, method: 'card' });
			expect(res.status).toBe(200);
			expect(res.body.message).toMatch(/No gateway can process this payment/);
			expect(res.body.data.selected).toBeNull();
			expect(res.body.data.candidates).toEqual([]);
			expect(res.body.data.rejected.map((entry) => entry.reason)).toEqual([
				'GATEWAY_DOWN',
				'GATEWAY_DOWN',
				'GATEWAY_DOWN',
			]);
		});
	});

	describe('rankGateways', () => {
		it('fails only for an unknown merchant', async () => {
			const result = await routingService.rankGateways(baseInput('mer_doesnotexist000000000001'), ctx);
			expect(result).toMatchObject({ success: false, statusCode: 404, code: 'MERCHANT_NOT_FOUND' });
		});

		it("counts the matched rule only for real decisions, and applies the merchant's settings", async () => {
			const rule = await RoutingRule.create({
				merchantId: team.merchant._id,
				name: 'card rule',
				priority: 1,
				conditions: { methods: ['card'] },
				strategy: RoutingStrategy.PRIORITY,
				preferredGateways: ['sim_charlie'],
			});
			await RoutingRule.create({
				merchantId: otherTeam.merchant._id,
				name: 'other',
				priority: 1,
				strategy: 'LOWEST_COST',
			});

			const dry = await routingService.rankGateways(baseInput(team.merchant._id, { dryRun: true }), ctx);
			expect(dry.data.ruleId).toBe(rule._id);
			expect((await RoutingRule.findById(rule._id).lean()).matchCount).toBe(0);

			const real = await routingService.rankGateways(baseInput(team.merchant._id, { paymentId: 'pay_x' }), ctx);
			expect(real.success).toBe(true);
			expect(real.data.selected).toBe('sim_charlie');
			const stored = await RoutingRule.findById(rule._id).lean();
			expect(stored.matchCount).toBe(1);
			expect(stored.lastMatchedAt).toBeInstanceOf(Date);
		});

		it('defaults the currency from the merchant settings', async () => {
			const result = await routingService.rankGateways(
				{ merchantId: team.merchant._id, amount: 100000, method: 'card' },
				ctx
			);
			expect(result.data.candidates).toHaveLength(3);
		});

		it('ranks on live metrics fed by reportOutcome', async () => {
			for (let i = 0; i < 30; i++) await report('sim_alpha', 'SUCCESS');
			for (let i = 0; i < 30; i++)
				await report('sim_bravo', 'FAILED', { retryable: false, errorCode: 'CARD_DECLINED' });
			const result = await routingService.rankGateways(
				baseInput(team.merchant._id, { strategyOverride: 'SUCCESS_RATE' }),
				ctx
			);
			expect(result.data.candidates.map((candidate) => candidate.gatewayCode)).toEqual([
				'sim_alpha',
				'sim_charlie',
				'sim_bravo',
			]);
			expect(result.data.candidates[0]).toMatchObject({ sampleSize: 30, successRate: 0.975, avgLatencyMs: 120 });
		});
	});

	describe('reportOutcome, metrics and the circuit breaker', () => {
		const threshold = config.gateways.circuit.failureThreshold;

		it('records one bucket counter per outcome; declines and pending do not trip the breaker', async () => {
			await report('sim_bravo', 'SUCCESS');
			await report('sim_bravo', 'PENDING');
			await report('sim_bravo', 'TIMEOUT', { latencyMs: 3000 });
			await report('sim_bravo', 'FAILED', { retryable: true, errorCode: 'GATEWAY_ERROR' });
			for (let i = 0; i < threshold + 2; i++)
				await report('sim_bravo', 'FAILED', { retryable: false, errorCode: 'CARD_DECLINED' });

			const bucket = await sumBuckets('sim_bravo');
			expect(bucket).toMatchObject({
				attempts: 4 + threshold + 2,
				success: 1,
				pending: 1,
				timeouts: 1,
				gatewayErrors: 1,
				declined: threshold + 2,
				latencyMaxMs: 3000,
				amountSuccess: 100000,
			});
			const gateway = await Gateway.findOne({ code: 'sim_bravo' }).lean();
			expect(gateway.circuit).toMatchObject({ state: CircuitState.CLOSED, consecutiveFailures: 0 });
		});

		it('opens after the threshold, excludes the gateway, then recovers through a half-open probe', async () => {
			for (let i = 0; i < threshold - 1; i++) await report('sim_bravo', 'TIMEOUT');
			let gateway = await Gateway.findOne({ code: 'sim_bravo' }).lean();
			expect(gateway.circuit).toMatchObject({ state: 'CLOSED', consecutiveFailures: threshold - 1 });

			const tripped = await report('sim_bravo', 'FAILED', { retryable: true, errorCode: 'GATEWAY_UNAVAILABLE' });
			expect(tripped.data).toEqual({ gatewayCode: 'sim_bravo', circuitState: 'OPEN', healthStatus: 'UP' });
			gateway = await Gateway.findOne({ code: 'sim_bravo' }).lean();
			expect(gateway.circuit.reason).toMatch(/5 consecutive failures \(last: GATEWAY_UNAVAILABLE\)/);
			expect(gateway.circuit.nextProbeAt.getTime() - gateway.circuit.openedAt.getTime()).toBe(
				config.gateways.circuit.openMs
			);
			const downtime = await GatewayDowntime.findOne({ gatewayCode: 'sim_bravo', isOpen: true }).lean();
			expect(downtime).toMatchObject({ detectedBy: DowntimeSource.CIRCUIT_BREAKER, lastError: 'GATEWAY_UNAVAILABLE' });

			// Open: not a candidate.
			let decision = (await routingService.rankGateways(baseInput(team.merchant._id), ctx)).data;
			expect(decision.candidates.map((candidate) => candidate.gatewayCode)).not.toContain('sim_bravo');
			expect(decision.rejected).toEqual([
				expect.objectContaining({ gatewayCode: 'sim_bravo', reason: 'CIRCUIT_OPEN' }),
			]);

			// A failure while open only counts against the downtime.
			await report('sim_bravo', 'TIMEOUT');
			expect((await GatewayDowntime.findById(downtime._id).lean()).failureCount).toBe(2);

			// Probe time: eligible again, but ranked after the healthy gateways, and marked HALF_OPEN.
			await Gateway.updateOne({ code: 'sim_bravo' }, { $set: { 'circuit.nextProbeAt': new Date(Date.now() - 1000) } });
			const dry = (await routingService.rankGateways(baseInput(team.merchant._id, { dryRun: true }), ctx)).data;
			expect(dry.candidates.at(-1)).toMatchObject({ gatewayCode: 'sim_bravo', circuitState: 'OPEN' });
			expect((await Gateway.findOne({ code: 'sim_bravo' }).lean()).circuit.state).toBe('OPEN');

			decision = (await routingService.rankGateways(baseInput(team.merchant._id), ctx)).data;
			expect(decision.candidates.at(-1)).toMatchObject({ gatewayCode: 'sim_bravo', circuitState: 'HALF_OPEN' });
			expect((await Gateway.findOne({ code: 'sim_bravo' }).lean()).circuit.state).toBe('HALF_OPEN');

			// The probe succeeds: closed, counters reset, downtime closed.
			const recovered = await report('sim_bravo', 'SUCCESS');
			expect(recovered.data.circuitState).toBe('CLOSED');
			gateway = await Gateway.findOne({ code: 'sim_bravo' }).lean();
			expect(gateway.circuit).toMatchObject({
				state: 'CLOSED',
				consecutiveFailures: 0,
				openedAt: null,
				nextProbeAt: null,
			});
			const closed = await GatewayDowntime.findById(downtime._id).lean();
			expect(closed).toMatchObject({ isOpen: false });
			expect(closed.durationMs).toBeGreaterThanOrEqual(0);
			expect(closed.endedAt).toBeInstanceOf(Date);

			decision = (await routingService.rankGateways(baseInput(team.merchant._id), ctx)).data;
			expect(decision.candidates.map((candidate) => candidate.gatewayCode)).toContain('sim_bravo');
			expect(decision.rejected).toEqual([]);
		});

		it('a failed probe opens the circuit again with a new probe time', async () => {
			await Gateway.updateOne(
				{ code: 'sim_alpha' },
				{
					$set: {
						'circuit.state': 'HALF_OPEN',
						'circuit.openedAt': new Date(Date.now() - 60000),
						'circuit.consecutiveFailures': 5,
					},
				}
			);
			const before = Date.now();
			const result = await report('sim_alpha', 'TIMEOUT');
			expect(result.data.circuitState).toBe('OPEN');
			const gateway = await Gateway.findOne({ code: 'sim_alpha' }).lean();
			expect(gateway.circuit.nextProbeAt.getTime()).toBeGreaterThanOrEqual(before + config.gateways.circuit.openMs);
			expect(gateway.circuit.reason).toMatch(/Probe failed/);
			expect(await GatewayDowntime.countDocuments({ gatewayCode: 'sim_alpha', isOpen: true })).toBe(1);
		});

		it('concurrent failures open the circuit exactly once with one downtime', async () => {
			await Promise.all(Array.from({ length: 25 }, () => report('sim_charlie', 'TIMEOUT')));
			const gateway = await Gateway.findOne({ code: 'sim_charlie' }).lean();
			expect(gateway.circuit.state).toBe('OPEN');
			const downtimes = await GatewayDowntime.find({ gatewayCode: 'sim_charlie' }).lean();
			expect(downtimes).toHaveLength(1);
			// Failures racing the insert of the downtime may not be counted against it (best effort).
			expect(downtimes[0].failureCount).toBeGreaterThanOrEqual(1);
			expect(downtimes[0].failureCount).toBeLessThanOrEqual(25 - threshold + 1);
			const buckets = await GatewayMetric.find({ gatewayCode: 'sim_charlie' }).lean();
			expect(buckets.reduce((sum, bucket) => sum + bucket.timeouts, 0)).toBe(25);
		});

		it('never throws, whatever it is given', async () => {
			await expect(routingService.reportOutcome(undefined)).resolves.toMatchObject({ success: true });
			await expect(routingService.reportOutcome({ gatewayCode: 'nope', outcome: 'SUCCESS' })).resolves.toMatchObject({
				success: true,
				data: { gatewayCode: 'nope', circuitState: 'CLOSED' },
			});
			jest.spyOn(GatewayMetric, 'updateOne').mockImplementation(() => {
				throw new Error('database unavailable');
			});
			await expect(report('sim_alpha', 'SUCCESS')).resolves.toMatchObject({ success: true });
		});
	});
});
