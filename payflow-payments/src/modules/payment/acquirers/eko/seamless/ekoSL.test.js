// ekoSL.test.js
const { EkoSeamlessClient } = require('./index.js');
const { viewTypes } = require('../../../types.js');

describe('EkoSeamlessClient (SL)', () => {
	let client;
	const reqId = 'REQ-1';
	const credential = {
		URL: 'https://eko.example.com/api/',
		STATUS_URL: 'https://eko.example.com/status/',
		USER_CODE: 'U123',
		SECRET_KEY: 'sekret',
		DEVELOPER_KEY: 'devkey',
		INITIATOR_ID: 'INIT001',
	};
	const order = {
		trans_id: 'TXN001',
		amount: 12345, // in paise
		acquirer_info: credential,
	};

	beforeEach(() => {
		client = new EkoSeamlessClient();
	});

	describe('createOrder', () => {
		it('returns HOST_FORM with order', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res).toEqual(
				expect.objectContaining({
					status: true,
					type: viewTypes.HOST_FORM,
					form: expect.objectContaining({ trans_id: order.trans_id }), // avoid ref equality issues
				})
			);
		});
	});
});
