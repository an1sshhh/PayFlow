jest.mock('../../../shared/utils/cardBin.js', () => ({ recordCardBin: jest.fn() }));

const { AcquirerFactory } = require('./AcquirerFactory.js');
const IAcquirerClient = require('./IAcquirerClient.js');
const { recordCardBin } = require('../../../shared/utils/cardBin.js');

class FakeSeamlessClient extends IAcquirerClient {
	#secret = 'private-ok';

	async createOrder(reqId, order, merchantInfo, credential) {
		return { success: true, secret: this.#secret, args: [reqId, order, merchantInfo, credential] };
	}

	async statusCheck(reqId, order) {
		return { success: true, secret: this.#secret, order };
	}

	async webhook(reqId, data, credential) {
		return { reqId, data, credential };
	}
}

const order = {
	_id: 'o1',
	payment_method_details: { type: 'CARD', card_details: { card_number: '4111111111111111' } },
};

describe('AcquirerFactory seamless BIN capture', () => {
	const seamlessClient = new FakeSeamlessClient();
	const nonSeamlessClient = new FakeSeamlessClient();

	beforeAll(() => {
		AcquirerFactory.register('FAKE_SEAMLESS', seamlessClient);
		AcquirerFactory.register('FAKE_NONSEAMLESS', nonSeamlessClient);
	});

	afterAll(() => {
		AcquirerFactory.registry.delete('FAKE_SEAMLESS');
		AcquirerFactory.registry.delete('FAKE_NONSEAMLESS');
	});

	beforeEach(() => {
		jest.clearAllMocks();
		recordCardBin.mockResolvedValue('411111');
	});

	it('records the BIN before delegating createOrder with the original arguments', async () => {
		const callOrder = [];
		recordCardBin.mockImplementation(async () => callOrder.push('bin'));
		const spy = jest.spyOn(seamlessClient, 'createOrder');
		spy.mockImplementationOnce(async () => {
			callOrder.push('createOrder');
			return { success: true };
		});

		const client = AcquirerFactory.getClient('fake', 'SEAMLESS');
		const res = await client.createOrder('req-1', order, { mid: 'm' }, { KEY: 'k' });

		expect(res).toEqual({ success: true });
		expect(recordCardBin).toHaveBeenCalledWith('req-1', order);
		expect(spy).toHaveBeenCalledWith('req-1', order, { mid: 'm' }, { KEY: 'k' });
		expect(callOrder).toEqual(['bin', 'createOrder']);
		spy.mockRestore();
	});

	it('keeps private fields working on wrapped and pass-through methods', async () => {
		const client = AcquirerFactory.getClient('FAKE', 'SEAMLESS');

		expect((await client.createOrder('r', order)).secret).toBe('private-ok');
		expect((await client.statusCheck('r', order)).secret).toBe('private-ok');
	});

	it('preserves webhook arity used by handleAcquirerWebHook', () => {
		const client = AcquirerFactory.getClient('FAKE', 'SEAMLESS');
		expect(client.webhook.length).toBe(3);
		expect(client).toBeInstanceOf(FakeSeamlessClient);
	});

	it('does not record the BIN for statusCheck / webhook', async () => {
		const client = AcquirerFactory.getClient('FAKE', 'SEAMLESS');
		await client.statusCheck('r', order);
		await client.webhook('r', {}, {});
		expect(recordCardBin).not.toHaveBeenCalled();
	});

	it('returns the same wrapper on every call', () => {
		expect(AcquirerFactory.getClient('FAKE', 'SEAMLESS')).toBe(AcquirerFactory.getClient('FAKE', 'SEAMLESS'));
	});

	it('returns non-seamless clients unwrapped', async () => {
		const client = AcquirerFactory.getClient('FAKE', 'NONSEAMLESS');
		expect(client).toBe(nonSeamlessClient);
		await client.createOrder('r', order);
		expect(recordCardBin).not.toHaveBeenCalled();
	});

	it('still throws for an unknown acquirer', () => {
		expect(() => AcquirerFactory.getClient('NOPE', 'SEAMLESS')).toThrow(
			'No AcquirerClient found for key=NOPE_SEAMLESS'
		);
	});
});
