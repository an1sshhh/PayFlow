const { GatewayFactory } = require('./GatewayFactory.js');
const RazorpayClient = require('./razorpay/index.js');
const { GatewayCode } = require('../../../types/gatewayOutcome.js');

/**
 * Registers every acquirer client. Called once at startup from src/app.js.
 *
 * PayFlow ships exactly ONE real acquirer: Razorpay in test mode. It is registered whether or
 * not its keys are present; without keys it reports "not configured" (routing skips it, /health
 * shows it, POST /api/v1/payments answers 503 GATEWAY_NOT_CONFIGURED).
 *
 * To onboard an acquirer (docs/ACQUIRERS.md):
 *  1. create gateways/<code>/index.js exporting a class that extends IGatewayClient
 *  2. add its code to GatewayCode (src/types/gatewayOutcome.js), its gateway row to
 *     DEFAULT_GATEWAYS (src/database/dbo/gatewayDBO.js), and register it below (a client that
 *     leaves a contract method unimplemented is refused, so the process does not start)
 *  3. add its tests (client unit tests with a mocked HTTP layer, webhook tests)
 *
 * Simulated gateways exist only as a test fixture (tests/fixtures/simulatedGateway) and cannot be
 * registered from here.
 *
 * Registering is idempotent: calling it again replaces the clients with fresh instances (tests
 * that installed fake gateways use it to put the real ones back).
 */
function registerGateways() {
	GatewayFactory.register(GatewayCode.RAZORPAY, new RazorpayClient());
}

module.exports = { registerGateways };
