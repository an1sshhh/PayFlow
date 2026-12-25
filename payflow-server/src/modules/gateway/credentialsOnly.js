const Gateway = require('../../database/models/gateway.js');
const CredentialsOnlyClient = require('../payment/gateways/credentialsOnly/index.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');

/**
 * Registers the generic client of ONE credentials-only acquirer in this process, unless a client
 * is already registered for the code: a code-backed client always wins.
 * @param {string} code gateway code
 * @returns {boolean} true when the generic client was registered
 */
function registerCredentialsOnlyClient(code) {
	if (GatewayFactory.has(code)) return false;
	GatewayFactory.register(code, new CredentialsOnlyClient(code));
	return true;
}

/**
 * Registers a CredentialsOnlyClient for every gateway row created at runtime
 * (`credentialsOnly: true`, POST /core/gateways) that has no registered client. Called at boot
 * (src/index.js, after ensureDefaultGateways()); the registry is per process, so this is how an
 * API process learns the acquirers created while it was down or by another process.
 * @returns {Promise<string[]>} the codes registered by this call
 */
async function registerCredentialsOnlyGateways() {
	const rows = await Gateway.find({ credentialsOnly: true }).select('code').sort({ code: 1 }).lean().exec();
	return rows.map((row) => row.code).filter((code) => registerCredentialsOnlyClient(code));
}

module.exports = { registerCredentialsOnlyClient, registerCredentialsOnlyGateways };
