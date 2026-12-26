const { HitpayNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount),
}));

describe('HitpayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-HP-NSL';
	const credential = {
		API_KEY: 'hp_key_abc',
		SALT: 'hp_salt_123',
		BASE_URL: 'https://api.sandbox.hit-pay.com/v1',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'SGD',
		amount: 49.9,
		merchant_order_token: 'MORD-1',
		ord_title: 'Order title',
		desc: 'desc',
		customer_email: 'jd@example.com',
		customer_name: 'John D',
		billing_details: { name: 'John D', email: 'jd@example.com', phone: '9999999999' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new HitpayNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the hosted url when the payment request is created', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'PR-1',
					url: 'https://securecheckout.sandbox.hit-pay.com/payment-request/@pr/1',
					status: 'pending',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://securecheckout.sandbox.hit-pay.com/payment-request/@pr/1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PR-1' });

			const [url, body, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.sandbox.hit-pay.com/v1/payment-requests');
			expect(config.headers['X-BUSINESS-API-KEY']).toBe(credential.API_KEY);
			const params = new URLSearchParams(body);
			expect(params.get('amount')).toBe('49.90');
			expect(params.get('currency')).toBe('SGD');
			expect(params.get('reference_number')).toBe('TXN-1');
			expect(params.get('redirect_url')).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(params.get('webhook')).toBe('https://merchant.example.com/core/acquirer_webhook/hitpay');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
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

		it('classifies an acquirer rejection as ACQUIRER on a non-success response', async () => {
			axios.post.mockResolvedValueOnce({ data: { errors: { amount: ['The amount must be at least 1.'] } } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', step: 'CREATE_ORDER' }) }
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a completed payment request and records the charge id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'PR-1', status: 'completed', payments: [{ id: 'CHG-1', status: 'succeeded' }] },
			});
			const ord = { ...order, temp_order_id: 'PR-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('completed');
			expect(res.data.payment_id).toBe('CHG-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'CHG-1' });
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.sandbox.hit-pay.com/v1/payment-requests/PR-1',
				expect.objectContaining({
					headers: expect.objectContaining({ 'X-BUSINESS-API-KEY': credential.API_KEY }),
				})
			);
		});

		it('classifies a failed payment request as ACQUIRER', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'PR-1', status: 'failed', payments: [{ id: 'CHG-2', status: 'failed' }] },
			});
			const ord = { ...order, temp_order_id: 'PR-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies an expired payment request as USER', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'PR-1', status: 'expired', payments: [] } });
			const ord = { ...order, temp_order_id: 'PR-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('EXPIRED');
		});

		it('returns OUR_END failure when no payment reference is present', async () => {
			const ord = { ...order, temp_order_id: undefined };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('verifies a valid hmac', async () => {
			const crypto = require('crypto');
			const data = { payment_id: 'CHG-1', payment_request_id: 'PR-1', status: 'completed' };
			const signable = Object.keys(data)
				.sort()
				.map((k) => `${k}=${data[k]}`)
				.join('');
			data.hmac = crypto.createHmac('sha256', credential.SALT).update(signable).digest('hex');

			const res = await client.webhook(reqId, data, credential);
			expect(res.verified).toBe(true);
			expect(res.data.payment_id).toBe('CHG-1');
			expect(res.data.status_code).toBe('completed');
		});

		it('rejects a tampered hmac', async () => {
			const res = await client.webhook(
				reqId,
				{ payment_id: 'CHG-1', payment_request_id: 'PR-1', status: 'completed', hmac: 'deadbeef' },
				credential
			);
			expect(res.verified).toBe(false);
		});
	});

	describe('refund', () => {
		it('initiates a refund via the charge payment_id', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'RFD-1', amount_refunded: 49.9 } });
			const ord = { ...order, acquirer_transaction_id: 'CHG-1' };

			const res = await client.refund(reqId, ord, credential, 49.9);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_INITIATED');
			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.sandbox.hit-pay.com/v1/refund');
			expect(new URLSearchParams(body).get('payment_id')).toBe('CHG-1');
		});

		it('fails without an acquirer_transaction_id', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 49.9);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NO_PAYMENT_ID');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
