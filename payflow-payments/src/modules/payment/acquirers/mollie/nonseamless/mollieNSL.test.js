const { MollieNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('MollieNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-MOLLIE-NSL';
	const credential = {
		API_KEY: 'test_abc123',
		BASE_URL: 'https://api.mollie.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'eur',
		amount: 499.0,
		merchant_order_token: 'MORD-1',
		ord_title: 'Order title',
		desc: 'desc',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new MollieNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the checkout link when the payment is created', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'tr_abc',
					status: 'open',
					_links: { checkout: { href: 'https://www.mollie.com/checkout/tr_abc' } },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://www.mollie.com/checkout/tr_abc');
			expect(res.acquirer_type).toBe('MOLLIE_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'tr_abc' });

			// amount is sent as a 2-decimal string with UPPERCASE currency.
			const [, payload] = axios.post.mock.calls[0];
			expect(payload.amount).toEqual({ currency: 'EUR', value: '499.00' });
			expect(payload.redirectUrl).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(payload.webhookUrl).toBe('https://merchant.example.com/core/acquirer_webhook/mollie');
		});

		it('fails with OUR_END failure_reason when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, { API_KEY: '' });

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('statusCheck', () => {
		it('returns success for a paid payment and records the payment id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'tr_abc', status: 'paid', metadata: { order_id: 'TXN-1' } },
			});
			const ord = { ...order, callbackdata: { id: 'tr_abc' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('paid');
			expect(res.data.payment_id).toBe('tr_abc');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'tr_abc' });
		});

		it('classifies a failed payment as ACQUIRER with the failure reason', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'tr_fail',
					status: 'failed',
					details: { failureReason: 'invalid_card_number', failureMessage: 'Card declined by bank' },
					metadata: { order_id: 'TXN-1' },
				},
			});
			const ord = { ...order, temp_order_id: 'tr_fail', callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('invalid_card_number');
			expect(res.data.failure_message).toBe('Card declined by bank');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a canceled payment as USER', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'tr_cancel', status: 'canceled', metadata: { order_id: 'TXN-1' } },
			});
			const ord = { ...order, callbackdata: { id: 'tr_cancel' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('canceled');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});
	});
});
