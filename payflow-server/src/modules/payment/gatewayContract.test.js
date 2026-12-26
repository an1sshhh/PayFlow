const { callGateway } = require('./gatewayCall.js');
const { GatewayFactory } = require('./gateways/GatewayFactory.js');
const IGatewayClient = require('./gateways/IGatewayClient.js');
const { FakeGatewayClient, installFakeGateways, restoreGateways } = require('../../../tests/helpers');
const { GatewayOperation } = require('../../types/gatewayOutcome.js');

describe('GatewayFactory.register checks the contract', () => {
	afterEach(() => restoreGateways());

	it('refuses a client that leaves required methods out, naming them', () => {
		class HalfClient extends FakeGatewayClient {}
		HalfClient.prototype.refund = IGatewayClient.prototype.refund;
		HalfClient.prototype.fetchStatus = IGatewayClient.prototype.fetchStatus;
		expect(() => GatewayFactory.register('half', new HalfClient('half'))).toThrow(
			'client for "half" must implement refund, fetchStatus'
		);
		expect(GatewayFactory.has('half')).toBe(false);
	});

	it('callback methods are required only of a client that supports callbacks', () => {
		class Polling extends FakeGatewayClient {
			get supportsCallbacks() {
				return this.callbacks === true;
			}
		}
		Polling.prototype.verifyCallback = IGatewayClient.prototype.verifyCallback;
		const client = new Polling('polling');
		expect(() => GatewayFactory.register('polling', client)).not.toThrow();
		client.callbacks = true;
		expect(() => GatewayFactory.register('polling', client)).toThrow('must implement verifyCallback');
	});

	it('a client on merchant accounts must bring its own withCredentials and verifyCredentials', () => {
		class PerMerchant extends FakeGatewayClient {
			get usesMerchantCredentials() {
				return true;
			}
		}
		expect(() => GatewayFactory.register('per_merchant', new PerMerchant('per_merchant'))).toThrow(
			'must implement withCredentials, verifyCredentials'
		);
	});

	it('a client with a checkout partial must bring both checkout hooks', () => {
		class Hosted extends FakeGatewayClient {
			static checkoutView = 'hosted';
		}
		expect(() => GatewayFactory.register('hosted', new Hosted('hosted'))).toThrow(
			'must implement hostedCheckoutPage, verifyCheckoutCompletion'
		);
	});
});

describe('callGateway when the client gives no usable answer', () => {
	const cases = [
		['throws', () => Promise.reject(new Error('socket hang up'))],
		['answers nonsense', () => Promise.resolve({ outcome: 'MAYBE' })],
	];
	const call = (operation, invoke) => {
		const { sim_bravo: client } = installFakeGateways();
		return callGateway('sim_bravo', operation, 'req_1', invoke, { resolved: { ok: true, client } });
	};
	afterEach(() => restoreGateways());

	it.each(cases)('AUTHORIZE %s: the outcome is unknown (TIMEOUT)', async (_name, invoke) => {
		const result = await call(GatewayOperation.AUTHORIZE, invoke);
		expect(result).toMatchObject({ outcome: 'TIMEOUT', error: { code: 'GATEWAY_TIMEOUT' } });
		expect(result.error.message).toBe('sim_bravo gave no usable answer');
		expect(result.raw.clientError).toEqual(expect.any(String));
	});

	it.each(cases)('any other operation %s: a retryable failure', async (_name, invoke) => {
		expect(await call(GatewayOperation.CAPTURE, invoke)).toMatchObject({
			outcome: 'FAILED',
			retryable: true,
			error: { code: 'GATEWAY_ERROR' },
		});
	});
});
