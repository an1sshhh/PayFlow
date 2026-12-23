/**
 * TEST FIXTURE: simulated gateways for the test suite.
 *
 * PayFlow ships exactly one real acquirer (Razorpay, src/modules/payment/gateways/razorpay). Tests
 * that need SEVERAL gateways - routing strategies, fallback, the circuit breaker, health checks,
 * concurrency, reconciliation and settlement fixtures - register these simulated ones explicitly:
 *
 *   const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
 *   beforeAll(() => registerSimulatedGateways());
 *   beforeEach(async () => { await clearTestDb(); await createGateways(); });   // their gateway rows
 *
 * Nothing under src/ requires this folder, so the production code path cannot register a
 * simulator. The simulator settings (success rate, forcedDown, ...) live on the fixture's gateway
 * rows under `simulator` - written with the raw driver, because the production Gateway model has
 * no such field - and are changed with setSimulatorSettings().
 */
const { SimGatewayCode, SimGatewayCodes, SIM_CALLBACK_JOB } = require('./constants.js');
const EntityDialectClient = require('./entityDialect.js');
const FlatDialectClient = require('./flatDialect.js');
const IntentDialectClient = require('./intentDialect.js');
const SimulatedGatewayClient = require('./SimulatedGatewayClient.js');
const { simulatorEngine } = require('./SimulatorEngine.js');
const config = require('../../../src/config.js');
const ApiError = require('../../../src/core/ApiError.js');
const Gateway = require('../../../src/database/models/gateway.js');
const { GatewayFactory } = require('../../../src/modules/payment/gateways/GatewayFactory.js');
const { queue, UnrecoverableJobError } = require('../../../src/shared/queue/index.js');
const { systemContext } = require('../../../src/shared/utils/context.js');
const { signPayload } = require('../../../src/shared/utils/crypto.js');

/** Behaviour of a simulated gateway when its row does not say otherwise. */
const SIMULATOR_DEFAULTS = Object.freeze({
	successRate: 0.95,
	pendingRate: 0,
	timeoutRate: 0,
	latencyMinMs: 100,
	latencyMaxMs: 300,
	forcedDown: false,
	retryableFailureRatio: 0.3,
	pendingResolveMs: 5000,
	pendingSuccessRate: 0.85,
});

/** Gateway rows of the simulated gateways (the old three defaults, under neutral codes). */
const DEFAULT_SIM_GATEWAYS = Object.freeze([
	{
		code: SimGatewayCode.BRAVO,
		name: 'Sim Bravo',
		description: 'Simulated gateway (test fixture): broad method coverage, high success rate',
		enabled: true,
		priority: 1,
		supportedMethods: ['card', 'upi', 'netbanking', 'wallet'],
		supportedCurrencies: ['INR'],
		fees: {
			card: { percentBps: 200, fixed: 0 },
			upi: { percentBps: 50, fixed: 0 },
			netbanking: { percentBps: 180, fixed: 0 },
			wallet: { percentBps: 190, fixed: 0 },
		},
		limits: { minAmount: 100, maxAmount: 100000000 },
		simulator: { successRate: 0.96, pendingRate: 0, timeoutRate: 0, latencyMinMs: 120, latencyMaxMs: 350 },
	},
	{
		code: SimGatewayCode.CHARLIE,
		name: 'Sim Charlie',
		description: 'Simulated gateway (test fixture): cards and wallets, multi-currency, fastest',
		enabled: true,
		priority: 2,
		supportedMethods: ['card', 'wallet'],
		supportedCurrencies: ['INR', 'USD', 'AED'],
		fees: {
			card: { percentBps: 290, fixed: 300 },
			upi: null,
			netbanking: null,
			wallet: { percentBps: 290, fixed: 300 },
		},
		limits: { minAmount: 5000, maxAmount: 100000000 },
		simulator: { successRate: 0.93, pendingRate: 0, timeoutRate: 0, latencyMinMs: 80, latencyMaxMs: 220 },
	},
	{
		code: SimGatewayCode.ALPHA,
		name: 'Sim Alpha',
		description: 'Simulated gateway (test fixture): cheapest, slower, occasionally pending or timing out',
		enabled: true,
		priority: 3,
		supportedMethods: ['card', 'upi', 'netbanking', 'wallet'],
		supportedCurrencies: ['INR'],
		fees: {
			card: { percentBps: 175, fixed: 0 },
			upi: { percentBps: 30, fixed: 0 },
			netbanking: { percentBps: 150, fixed: 500 },
			wallet: { percentBps: 170, fixed: 0 },
		},
		limits: { minAmount: 100, maxAmount: 50000000 },
		simulator: { successRate: 0.88, pendingRate: 0.03, timeoutRate: 0.02, latencyMinMs: 200, latencyMaxMs: 700 },
	},
]);

/** @returns {object} the simulator settings a simulated gateway ships with */
function factorySimulator(gatewayCode) {
	const factory = DEFAULT_SIM_GATEWAYS.find((gateway) => gateway.code === gatewayCode)?.simulator ?? {};
	return { ...SIMULATOR_DEFAULTS, ...factory };
}

/** @returns {Record<string, SimulatedGatewayClient>} fresh clients by code */
function createSimulatedClients() {
	return {
		[SimGatewayCode.ALPHA]: new FlatDialectClient(SimGatewayCode.ALPHA, { refPrefix: 'sima' }),
		[SimGatewayCode.BRAVO]: new EntityDialectClient(SimGatewayCode.BRAVO, { refPrefix: 'simb' }),
		[SimGatewayCode.CHARLIE]: new IntentDialectClient(SimGatewayCode.CHARLIE, { refPrefix: 'simc' }),
	};
}

