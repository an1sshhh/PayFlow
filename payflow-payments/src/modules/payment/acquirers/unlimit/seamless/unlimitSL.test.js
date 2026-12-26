const crypto = require('crypto');

const { UnlimitSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amt) => amt) }));

describe('UnlimitSeamlessClient', () => {
	let client;
	const reqId = 'REQ-UNL-SL';
	const credential = {
		TERMINAL_CODE: 'term_123',
		PASSWORD: 'pw_secret',
		CALLBACK_SECRET: 'cb_secret',
		BASE_URL: 'https://sandbox.cardpay.com',
	};
	const baseOrder = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'USD',
		amount: 123.45,
		desc: 'Test Pay',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4242424242424242',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	beforeEach(() => {
		client = new UnlimitSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };

			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('sends the card as pan/holder/expiration MM\\/YYYY and MAJOR-unit amount', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } })
				.mockResolvedValueOnce({ data: { payment_data: { id: 'pay_1', status: 'COMPLETED' } } });

			await client.createOrder(reqId, baseOrder, {}, credential);

			const [payUrl, payBody] = axios.post.mock.calls[1];
			expect(payUrl).toBe('https://sandbox.cardpay.com/api/payments');
			expect(payBody.card_account.card).toEqual({
				pan: '4242424242424242',
				holder: 'A B',
				expiration: '12/2030',
				security_code: '123',
			});
			expect(payBody.payment_data).toEqual({ amount: 123.45, currency: 'USD' });
			expect(payBody.payment_method).toBe('BANKCARD');
			expect(payBody.request.id).toEqual(expect.any(String));
		});

		it('COMPLETED -> success redirect to our response handler and saves temp_order_id', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } })
				.mockResolvedValueOnce({ data: { payment_data: { id: 'pay_2', status: 'COMPLETED' } } });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'pay_2' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://merchant.example.com/core/payment/response/OID-1',
			});
		});

		it('3DS -> redirects to the returned redirect_url', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } }).mockResolvedValueOnce({
				data: { redirect_url: 'https://3ds.unlimit/redirect', payment_data: { id: 'pay_3', status: 'IN_PROGRESS' } },
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'pay_3' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://3ds.unlimit/redirect',
			});
		});

		it('DECLINED -> persists ACQUIRER failure_reason with CREATE_ORDER step and renders an error', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } }).mockResolvedValueOnce({
				data: {
					payment_data: { id: 'pay_4', status: 'DECLINED', decline_code: '05', decline_reason: 'Do not honour' },
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			// First updateOne saves temp_order_id, second persists failure_reason.
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '05',
						message: 'Do not honour',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('CANCELLED -> persists USER failure_reason', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } })
				.mockResolvedValueOnce({ data: { payment_data: { id: 'pay_5', status: 'CANCELLED' } } });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder(reqId, baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({ source: 'USER', step: 'CREATE_ORDER' }),
				}
			);
		});

		it('persists OUR_END TOKEN_FAILED when authentication fails', async () => {
			const err = new Error('Unauthorized');
			err.response = { status: 401, data: { error_description: 'Bad credentials' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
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

		it('persists OUR_END failure_reason when the payment call throws without a response body', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } })
				.mockRejectedValueOnce(new Error('Network Error'));

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'Network Error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for an AUTHORIZED payment', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } });
			axios.get.mockResolvedValueOnce({
				data: { payment_data: { id: 'pay_1', status: 'AUTHORIZED' }, merchant_order: { id: 'TXN-1' } },
			});
			const order = { ...baseOrder, temp_order_id: 'pay_1' };

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('AUTHORIZED');
			expect(res.data.payment_id).toBe('pay_1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns flat failure_* fields on a DECLINED payment', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					payment_data: { id: 'pay_2', status: 'DECLINED', decline_code: '51', decline_reason: 'Insufficient funds' },
				},
			});
			const order = { ...baseOrder, temp_order_id: 'pay_2' };

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '51',
					failure_message: 'Insufficient funds',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields on a pending IN_PROGRESS payment', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } });
			axios.get.mockResolvedValueOnce({ data: { payment_data: { id: 'pay_3', status: 'IN_PROGRESS' } } });
			const order = { ...baseOrder, temp_order_id: 'pay_3' };

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('fails when temp_order_id is missing', async () => {
			const res = await client.statusCheck(reqId, { ...baseOrder }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts a refund with the converted amount against the payment id', async () => {
			convertRefundAmount.mockReturnValueOnce(55.55);
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'TOKEN-1' } })
				.mockResolvedValueOnce({ data: { refund_data: { id: 'rf_1', status: 'COMPLETED' } } });
			const order = { ...baseOrder, temp_order_id: 'pay_200' };

			const res = await client.refund(reqId, order, credential, 55.55);

			expect(convertRefundAmount).toHaveBeenCalledWith(55.55, 'UNLIMIT', 'SL');
			const [url, body] = axios.post.mock.calls[1];
			expect(url).toBe('https://sandbox.cardpay.com/api/refunds');
			expect(body.payment_data).toEqual({ id: 'pay_200' });
			expect(body.refund_data).toEqual(expect.objectContaining({ amount: 55.55 }));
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

			const res = await client.refund(reqId, { ...baseOrder, temp_order_id: 'pay_300' }, credential, 10);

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
			expect(res.data.payment_id).toBe('pay_1');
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
