const { recordCardBin } = require('../../../shared/utils/cardBin.js');

const SEAMLESS_MODE = 'SEAMLESS';

// One wrapper per registered seamless client, so getClient() stays allocation-free.
const seamlessWrappers = new WeakMap();

/**
 * Wraps a seamless client so every createOrder() first stores the card BIN on
 * the order (generic for all seamless acquirers). Every other member is passed
 * through bound to the real client, which keeps #private fields (HyperPay) and
 * method arity (webhook.length) intact.
 * @param {object} client - registered acquirer client
 * @returns {object} proxied client
 */
function withCardBinCapture(client) {
	let wrapped = seamlessWrappers.get(client);
	if (wrapped) return wrapped;

	wrapped = new Proxy(client, {
		get(target, prop) {
			const value = Reflect.get(target, prop, target);
			if (typeof value !== 'function') return value;
			if (prop === 'createOrder') {
				return async (reqId, order, ...rest) => {
					await recordCardBin(reqId, order);
					return value.call(target, reqId, order, ...rest);
				};
			}
			return value.bind(target);
		},
	});
	seamlessWrappers.set(client, wrapped);
	return wrapped;
}

class AcquirerFactory {
	static registry = new Map();

	// call this once at startup
	static register(key, client) {
		this.registry.set(key, client);
	}

	static getClient(acquirer, mode) {
		const key = `${acquirer.toUpperCase()}_${mode}`;
		const client = this.registry.get(key);
		if (!client) {
			throw new Error(`No AcquirerClient found for key=${key}`);
		}
		return mode === SEAMLESS_MODE ? withCardBinCapture(client) : client;
	}
}

module.exports = { AcquirerFactory };
