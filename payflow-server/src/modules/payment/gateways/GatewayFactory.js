const IGatewayClient = require('./IGatewayClient.js');
const ApiError = require('../../../core/ApiError.js');
const { ErrorCodes } = require('../../../types/errorCodes.js');

/**
 * Registry of gateway clients. Filled once at startup by registerGateways(). The registered
 * instance is the platform-level client (capabilities, callback headers,
 * optional platform keys). Every MERCHANT-scoped acquirer call (authorize, capture, void, refund,
 * status reads, checkout, transaction sync) uses the client built for that merchant's own
 * credentials instead - `merchantClients.resolveMerchantClient(code, merchantId)`, or simply
 * `callGateway(code, operation, reqId, invoke, { merchantId })`:
 *
 *   const result = await callGateway(payment.gatewayCode, GatewayOperation.CAPTURE, ctx.requestId,
 *     (client) => client.capture(ctx.requestId, { ... }), { merchantId: payment.merchantId });
 *
 * Keys are the gateway code upper-cased ('razorpay' -> 'RAZORPAY').
 */
class GatewayFactory {
	static registry = new Map();

	static toKey(code) {
		return String(code).toUpperCase();
	}

	/**
	 * @param {string} code gateway code or its upper-cased key
	 * @param {IGatewayClient} client
	 */
	static register(code, client) {
		if (!(client instanceof IGatewayClient)) {
			throw new Error(`GatewayFactory.register: client for "${code}" must extend IGatewayClient`);
		}
		this.registry.set(this.toKey(code), client);
	}

	/**
	 * @param {string} code gateway code, e.g. 'razorpay'
	 * @returns {IGatewayClient}
	 * @throws {ApiError} 404 GATEWAY_NOT_FOUND when no client is registered for the code
	 */
	static getClient(code) {
		const client = this.registry.get(this.toKey(code));
		if (!client) {
			throw ApiError.notFound(`No gateway client is registered for "${code}"`, ErrorCodes.GATEWAY_NOT_FOUND, {
				gatewayCode: code,
			});
		}
		return client;
	}

	/**
	 * The CLASS of the registered client, for its class-level data only (static code tables such as
	 * `defaultAcquirerCode`, `usesMerchantCredentials`): no instance, no credentials, no acquirer call - so
	 * it may be read while handling a merchant's payment, unlike getClient().
	 * @param {string} code
	 * @returns {typeof IGatewayClient|null} null when no client is registered for the code
	 */
	static clientClass(code) {
		return this.registry.get(this.toKey(code))?.constructor ?? null;
	}

	/** @returns {boolean} */
	static has(code) {
		return this.registry.has(this.toKey(code));
	}

	/** @returns {string[]} codes (as reported by the clients) of every registered gateway */
	static listCodes() {
		return [...this.registry.values()].map((client) => client.code);
	}

	/**
	 * Platform-level "can PayFlow use this gateway at all" (routing's GATEWAY_NOT_CONFIGURED check).
	 * A client whose merchants bring their own credentials (`usesMerchantCredentials`) is configured
	 * as soon as it is registered: whether ONE merchant can use it is its acquirer entry's business
	 * (routing's NO_MERCHANT_ACQUIRER, gateways/merchantClients.js). Any other client must report
	 * isConfigured(). A credentials-only client (`credentialsOnly`, an acquirer created at runtime
	 * without an integration) is NEVER configured, whatever else it reports: routing rejects it,
	 * the health job skips it and listConfiguredCodes() leaves it out.
	 * @param {string} code
	 * @returns {boolean}
	 */
	static isConfigured(code) {
		const client = this.registry.get(this.toKey(code));
		if (!client) return false;
		try {
			if (client.credentialsOnly === true) return false;
			return client.usesMerchantCredentials === true || client.isConfigured() !== false;
		} catch {
			return false;
		}
	}

	/** @returns {string[]} codes of the registered clients that are configured */
	static listConfiguredCodes() {
		return this.listCodes().filter((code) => this.isConfigured(code));
	}

	/** @returns {IGatewayClient[]} every registered client */
	static listClients() {
		return [...this.registry.values()];
	}

	/** Removes a registration (tests). */
	static unregister(code) {
		this.registry.delete(this.toKey(code));
	}

	/** Removes every registration (tests). */
	static clear() {
		this.registry.clear();
	}
}

module.exports = { GatewayFactory };
