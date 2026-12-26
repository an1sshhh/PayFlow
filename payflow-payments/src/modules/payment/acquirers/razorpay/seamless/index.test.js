const { payoutTransaction } = require('./index');

describe('Razorpay seamless payout integration', () => {
	test('returns stubbed payout object when credentials present', async () => {
		const order = {
			_id: 'order_1',
			trans_id: 'tx_123',
			amount: 1000000, // paise
			purpose: 'refund',
			transfer_type: { type: 'bank', account_number: '111111111111', ifsc_code: 'IBKL0009876', beneficiary_name: 'Rahul' },
			acquirer_info: { MID: 'mid_test', PASSWORD: 'pwd_test', ORDER_URL: 'https://api.razorpay.com/v1/' },
			merchant: { name: 'Test Merchant' },
		};

		const resp = await payoutTransaction(order, {});

		expect(resp).toBeDefined();
		expect(resp).toHaveProperty('id', 'pout_00000000000001');
		expect(resp).toHaveProperty('status', 'queued');
		expect(resp).toHaveProperty('amount', 1000000);
		expect(resp.reference_id).toBe('Acme Transaction ID 12345');
	});

	test('returns failure when credentials missing', async () => {
		const order = {
			_id: 'order_2',
			trans_id: 'tx_456',
			amount: 1000,
			transfer_type: { type: 'bank' },
		};

		const resp = await payoutTransaction(order, {});
		// function returns an object with status: 'FAILURE' and message when credentials missing
		expect(resp).toBeDefined();
		expect(resp).toHaveProperty('status', 'FAILURE');
		expect(resp).toHaveProperty('message', 'Missing acquirer credentials');
	});
});
