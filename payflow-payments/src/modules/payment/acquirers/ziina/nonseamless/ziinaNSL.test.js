const { ZiinaNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount),
}));

describe('ZiinaNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-ZIINA-NSL';
	const credential = {
		API_KEY: 'ziina_api_key_abc',
		TEST_MODE: true,
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'AED',
		amount: 499.0,
		desc: 'Order description',
		ord_title: 'Order title',
		temp_order_id: '',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new ZiinaNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to redirect_url with a minor-unit (fils) amount on success', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'PI-1',
					redirect_url: 'https://pay.ziina.com/payment_intent/PI-1',
					status: 'requires_payment_instrument',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://pay.ziina.com/payment_intent/PI-1');
			expect(res.acquirer_type).toBe('ZIINA_NSL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api-v2.ziina.com/api/payment_intent',
				expect.objectContaining({
					amount: 49900,
					currency_code: 'AED',
					success_url: 'https://merchant.example.com/core/payment/response/OID-1',
					cancel_url: 'https://merchant.example.com/core/payment/response/OID-1',
					test: true,
				}),
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer ziina_api_key_abc' }),
				})
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PI-1' });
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

		it('classifies an acquirer rejection as ACQUIRER when no redirect_url is returned', async () => {
			axios.post.mockResolvedValueOnce({ data: { message: 'currency not supported' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: 'currency not supported',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a completed payment intent', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'PI-1', status: 'completed' } });
			const ord = { ...order, temp_order_id: 'PI-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('completed');
			expect(res.data.payment_id).toBe('PI-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://api-v2.ziina.com/api/payment_intent/PI-1',
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer ziina_api_key_abc' }),
				})
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'PI-1' });
		});

		it('classifies a failed payment intent as ACQUIRER', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'PI-2', status: 'failed', message: 'Card declined by issuer' },
			});
			const ord = { ...order, temp_order_id: 'PI-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Card declined by issuer');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a cancelled payment intent as USER', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'PI-3', status: 'cancelled' } });
			const ord = { ...order, temp_order_id: 'PI-3' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
		});

		it('returns OUR_END failure when no payment intent reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, temp_order_id: '', callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});
});