/**
 * Body of the fixture's `gateway.sim_callback` job: the simulated gateway resolves a pending
 * record and tells PayFlow about it the way a real gateway would - a signed callback in its
 * native format, delivered in-process to webhookService.receiveGatewayCallback.
 */
async function deliverSimulatedCallback(payload, ctx) {
	const row = await simulatorEngine.resolvePending(payload.gatewayTransactionId);
	if (!row) return { status: 'MISSING', gatewayTransactionId: payload.gatewayTransactionId };
	const type = simulatorEngine.callbackTypeFor(row);
	if (!type) return { status: 'NOTHING_TO_ANNOUNCE', gatewayStatus: row.status };

	const client = GatewayFactory.has(row.gatewayCode) ? GatewayFactory.getClient(row.gatewayCode) : null;
	if (!(client instanceof SimulatedGatewayClient)) {
		// Another client is registered for the code (a test fake): it has no native format to speak.
		return { status: 'SKIPPED', reason: 'no simulated client registered', gatewayCode: row.gatewayCode };
	}
	const callback = client.buildCallback(row, type);
	const signature = signPayload(config.gateways.callbackSecret, callback.rawBody);
	// Required here, not at the top: the fixture is loaded by the test helpers before the app.
	const webhookService = require('../../../src/modules/webhook/service.js');
	const result = await webhookService.receiveGatewayCallback(row.gatewayCode, callback.rawBody, signature, ctx);
	if (!result?.success) {
		if ((result?.statusCode ?? 500) >= 500) throw ApiError.fromResult(result ?? {});
		throw new UnrecoverableJobError(`Callback ${callback.eventId} was refused: ${result.message}`);
	}
	return {
		status: result.data?.status ?? null,
		eventId: callback.eventId,
		type,
		inboundEventId: result.data?.inboundEventId ?? null,
	};
}

/** Codes this test file registered (restoreGateways() puts them back after fakes were installed). */
let activeCodes = null;

/**
 * Registers the simulated gateway clients (all three unless `codes` is given) and the handler
 * of their callback job. Call it in beforeAll of every test file that needs them.
 * @param {string[]} [codes]
 * @returns {Record<string, SimulatedGatewayClient>} the registered clients by code
 */
function registerSimulatedGateways(codes = SimGatewayCodes) {
	activeCodes = [...codes];
	const clients = createSimulatedClients();
	const registered = {};
	for (const code of codes) {
		GatewayFactory.register(code, clients[code]);
		registered[code] = clients[code];
	}
	if (!queue.hasHandler(SIM_CALLBACK_JOB)) {
		queue.registerHandler(SIM_CALLBACK_JOB, (payload, job) =>
			deliverSimulatedCallback(payload, systemContext(job.jobId, SIM_CALLBACK_JOB))
		);
	}
	return registered;
}

/** Removes the simulated clients from the factory. */
function unregisterSimulatedGateways() {
	for (const code of SimGatewayCodes) GatewayFactory.unregister(code);
	activeCodes = null;
}

/** @returns {string[]|null} the codes registered by registerSimulatedGateways() in this file */
function activeSimulatedCodes() {
	return activeCodes;
}

/**
 * Inserts the gateway rows of the simulated gateways that are missing (raw driver: the rows carry
 * the fixture-only `simulator` settings) and applies per-gateway `$set` overrides.
 * @param {Record<string, object>} [overridesByCode] e.g. { sim_charlie: { 'simulator.forcedDown': true } }
 */
async function insertSimulatedGatewayRows(overridesByCode = {}) {
	const existing = new Set(
		(
			await Gateway.find({ code: { $in: SimGatewayCodes } })
				.select('code')
				.lean()
		).map((gateway) => gateway.code)
	);
	const now = new Date();
	for (const definition of DEFAULT_SIM_GATEWAYS) {
		if (existing.has(definition.code)) continue;
		const { simulator, ...fields } = definition;
		const doc = new Gateway(fields).toObject();
		try {
			await Gateway.collection.insertOne({
				...doc,
				simulator: { ...SIMULATOR_DEFAULTS, ...simulator },
				createdAt: now,
				updatedAt: now,
			});
		} catch (error) {
			if (error?.code !== 11000) throw error;
		}
	}
	for (const [code, set] of Object.entries(overridesByCode)) {
		await Gateway.collection.updateOne({ code }, { $set: set });
	}
}

/**
 * Changes how a simulated gateway behaves (what the removed panel "simulator" endpoints did).
 * @param {string} gatewayCode
 * @param {object} settings any of SIMULATOR_DEFAULTS' keys
 */
async function setSimulatorSettings(gatewayCode, settings) {
	const set = Object.fromEntries(Object.entries(settings).map(([key, value]) => [`simulator.${key}`, value]));
	await Gateway.collection.updateOne({ code: gatewayCode }, { $set: set });
}

/** Puts a simulated gateway's settings back to its factory values. */
async function resetSimulatorSettings(gatewayCode) {
	await Gateway.collection.updateOne({ code: gatewayCode }, { $set: { simulator: factorySimulator(gatewayCode) } });
}

module.exports = {
	SimGatewayCode,
	SimGatewayCodes,
	SIM_CALLBACK_JOB,
	SIMULATOR_DEFAULTS,
	DEFAULT_SIM_GATEWAYS,
	factorySimulator,
	createSimulatedClients,
	registerSimulatedGateways,
	unregisterSimulatedGateways,
	activeSimulatedCodes,
	insertSimulatedGatewayRows,
	setSimulatorSettings,
	resetSimulatorSettings,
	deliverSimulatedCallback,
	simulatorEngine,
	SimulatedGatewayClient,
};
