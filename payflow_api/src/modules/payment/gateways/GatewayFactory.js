const IGatewayClient = require('./IGatewayClient.js');
const ApiError = require('../../../core/ApiError.js');
const { ErrorCodes } = require('../../../types/errorCodes.js');

/**
 * Registry of gateway clients. Filled once at startup by registerGateways() and read at runtime:
 *
 *   const client = GatewayFactory.getClient(payment.gatewayCode);
 *   const result = await client.authorize(ctx.requestId, { ... });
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

	/** @returns {boolean} */
	static has(code) {
		return this.registry.has(this.toKey(code));
	}

	/** @returns {string[]} codes (as reported by the clients) of every registered gateway */
	static listCodes() {
		return [...this.registry.values()].map((client) => client.code);
	}

	/**
	 * @param {string} code
	 * @returns {boolean} true when a client is registered for the code AND it has its credentials
	 */
	static isConfigured(code) {
		const client = this.registry.get(this.toKey(code));
		if (!client) return false;
		try {
			return client.isConfigured() !== false;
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
