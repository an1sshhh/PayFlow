const crypto = require('crypto');

const { UnlimitNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amt) => amt) }));

describe('UnlimitNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-UNL-NSL';
	const credential = {
		TERMINAL_CODE: 'term_123',
		PASSWORD: 'pw_secret',
		CALLBACK_SECRET: 'cb_secret',
		BASE_URL: 'https://sandbox.cardpay.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'USD',
		amount: 49.9,
		desc: 'Order description',
		customer_email: 'jd@example.com',
		customer_mobile: '9999999999',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new UnlimitNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('authenticates, creates a payment, and redirects to the hosted page', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } }) // token
				.mockResolvedValueOnce({
					data: { redirect_url: 'https://sandbox.cardpay.com/redirect/abc', payment_data: { id: 'pay_1' } },
				}); // payment

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://sandbox.cardpay.com/redirect/abc');
			expect(res.acquirer_type).toBe('UNLIMIT_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'pay_1' });

			// First call is the OAuth password grant (form-encoded).
			const [tokenUrl, tokenBody] = axios.post.mock.calls[0];
			expect(tokenUrl).toBe('https://sandbox.cardpay.com/api/auth/token');
			expect(String(tokenBody)).toContain('grant_type=password');
			expect(String(tokenBody)).toContain('terminal_code=term_123');

			// Second call carries the request envelope and MAJOR-unit amount.
			const [payUrl, payBody, payCfg] = axios.post.mock.calls[1];
			expect(payUrl).toBe('https://sandbox.cardpay.com/api/payments');
			expect(payBody.request.id).toEqual(expect.any(String));
			expect(payBody.request.time).toEqual(expect.any(String));
			expect(payBody.merchant_order).toEqual({ id: 'TXN-1', description: 'Order description' });
			expect(payBody.payment_method).toBe('BANKCARD');
			expect(payBody.payment_data).toEqual({ amount: 49.9, currency: 'USD' });
			expect(payBody.return_urls.success_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(payCfg.headers.Authorization).toBe('Bearer TOKEN-1');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { TERMINAL_CODE: '', PASSWORD: '' });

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

		it('classifies a token failure as OUR_END', async () => {
			const err = new Error('Unauthorized');
			err.response = { status: 401, data: { error_description: 'Bad credentials' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'TOKEN_FAILED',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(axios.post).toHaveBeenCalledTimes(1);
		});

		it('classifies a create-payment rejection without redirect_url as a failure', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } }).mockResolvedValueOnce({
				data: {
					payment_data: { id: 'pay_2', status: 'DECLINED', decline_code: '05', decline_reason: 'Do not honour' },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: '05', step: 'CREATE_ORDER' }),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a COMPLETED payment and records the payment id', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } });
			axios.get.mockResolvedValueOnce({
				data: { payment_data: { id: 'pay_1', status: 'COMPLETED' }, merchant_order: { id: 'TXN-1' } },
			});
			const ord = { ...order, temp_order_id: 'pay_1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://sandbox.cardpay.com/api/payments/pay_1',
				expect.objectContaining({ headers: { Authorization: 'Bearer TOKEN-1' } })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('COMPLETED');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('pay_1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'pay_1' });
		});

		it('classifies a DECLINED payment as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					payment_data: { id: 'pay_2', status: 'DECLINED', decline_code: '51', decline_reason: 'Insufficient funds' },
				},
			});
			const ord = { ...order, temp_order_id: 'pay_2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a CANCELLED payment as USER', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } });
			axios.get.mockResolvedValueOnce({ data: { payment_data: { id: 'pay_3', status: 'CANCELLED' } } });
			const ord = { ...order, temp_order_id: 'pay_3' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
		});

		it('returns OUR_END failure when no payment reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, temp_order_id: undefined }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts a refund with the converted amount and request envelope', async () => {
			convertRefundAmount.mockReturnValueOnce(49.9);
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } })
				.mockResolvedValueOnce({ data: { refund_data: { id: 'rf_1', status: 'COMPLETED' } } });
			const ord = { ...order, temp_order_id: 'pay_1' };

			const res = await client.refund(reqId, ord, credential, 49.9);

			expect(convertRefundAmount).toHaveBeenCalledWith(49.9, 'UNLIMIT', 'NSL');
			const [url, body] = axios.post.mock.calls[1];
			expect(url).toBe('https://sandbox.cardpay.com/api/refunds');
			expect(body.payment_data).toEqual({ id: 'pay_1' });
			expect(body.refund_data).toEqual(expect.objectContaining({ amount: 49.9 }));
			expect(res).toEqual({
				success: true,
				status_code: 'COMPLETED',
				refundid: 'rf_1',
				raw_response: { refund_data: { id: 'rf_1', status: 'COMPLETED' } },
			});
		});

		it('returns normalized error on failure', async () => {
			const err = new Error('Bad');
			err.response = { status: 400, data: { message: 'Bad refund' } };
			axios.post.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } }).mockRejectedValueOnce(err);

			const res = await client.refund(reqId, { ...order, temp_order_id: 'pay_1' }, credential, 10);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Bad refund');
			expect(res.error_code).toBe(400);
		});
	});

	describe('webhook', () => {
		it('verifies a valid signature on a COMPLETED callback', async () => {
			const rawBody = JSON.stringify({
				merchant_order: { id: 'TXN-1' },
				payment_data: { id: 'pay_1', status: 'COMPLETED' },
			});
			const signature = crypto.createHash('sha512').update(`${rawBody}${credential.CALLBACK_SECRET}`).digest('hex');

			const res = await client.webhook({ headers: { signature }, rawBody, body: JSON.parse(rawBody) }, credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('COMPLETED');
			expect(res.data.payment_id).toBe('pay_1');
			expect(res.data.payment_ref).toBe('TXN-1');
		});

		it('adds ACQUIRER failure_* fields on a verified DECLINED callback', async () => {
			const rawBody = JSON.stringify({
				merchant_order: { id: 'TXN-1' },
				payment_data: { id: 'pay_2', status: 'DECLINED', decline_code: '05', decline_reason: 'Do not honour' },
			});
			const signature = crypto.createHash('sha512').update(`${rawBody}${credential.CALLBACK_SECRET}`).digest('hex');

			const res = await client.webhook({ headers: { signature }, rawBody, body: JSON.parse(rawBody) }, credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '05',
					failure_message: 'Do not honour',
					failure_step: 'WEBHOOK',
				})
			);
		});

		it('rejects a tampered signature', async () => {
			const rawBody = JSON.stringify({ payment_data: { id: 'pay_1', status: 'COMPLETED' } });

			const res = await client.webhook(
				{ headers: { signature: 'deadbeef' }, rawBody, body: JSON.parse(rawBody) },
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
