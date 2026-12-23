/**
 * TEST FIXTURE constants. The simulated gateways exist only inside the test suite (and nothing in
 * src/ can register them): tests that need several gateways - routing strategies, fallback, the
 * circuit breaker, concurrency, reconciliation fixtures - register them explicitly with
 * registerSimulatedGateways() from ./index.js.
 */

/** Codes of the simulated gateways (alphabetical order: flat, entity and intent dialects). */
const SimGatewayCode = Object.freeze({
	ALPHA: 'sim_alpha', // flat, form-style dialect (decimal strings, numbered errors); cheapest, slowest
	BRAVO: 'sim_bravo', // "entity" dialect; broad method coverage, highest success rate, priority 1
	CHARLIE: 'sim_charlie', // "intent" dialect; cards and wallets, multi-currency, fastest
});

const SimGatewayCodes = Object.freeze(Object.values(SimGatewayCode));

/** Job the fixture enqueues when a simulated transaction is created PENDING (its "callback"). */
const SIM_CALLBACK_JOB = 'gateway.sim_callback';

/** Simulated latency is never waited for in tests; pending records resolve immediately. */
const LATENCY_SCALE = 0;

module.exports = { SimGatewayCode, SimGatewayCodes, SIM_CALLBACK_JOB, LATENCY_SCALE };
