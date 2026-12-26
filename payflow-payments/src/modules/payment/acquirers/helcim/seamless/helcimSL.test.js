const { HelcimSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('HelcimSeamlessClient', () => {
	let client;
	const reqId = 'REQ-HC-SL';
	const credential = {
		API_TOKEN: 'helcim_api_token_abc',
		BASE_URL: 'https://api.helcim.com/v2',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'usd',
		amount: 49.9,
		temp_order_id: '',
		ipaddress: '203.0.113.7',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_email: 'jd@example.com',
		customer_mobile: '9999999999',
		payment_method_details: {
			type: 'CARD',
			card_details: { card_number: '4111111111111111', exp_date: '12/28', card_cvv: '123' },
		},
	};

	beforeEach(() => {
		client = new HelcimSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment methods without calling Helcim', async () => {
			const ord = { ...order, payment_method_details: { type: 'UPI' } };

			const res = await client.createOrder(reqId, ord, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns success and hands back to the response handler on APPROVED', async () => {
			axios.post.mockResolvedValueOnce({ data: { transactionId: 25764674, status: 'APPROVED' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: '25764674' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.helcim.com/v2/payment/purchase');
			expect(payload).toEqual({
				amount: 49.9,
				currency: 'USD',
				ipAddress: '203.0.113.7',
				cardData: { cardNumber: '4111111111111111', cardExpiry: '1228', cardCVV: '123' },
			});
			expect(config.headers['api-token']).toBe(credential.API_TOKEN);
			expect(config.headers['idempotency-key']).toHaveLength(25);
		});

		it('persists an ACQUIRER failure_reason and renders an error on DECLINED', async () => {
			axios.post.mockResolvedValueOnce({ data: { transactionId: 25764675, status: 'DECLINED' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'DECLINED',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('redirects when Helcim returns a redirect URL (3DS-style)', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transactionId: 25764676, status: 'PENDING', redirectUrl: 'https://helcim.example/3ds' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.action_url).toBe('https://helcim.example/3ds');
		});

		it('classifies a validation error body as OUR_END', async () => {
			axios.post.mockRejectedValueOnce({
				response: { status: 400, data: { errors: { cardData: 'invalid card number' } } },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'VALIDATION_ERROR',
						message: 'cardData: invalid card number',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a network exception (no acquirer body) as OUR_END', async () => {
			axios.post.mockRejectedValueOnce(new Error('socket hang up'));

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for an APPROVED transaction', async () => {
			axios.get.mockResolvedValueOnce({
				data: { transactionId: 25764674, status: 'APPROVED', invoiceNumber: 'INV-1' },
			});
			const ord = { ...order, temp_order_id: '25764674' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('APPROVED');
			expect(res.data.payment_id).toBe('25764674');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.helcim.com/v2/card-transactions/25764674',
				expect.any(Object)
			);
		});

		it('classifies a DECLINED transaction as ACQUIRER at AUTHORIZATION', async () => {
			axios.get.mockResolvedValueOnce({ data: { transactionId: 25764675, status: 'DECLINED' } });
			const ord = { ...order, temp_order_id: '25764675' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('DECLINED');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('fails with OUR_END when temp_order_id is missing', async () => {
			const res = await client.statusCheck(reqId, { ...order, temp_order_id: '' }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts a refund with the converted amount against the original transaction', async () => {
			axios.post.mockResolvedValueOnce({ data: { transactionId: 998877, status: 'APPROVED' } });
			const ord = { ...order, temp_order_id: '25764674' };

			const res = await client.refund(reqId, ord, credential, 10.5);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('APPROVED');
			expect(res.refundid).toBe('998877');
			expect(convertRefundAmount).toHaveBeenCalledWith(10.5, 'HELCIM', 'SL');

			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.helcim.com/v2/payment/refund');
			expect(payload).toEqual({
				amount: 10.5,
				currency: 'USD',
				originalTransactionId: '25764674',
				ipAddress: '203.0.113.7',
			});
		});

		it('returns the acquirer error on a failed refund', async () => {
			axios.post.mockRejectedValueOnce({
				response: { status: 400, data: { errors: 'transaction not refundable' } },
			});

			const res = await client.refund(reqId, order, credential, 10.5);

			expect(res.success).toBe(false);
			expect(res.message).toBe('transaction not refundable');
			expect(res.error_code).toBe(400);
		});
	});

	describe('webhook', () => {
		it('rejects when no verifier token is configured', async () => {
			const res = await client.webhook({
				headers: { 'webhook-signature': 'v1,abc' },
				rawBody: '{}',
				body: { id: '1', type: 'cardTransaction' },
				credential: {},
			});

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
