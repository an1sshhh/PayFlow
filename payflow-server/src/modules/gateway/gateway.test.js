const service = require('./service.js');
const {
	registerSimulatedGateways,
	resetSimulatorSettings,
	setSimulatorSettings,
} = require('../../../tests/fixtures/simulatedGateway');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createGateways,
	createRazorpayGateway,
	createMerchantWithTeam,
	asUser,
	api,
	installFakeGateways,
	restoreGateways,
} = require('../../../tests/helpers');
const config = require('../../config.js');
const ActivityLog = require('../../database/models/activityLog.js');
const Gateway = require('../../database/models/gateway.js');
const GatewayDowntime = require('../../database/models/gatewayDowntime.js');
const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const MerchantGatewayCredential = require('../../database/models/merchantGatewayCredential.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { queue } = require('../../shared/queue/index.js');
const { registerJobs } = require('../../shared/queue/RegisterJobs.js');
const { systemContext } = require('../../shared/utils/context.js');
const { newId } = require('../../shared/utils/ids.js');
const { JobNames } = require('../../types/jobNames.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');
const { registerGateways } = require('../payment/gateways/RegisterGateways.js');
const routingService = require('../routing/service.js');

const ctx = systemContext('test', 'gateway.test');

async function authorize(code, simulate, fields = {}) {
	return GatewayFactory.getClient(code).authorize('req_test', {
		paymentId: newId('payment'),
		attemptId: newId('paymentAttempt'),
		merchantId: 'mer_test0000000000000000001',
		amount: 100000,
		currency: 'INR',
		method: 'card',
		capture: true,
		simulate,
		...fields,
	});
}

describe('gateway module', () => {
	useTestDb();
	let team;
	let admin;
	let superAdmin;

	beforeAll(() => {
		registerGateways();
		registerJobs();
		registerSimulatedGateways();
	});

	beforeEach(async () => {
		await clearTestDb();
		[team, admin, superAdmin] = await Promise.all([createMerchantWithTeam(), createAdmin(), createSuperAdmin()]);
		await createGateways();
	});

	describe('read endpoints', () => {
		it('GET /core/gateways lists every gateway by priority for staff', async () => {
			const res = await asUser(admin).get('/core/gateways');
			expect(res.status).toBe(200);
			expect(res.body.pagination).toBeUndefined();
			expect(res.body.data.map((gateway) => gateway.code)).toEqual(['sim_bravo', 'sim_charlie', 'sim_alpha']);
			expect(res.body.data[1]).toMatchObject({
				id: expect.stringMatching(/^gw_/),
				name: 'Sim Charlie',
				fees: { card: { percentBps: 290, fixed: 300 }, upi: null, netbanking: null },
				limits: { minAmount: 5000, maxAmount: 100000000 },
				health: { status: 'UP' },
				circuit: { state: 'CLOSED' },
				simulator: { successRate: 0.93, forcedDown: false, retryableFailureRatio: 0.3 },
				configuration: { configured: true, status: 'configured' },
			});
		});

		it('GET /core/gateways/:code returns one gateway; an unknown code is 404 GATEWAY_NOT_FOUND', async () => {
			const res = await asUser(admin).get('/core/gateways/sim_alpha');
			expect(res.status).toBe(200);
			expect(res.body.data.code).toBe('sim_alpha');
			const missing = await asUser(admin).get('/core/gateways/nope_sim');
			expect(missing.status).toBe(404);
			expect(missing.body.error.code).toBe('GATEWAY_NOT_FOUND');
			const bad = await asUser(admin).get('/core/gateways/Bad%20Code');
			expect(bad.status).toBe(400);
		});

		it('keeps the registry from merchant users, who only get the options list', async () => {
			for (const url of ['/core/gateways', '/core/gateways/sim_alpha', '/core/gateways/sim_alpha/metrics']) {
				expect((await asUser(team.user).get(url)).status).toBe(403);
			}
			const options = await asUser(team.user).get('/core/gateways/options');
			expect(options.status).toBe(200);
			expect(options.body.data.map((gateway) => gateway.code)).toEqual(['sim_bravo', 'sim_charlie', 'sim_alpha']);
			for (const item of options.body.data) expect(Object.keys(item).sort()).toEqual(['code', 'enabled', 'name']);
		});

		it('requires authentication', async () => {
			expect((await api().get('/core/gateways')).status).toBe(401);
		});
	});

	describe('PATCH /core/gateways/:code', () => {
		it('an admin updates settings; fees and limits merge per key; the change is audited', async () => {
			const res = await asUser(superAdmin)
				.patch('/core/gateways/sim_bravo')
				.send({
					priority: 4,
					fees: { card: { percentBps: 150, fixed: 100 }, wallet: null },
					limits: { maxAmount: 9000000 },
				});
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				priority: 4,
				fees: { card: { percentBps: 150, fixed: 100 }, upi: { percentBps: 50, fixed: 0 }, wallet: null },
				limits: { minAmount: 100, maxAmount: 9000000 },
			});
			const activity = await ActivityLog.findOne({ action: 'gateway.updated' }).lean();
			expect(activity).toMatchObject({ merchantId: null, resourceType: 'Gateway', actor: { id: superAdmin._id } });
			expect(activity.changes.after).toMatchObject({ priority: 4 });

			// Routing sees the change at once.
			const decision = await routingService.rankGateways(
				{
					merchantId: team.merchant._id,
					amount: 100000,
					method: 'card',
					dryRun: true,
				},
				ctx
			);
			expect(decision.data.candidates.find((entry) => entry.gatewayCode === 'sim_bravo').estimatedFee).toBe(1600);
		});

		it('disabling a gateway removes it from routing without recording a downtime', async () => {
			const res = await asUser(superAdmin).patch('/core/gateways/sim_alpha').send({ enabled: false });
			expect(res.body.data.enabled).toBe(false);
			const decision = await routingService.rankGateways(
				{ merchantId: team.merchant._id, amount: 100000, method: 'upi', dryRun: true },
				ctx
			);
			expect(decision.data.rejected).toContainEqual(
				expect.objectContaining({ gatewayCode: 'sim_alpha', reason: 'GATEWAY_DISABLED' })
			);
			expect(await GatewayDowntime.countDocuments()).toBe(0);
		});

		it('refuses admins and merchant users (403), invalid bodies (400) and inconsistent limits (422)', async () => {
			for (const caller of [team.user, admin]) {
				const refused = await asUser(caller).patch('/core/gateways/sim_alpha').send({ priority: 2 });
				expect(refused.status).toBe(403);
			}
			const invalid = await asUser(superAdmin)
				.patch('/core/gateways/sim_alpha')
				.send({ fees: { card: { percentBps: 20000 } } });
			expect(invalid.status).toBe(400);
			expect(invalid.body.error.details.issues[0].path).toBe('fees.card.percentBps');
			const empty = await asUser(superAdmin).patch('/core/gateways/sim_alpha').send({});
			expect(empty.status).toBe(400);
			const both = await asUser(superAdmin)
				.patch('/core/gateways/sim_alpha')
				.send({ limits: { minAmount: 900, maxAmount: 800 } });
			expect(both.status).toBe(400);
			const merged = await asUser(superAdmin)
				.patch('/core/gateways/sim_alpha')
				.send({ limits: { minAmount: 60000000 } });
			expect(merged.status).toBe(422);
			expect(merged.body.error.code).toBe('UNPROCESSABLE');
			const missing = await asUser(superAdmin).patch('/core/gateways/nope_sim').send({ priority: 2 });
			expect(missing.status).toBe(404);
		});
	});

	describe('acquirer configuration and the removed simulator controls', () => {
		it('the simulator-control endpoints no longer exist (simulated gateways are a test fixture)', async () => {
			const patch = await asUser(superAdmin).patch('/core/gateways/sim_charlie/simulator').send({ forcedDown: true });
			expect(patch.status).toBe(404);
			expect(patch.body.error.code).toBe('ROUTE_NOT_FOUND');
			const reset = await asUser(superAdmin).post('/core/gateways/sim_bravo/simulator/reset');
			expect(reset.status).toBe(404);
		});

		it('the fixture simulator still obeys its settings (set through the test helper)', async () => {
			await setSimulatorSettings('sim_charlie', { forcedDown: true, successRate: 0.5 });
			const result = await authorize('sim_charlie', null);
			expect(result.error.code).toBe('GATEWAY_UNAVAILABLE');
			await resetSimulatorSettings('sim_charlie');
			expect((await authorize('sim_charlie', { outcome: 'SUCCESS' })).outcome).toBe('SUCCESS');
		});

		it('every gateway shows whether its client is configured; Razorpay runs on merchant credentials', async () => {
			await createRazorpayGateway();
			const list = await asUser(admin).get('/core/gateways');
			expect(list.status).toBe(200);
			const byCode = Object.fromEntries(list.body.data.map((gateway) => [gateway.code, gateway]));
			expect(byCode.razorpay).toMatchObject({
				name: 'Razorpay',
				supportedCurrencies: ['INR'],
				// Usable for routing (each merchant brings its account); no platform keys under test.
				configuration: {
					configured: true,
					status: 'merchant credentials',
					mode: 'test',
					platformKeys: 'not configured',
					webhookSecretSet: false,
				},
			});
			expect(byCode.razorpay.simulator).toBeUndefined();
			expect(byCode.sim_bravo.configuration).toMatchObject({ configured: true });
			const one = await asUser(admin).get('/core/gateways/razorpay');
			expect(one.body.data.configuration.status).toBe('merchant credentials');
			expect(JSON.stringify(one.body)).not.toMatch(/keySecret|webhookSecret"/);
		});

		it('the health_check job does not probe an acquirer it has no credentials for (no platform keys, no merchant)', async () => {
			await createRazorpayGateway();
			await MerchantGatewayCredential.deleteMany({ gatewayCode: 'razorpay' });
			const result = await service.runHealthChecks(ctx);
			expect(result.data.notConfigured).toEqual(['razorpay']);
			expect(result.data.results.map((entry) => entry.gatewayCode)).not.toContain('razorpay');
			const row = await Gateway.findOne({ code: 'razorpay' }).lean();
			expect(row.health.status).toBe('UP');
			expect(row.health.lastCheckedAt).toBeNull();
		});
	});

	describe('health checks and downtime', () => {
		it('manual health check: healthy probe updates the health block', async () => {
			const res = await asUser(superAdmin).post('/core/gateways/sim_bravo/health-check');
			expect(res.status).toBe(200);
			expect(res.body.data.probe).toEqual({ healthy: true, latencyMs: expect.any(Number), error: null });
			expect(res.body.data.gateway.health).toMatchObject({
				status: 'UP',
				consecutiveSuccesses: 1,
				consecutiveFailures: 0,
			});
			expect(res.body.data.gateway.health.lastCheckedAt).toEqual(expect.any(String));
			expect(await ActivityLog.countDocuments({ action: 'gateway.health_checked' })).toBe(1);
			for (const caller of [team.user, admin]) {
				expect((await asUser(caller).post('/core/gateways/sim_bravo/health-check')).status).toBe(403);
			}
		});

		it('two failed probes take a gateway DOWN with a downtime; two healthy probes bring it back', async () => {
			await Gateway.collection.updateOne({ code: 'sim_alpha' }, { $set: { 'simulator.forcedDown': true } });
			const first = await asUser(superAdmin).post('/core/gateways/sim_alpha/health-check');
			expect(first.body.data.probe).toMatchObject({ healthy: false, error: 'gateway unavailable' });
			expect(first.body.data.gateway.health).toMatchObject({ status: 'UP', consecutiveFailures: 1 });
			const second = await asUser(superAdmin).post('/core/gateways/sim_alpha/health-check');
			expect(second.body.data.gateway.health.status).toBe('DOWN');
			expect(second.body.data.gateway.health.lastDownAt).toEqual(expect.any(String));
			let downtime = await GatewayDowntime.findOne({ gatewayCode: 'sim_alpha' }).lean();
			expect(downtime).toMatchObject({ isOpen: true, detectedBy: 'HEALTH_CHECK', lastError: 'gateway unavailable' });
			await asUser(superAdmin).post('/core/gateways/sim_alpha/health-check');
			expect((await GatewayDowntime.findById(downtime._id).lean()).failureCount).toBe(2);

			// DOWN gateways are not routed to.
			const decision = await routingService.rankGateways(
				{ merchantId: team.merchant._id, amount: 100000, method: 'upi', dryRun: true },
				ctx
			);
			expect(decision.data.rejected).toContainEqual(
				expect.objectContaining({ gatewayCode: 'sim_alpha', reason: 'GATEWAY_DOWN' })
			);

			await Gateway.collection.updateOne({ code: 'sim_alpha' }, { $set: { 'simulator.forcedDown': false } });
			const once = await asUser(superAdmin).post('/core/gateways/sim_alpha/health-check');
			expect(once.body.data.gateway.health.status).toBe('DOWN');
			const twice = await asUser(superAdmin).post('/core/gateways/sim_alpha/health-check');
			expect(twice.body.data.gateway.health.status).toBe('UP');
			downtime = await GatewayDowntime.findById(downtime._id).lean();
			expect(downtime.isOpen).toBe(false);
			expect(downtime.durationMs).toBeGreaterThanOrEqual(0);
		});

		it('the health_check job probes every enabled gateway and marks a weak one DEGRADED', async () => {
			await Gateway.updateOne({ code: 'sim_charlie' }, { $set: { enabled: false } });
			for (let i = 0; i < config.routing.minSamples; i++) {
				await routingService.reportOutcome({
					gatewayCode: 'sim_alpha',
					method: 'card',
					outcome: i < 3 ? 'SUCCESS' : 'FAILED',
					retryable: false,
					errorCode: 'CARD_DECLINED',
					latencyMs: 100,
				});
			}
			await queue.enqueue(JobNames.GATEWAY_HEALTH_CHECK, {});
			expect(await queue.runUntilIdle({ names: [JobNames.GATEWAY_HEALTH_CHECK] })).toBe(1);
			const gateways = Object.fromEntries((await Gateway.find({}).lean()).map((gateway) => [gateway.code, gateway]));
			expect(gateways.sim_alpha.health.status).toBe('DEGRADED');
			expect(gateways.sim_bravo.health.status).toBe('UP');
			expect(gateways.sim_bravo.health.lastCheckedAt).toBeInstanceOf(Date);
			expect(gateways.sim_charlie.health.lastCheckedAt).toBeNull();

			const decision = await routingService.rankGateways(
				{ merchantId: team.merchant._id, amount: 100000, method: 'card', dryRun: true },
				ctx
			);
			const alpha = decision.data.candidates.find((entry) => entry.gatewayCode === 'sim_alpha');
			expect(alpha.healthStatus).toBe('DEGRADED');
			expect(alpha.reasons.join(' ')).toMatch(/DEGRADED/);
		});

		it('the job skips a gateway whose probe is already running', async () => {
			const handle = await lockManager.acquire(lockKey.gatewayProbe('sim_bravo'), { ttlMs: 10000 });
			try {
				const result = await service.runHealthChecks(ctx);
				expect(result.data.skipped).toEqual(['sim_bravo']);
				expect(result.data.checked).toBe(2);
			} finally {
				await lockManager.release(handle);
			}
		});

		it('a healthy probe closes an open circuit whose probe time has come', async () => {
			const fakes = installFakeGateways(['sim_charlie']);
			try {
				await Gateway.updateOne(
					{ code: 'sim_charlie' },
					{
						$set: {
							'circuit.state': 'OPEN',
							'circuit.openedAt': new Date(Date.now() - 60000),
							'circuit.nextProbeAt': new Date(Date.now() - 1000),
						},
					}
				);
				await GatewayDowntime.create({
					gatewayCode: 'sim_charlie',
					startedAt: new Date(Date.now() - 60000),
					detectedBy: 'CIRCUIT_BREAKER',
				});
				fakes.sim_charlie.healthy = true;
				await service.runHealthChecks(ctx);
				const gateway = await Gateway.findOne({ code: 'sim_charlie' }).lean();
				expect(gateway.circuit.state).toBe('CLOSED');
				expect(await GatewayDowntime.countDocuments({ gatewayCode: 'sim_charlie', isOpen: true })).toBe(0);
			} finally {
				restoreGateways();
			}
		});

		it('POST /circuit/reset closes the circuit and its downtime', async () => {
			await Gateway.updateOne(
				{ code: 'sim_bravo' },
				{
					$set: {
						'circuit.state': 'OPEN',
						'circuit.consecutiveFailures': 7,
						'circuit.nextProbeAt': new Date(Date.now() + 60000),
					},
				}
			);
			await GatewayDowntime.create({
				gatewayCode: 'sim_bravo',
				startedAt: new Date(),
				detectedBy: 'CIRCUIT_BREAKER',
			});
			const res = await asUser(superAdmin).post('/core/gateways/sim_bravo/circuit/reset');
			expect(res.status).toBe(200);
			expect(res.body.data.circuit).toMatchObject({ state: 'CLOSED', consecutiveFailures: 0, nextProbeAt: null });
			expect(await GatewayDowntime.countDocuments({ isOpen: true })).toBe(0);
			expect(await ActivityLog.countDocuments({ action: 'gateway.circuit_reset' })).toBe(1);
			for (const caller of [team.user, admin]) {
				expect((await asUser(caller).post('/core/gateways/sim_bravo/circuit/reset')).status).toBe(403);
			}
		});
	});

	describe('metrics, downtimes, transactions', () => {
		it('GET /metrics summarizes the window: totals, per method, per bucket', async () => {
			const outcomes = [
				['card', 'SUCCESS', 100],
				['card', 'SUCCESS', 300],
				['card', 'FAILED', 200, { retryable: false }],
				['upi', 'TIMEOUT', 3000],
				['upi', 'PENDING', 50],
			];
			for (const [method, outcome, latencyMs, extra] of outcomes) {
				await routingService.reportOutcome({
					gatewayCode: 'sim_bravo',
					method,
					outcome,
					latencyMs,
					amount: 1000,
					...extra,
				});
			}
			const res = await asUser(admin).get('/core/gateways/sim_bravo/metrics');
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				gatewayCode: 'sim_bravo',
				windowMinutes: 60,
				method: null,
				totals: {
					attempts: 5,
					success: 2,
					declined: 1,
					gatewayErrors: 0,
					timeouts: 1,
					pending: 1,
					successRate: 0.5, // 2 / (5 - 1)
					smoothedSuccessRate: 0.7857, // (2 + 9) / (4 + 10)
					avgLatencyMs: 730,
					maxLatencyMs: 3000,
					amountSuccess: 2000,
				},
			});
			expect(res.body.data.byMethod).toEqual([
				{ method: 'card', attempts: 3, success: 2, successRate: 0.6667, avgLatencyMs: 200 },
				{ method: 'upi', attempts: 2, success: 0, successRate: 0, avgLatencyMs: 1525 },
			]);
			const series = res.body.data.series;
			expect(series.reduce((sum, bucket) => sum + bucket.attempts, 0)).toBe(5);
			expect(new Date(series[0].bucketStart).getTime() % config.gateways.metricBucketMs).toBe(0);

			const card = await asUser(admin).get('/core/gateways/sim_bravo/metrics?method=card&windowMinutes=5');
			expect(card.body.data).toMatchObject({ method: 'card', windowMinutes: 5, totals: { attempts: 3 } });
			const bad = await asUser(admin).get('/core/gateways/sim_bravo/metrics?windowMinutes=2');
			expect(bad.status).toBe(400);
			const empty = await asUser(admin).get('/core/gateways/sim_charlie/metrics');
			expect(empty.body.data.totals).toMatchObject({
				attempts: 0,
				successRate: 0,
				smoothedSuccessRate: config.routing.priorSuccessRate,
			});
		});

		it('GET /downtimes is paginated and filterable', async () => {
			const now = Date.now();
			await GatewayDowntime.create([
				{
					gatewayCode: 'sim_alpha',
					startedAt: new Date(now - 3000),
					detectedBy: 'MANUAL',
					isOpen: false,
					endedAt: new Date(now - 2000),
				},
				{ gatewayCode: 'sim_alpha', startedAt: new Date(now - 1000), detectedBy: 'HEALTH_CHECK' },
				{ gatewayCode: 'sim_bravo', startedAt: new Date(now), detectedBy: 'HEALTH_CHECK' },
			]);
			const res = await asUser(admin).get('/core/gateways/sim_alpha/downtimes?limit=1');
			expect(res.status).toBe(200);
			expect(res.body.data).toHaveLength(1);
			expect(res.body.data[0].isOpen).toBe(true);
			expect(res.body.pagination).toEqual({ currentPage: 1, limit: 1, totalPages: 2, totalItems: 2 });
			const closed = await asUser(admin).get('/core/gateways/sim_alpha/downtimes?isOpen=false&sort=startedAt');
			expect(closed.body.data.map((entry) => entry.detectedBy)).toEqual(['MANUAL']);
			const badSort = await asUser(admin).get('/core/gateways/sim_alpha/downtimes?sort=reason');
			expect(badSort.status).toBe(400);
		});

		it("GET /transactions shows the gateway's own records to staff only", async () => {
			await authorize('sim_alpha', { outcome: 'SUCCESS' });
			await authorize('sim_alpha', { outcome: 'FAILED', errorCode: 'CARD_DECLINED' });
			await authorize('sim_bravo', { outcome: 'SUCCESS' });
			await GatewayTransaction.updateOne(
				{ gatewayCode: 'sim_alpha', status: 'CAPTURED' },
				{ $set: { settlementId: 'stl_x' } }
			);

			const res = await asUser(superAdmin).get('/core/gateways/sim_alpha/transactions');
			expect(res.status).toBe(200);
			expect(res.body.data).toHaveLength(2);
			expect(res.body.data[0].id).toMatch(/^gtx_/);
			const captured = await asUser(superAdmin).get(
				'/core/gateways/sim_alpha/transactions?status=CAPTURED&kind=PAYMENT&settled=true'
			);
			expect(captured.body.data).toHaveLength(1);
			const unsettled = await asUser(superAdmin).get('/core/gateways/sim_alpha/transactions?settled=false');
			expect(unsettled.body.data.map((row) => row.status)).toEqual(['FAILED']);
			expect((await asUser(admin).get('/core/gateways/sim_alpha/transactions')).status).toBe(200);
			expect((await asUser(team.user).get('/core/gateways/sim_alpha/transactions')).status).toBe(403);
			const badStatus = await asUser(superAdmin).get('/core/gateways/sim_alpha/transactions?status=WEIRD');
			expect(badStatus.status).toBe(400);
		});
	});
});
