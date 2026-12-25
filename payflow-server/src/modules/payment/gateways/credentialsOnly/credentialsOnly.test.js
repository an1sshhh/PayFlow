const CredentialsOnlyClient = require('./index.js');
const { GatewayFactory } = require('../GatewayFactory.js');
const IGatewayClient = require('../IGatewayClient.js');

/**
 * Unit tests of the generic client of a credentials-only acquirer: it describes itself, answers
 * every call locally and never reaches the network or the database (this file opens neither).
 */
describe('CredentialsOnlyClient', () => {
	let fetchSpy;

	beforeEach(() => {
		fetchSpy = jest.spyOn(global, 'fetch');
	});

	afterEach(() => {
		GatewayFactory.unregister('acme_pay');
		jest.restoreAllMocks();
	});

	it('describes an acquirer that holds credentials and nothing else', () => {
		const client = new CredentialsOnlyClient('Acme_Pay');
		expect(client).toBeInstanceOf(IGatewayClient);
		expect(CredentialsOnlyClient.CredentialsOnlyClient).toBe(CredentialsOnlyClient);
		expect(client.code).toBe('acme_pay');
		expect(client.usesMerchantCredentials).toBe(true);
		expect(client.credentialsOnly).toBe(true);
		expect(client.isConfigured()).toBe(false);
		expect(client.configurationStatus()).toEqual({ configured: false, status: 'credentials only' });
		expect(client.supportsCallbacks).toBe(false);
		expect(client.verifyCallback('{}', 'signature')).toBe(false);
		expect(CredentialsOnlyClient.approvedBaseUrls).toBeUndefined();
		expect(CredentialsOnlyClient.acquirerStatusCodes).toEqual([]);
		expect(CredentialsOnlyClient.defaultStatusMapping).toEqual([]);
	});

	it('holds no credentials: nothing enumerable, and withCredentials keeps the shared instance', () => {
		const client = new CredentialsOnlyClient('acme_pay');
		expect(Object.keys(client)).toEqual([]);
		expect(JSON.stringify(client)).toBe('{}');
		expect(client.withCredentials({ apiKey: 'value-that-must-not-be-kept' }, { merchantId: 'mer_1' })).toBe(client);
		expect(Object.keys(client)).toEqual([]);
	});

	it('verifyCredentials and healthCheck answer locally, without reading their arguments', async () => {
		const client = new CredentialsOnlyClient('acme_pay');
		// Any read of a credential would throw.
		const untouchable = new Proxy(
			{},
			{
				get() {
					throw new Error('the credentials were read');
				},
				ownKeys() {
					throw new Error('the credentials were listed');
				},
			}
		);
		await expect(client.verifyCredentials('req_1', untouchable)).resolves.toEqual({ ok: true });
		await expect(client.verifyCredentials()).resolves.toEqual({ ok: true });
		await expect(client.healthCheck('req_1')).resolves.toEqual({ healthy: true, latencyMs: 0, error: null });
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it.each([
		['authorize', 'AUTHORIZE'],
		['capture', 'CAPTURE'],
		['voidPayment', 'VOID'],
		['refund', 'REFUND'],
		['fetchStatus', 'FETCH_STATUS'],
		['fetchRefundStatus', 'FETCH_REFUND_STATUS'],
	])('%s answers FAILED / GATEWAY_UNAVAILABLE (retryable) and sends nothing', async (method, operation) => {
		const client = new CredentialsOnlyClient('acme_pay');
		const result = await client[method]('req_1', { paymentId: 'pay_1', amount: 1000, currency: 'INR' });
		expect(result).toMatchObject({
			outcome: 'FAILED',
			operation,
			gatewayCode: 'acme_pay',
			retryable: true,
			gatewayRef: null,
			gatewayRefundRef: null,
			nextAction: null,
			error: { code: 'GATEWAY_UNAVAILABLE', message: expect.stringContaining('no integration') },
		});
		// Never throws, whatever it is given.
		await expect(client[method]()).resolves.toMatchObject({ outcome: 'FAILED', operation });
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('is never configured for the factory, although its merchants bring their own credentials', () => {
		GatewayFactory.register('acme_pay', new CredentialsOnlyClient('acme_pay'));
		expect(GatewayFactory.has('acme_pay')).toBe(true);
		expect(GatewayFactory.listCodes()).toContain('acme_pay');
		expect(GatewayFactory.isConfigured('acme_pay')).toBe(false);
		expect(GatewayFactory.listConfiguredCodes()).not.toContain('acme_pay');
	});

	it('a client with an integration keeps credentialsOnly false', () => {
		class RealClient extends IGatewayClient {
			get code() {
				return 'acme_pay';
			}
		}
		expect(new RealClient().credentialsOnly).toBe(false);
	});
});
