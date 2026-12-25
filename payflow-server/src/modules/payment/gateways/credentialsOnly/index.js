const { GatewayOutcome, GatewayOperation, GatewayErrorCode } = require('../../../../types/gatewayOutcome.js');
const { buildGatewayResult } = require('../gatewayResult.js');
const IGatewayClient = require('../IGatewayClient.js');

/**
 * Generic client of a CREDENTIALS-ONLY acquirer: one created at runtime with
 * `POST /core/gateways` (gateway row `credentialsOnly: true`), for which no integration exists in
 * code. It lets the panel define the acquirer's credential fields and store each merchant's
 * values (secrets sealed), and nothing else:
 *
 *  - it never makes a network call and never throws: every payment operation answers FAILED /
 *    GATEWAY_UNAVAILABLE (retryable), `healthCheck` and `verifyCredentials` answer locally;
 *  - `GatewayFactory.isConfigured()` is false for it, so routing rejects it
 *    (GATEWAY_NOT_CONFIGURED), the health job skips it and it is not a configured code;
 *  - a merchant's entry for it is stored unverified (`verifiedAt` null), so it is never routable;
 *  - it holds no credentials: `withCredentials` keeps the default (the shared instance).
 *
 * To make the acquirer real, write its own client and register it in RegisterGateways.js
 * (docs/ACQUIRERS.md): a code-backed client always wins over this one for the same code.
 */
class CredentialsOnlyClient extends IGatewayClient {
	#code;

	/** @param {string} code gateway code of the row this client stands for */
	constructor(code) {
		super();
		this.#code = String(code).toLowerCase();
	}

	get code() {
		return this.#code;
	}

	get usesMerchantCredentials() {
		return true;
	}

	get credentialsOnly() {
		return true;
	}

	isConfigured() {
		return false;
	}

	configurationStatus() {
		return { configured: false, status: 'credentials only' };
	}

	get supportsCallbacks() {
		return false;
	}

	/** @private the answer of every payment operation: nothing was sent anywhere */
	#noIntegration(operation) {
		return buildGatewayResult({
			outcome: GatewayOutcome.FAILED,
			operation,
			gatewayCode: this.#code,
			retryable: true,
			error: {
				code: GatewayErrorCode.GATEWAY_UNAVAILABLE,
				message: `Acquirer "${this.#code}" has no integration: it only stores credentials`,
			},
		});
	}

	async authorize() {
		return this.#noIntegration(GatewayOperation.AUTHORIZE);
	}

	async capture() {
		return this.#noIntegration(GatewayOperation.CAPTURE);
	}

	async voidPayment() {
		return this.#noIntegration(GatewayOperation.VOID);
	}

	async refund() {
		return this.#noIntegration(GatewayOperation.REFUND);
	}

	async fetchStatus() {
		return this.#noIntegration(GatewayOperation.FETCH_STATUS);
	}

	async fetchRefundStatus() {
		return this.#noIntegration(GatewayOperation.FETCH_REFUND_STATUS);
	}

	/** Nothing to probe: answers locally. */
	async healthCheck() {
		return { healthy: true, latencyMs: 0, error: null };
	}

	/** Nothing to verify against: answers locally, without reading the values. */
	async verifyCredentials() {
		return { ok: true };
	}

	verifyCallback() {
		return false;
	}
}

module.exports = CredentialsOnlyClient;
module.exports.CredentialsOnlyClient = CredentialsOnlyClient;
