const { PaidySeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('PaidySeamlessClient', () => {
	let client;
	const reqId = 'REQ-PAIDY-SL';
	const credential = {
		SECRET_KEY: 'sk_test_paidy_123',
		STORE_NAME: 'PayFlow Store',
		BASE_URL: 'https://api.paidy.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'JPY',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com', phone: '08000000000' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new PaidySeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the payment and returns the hosted-checkout URL via the seamless envelope', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'pay-1', status: 'created', checkout_url: 'https://api.paidy.com/checkout/pay-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			// Seamless envelope (mirrors the shipped PayPal seamless client verbatim).
			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toBe('');
			expect(res.method).toBe('get');
			expect(res.action_url).toBeTruthy();
			expect(res.action_url).toContain('https://api.paidy.com/checkout/pay-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'pay-1' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.paidy.com/payments');
			// MONEY: JPY is zero-decimal — amount must be the integer 499, NOT 49900.
			expect(payload.amount).toBe(499);
			expect(payload.currency).toBe('JPY');
			expect(payload.store_name).toBe('PayFlow Store');
			expect(payload.order.items).toHaveLength(1);
			expect(payload.order.items[0].unit_price).toBe(499);
			expect(payload.order.order_ref).toBe('TXN-1');
			expect(config.headers.Authorization).toBe('Bearer sk_test_paidy_123');
			expect(config.headers['Paidy-Version']).toBe('2018-04-10');
			expect(config.metadata.type).toBe('SL');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { SECRET_KEY: '' });

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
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

		it('classifies a Paidy 5xx error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 502');
			err.response = { status: 502, data: { code: 'gateway_error', message: 'Upstream error' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'gateway_error',
						message: 'Upstream error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('captures an authorized payment and returns success', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'pay-1', status: 'authorized', order: { order_ref: 'TXN-1' } } });
			axios.post.mockResolvedValueOnce({ data: { id: 'pay-1', status: 'closed', order: { order_ref: 'TXN-1' } } });
			const ord = { ...order, acquirer_transaction_id: 'pay-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('closed');
			expect(res.data.payment_id).toBe('pay-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.paidy.com/payments/pay-1',
				expect.objectContaining({ headers: expect.objectContaining({ 'Paidy-Version': '2018-04-10' }) })
			);
			expect(axios.post).toHaveBeenCalledWith('https://api.paidy.com/payments/pay-1/captures', {}, expect.any(Object));
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'pay-1' });
		});

		it('returns success without capture for an already closed payment', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'pay-2', status: 'closed', order: { order_ref: 'TXN-1' } } });
			const ord = { ...order, acquirer_transaction_id: 'pay-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('closed');
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies a rejected payment as ACQUIRER with failure fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'pay-3', status: 'rejected' } });
			const ord = { ...order, acquirer_transaction_id: 'pay-3' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('rejected');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('rejected');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling Paidy', async () => {
			const ord = { ...order, callbackdata: { paidy_status: 'cancel' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns OUR_END failure when no payment reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds via /refunds with the converted amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'rf-1', payment_id: 'pay-1' } });
			const ord = { ...order, acquirer_transaction_id: 'pay-1' };

			const res = await client.refund(reqId, ord, credential, 499);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('pay-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(499, 'PAIDY', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.paidy.com/refunds',
				expect.objectContaining({ payment_id: 'pay-1', amount: 499 }),
				expect.any(Object)
			);
		});

		it('fails when no Paidy payment id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 499);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Paidy payment id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts an authorized payment push', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { data: { id: 'pay-1', status: 'authorized', order: { order_ref: 'TXN-1' } } }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pay-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a rejected payment push as ACQUIRER on the WEBHOOK step', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { data: { id: 'pay-2', status: 'rejected' } }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
