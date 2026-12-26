const { OpenNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn(() => 499) }));

describe('OpenNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-OPEN-NSL';
	const credential = {
		ACCESS_KEY: 'access_abc',
		SECRET_KEY: 'secret_xyz',
		BASE_URL: 'https://sandbox.api.layer.money',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'INR',
		amount: 49900,
		merchant_order_token: 'MORD-1',
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com', phone: '9999999999' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new OpenNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the hosted checkout URL when the payment is created', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'pay_1', url: 'https://sandbox.layer.money/checkout/pay_1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://sandbox.layer.money/checkout/pay_1');
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('OPEN_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'pay_1' });
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.api.layer.money/payments/create');
			expect(payload).toEqual(
				expect.objectContaining({
					amount: 49900,
					currency: 'INR',
					mtx: 'TXN-1',
					callback_url: 'https://merchant.example.com/core/payment/response/OID-1',
				})
			);
		});

		it('redirects via HOSTED_URL when only a payment token is returned', async () => {
			axios.post.mockResolvedValueOnce({ data: { payment_token_id: 'tok_1' } });

			const res = await client.createOrder(reqId, order, null, {
				...credential,
				HOSTED_URL: 'https://payments.open.money/checkout',
			});

			expect(res.success).toBe(true);
			expect(res.render_data.action_url).toBe('https://payments.open.money/checkout?payment_token=tok_1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'tok_1' });
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { ACCESS_KEY: '', SECRET_KEY: '' });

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
			axios.post.mockResolvedValueOnce({
				data: { error_code: 'invalid_amount', error_message: 'Amount below minimum' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'invalid_amount',
						message: 'Amount below minimum',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a captured payment and records the payment id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'pay_1', status: 'captured', payment_id: 'OPEN-1', mtx: 'TXN-1' },
			});
			const ord = { ...order, temp_order_id: 'pay_1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('captured');
			expect(res.data.payment_id).toBe('OPEN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'OPEN-1' });
			expect(axios.get.mock.calls[0][0]).toBe('https://sandbox.api.layer.money/payments/pay_1');
		});

		it('classifies a failed payment as ACQUIRER with the failure reason', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'pay_2',
					status: 'failed',
					payment_id: 'OPEN-2',
					error_code: 'payment_declined',
					error_message: 'Card declined by bank',
				},
			});
			const ord = { ...order, temp_order_id: 'pay_2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('payment_declined');
			expect(res.data.failure_message).toBe('Card declined by bank');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a cancelled payment as USER', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'pay_3', status: 'cancelled', payment_id: 'OPEN-3' },
			});
			const ord = { ...order, temp_order_id: 'pay_3' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Payment cancelled by customer on Open page');
		});

		it('returns OUR_END failure when no payment reference is present', async () => {
			const ord = { ...order, callbackdata: {}, temp_order_id: undefined };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('initiates a refund with the converted amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'rf_1', status: 'initiated' } });
			const ord = { ...order, acquirer_transaction_id: 'OPEN-1' };

			const res = await client.refund(reqId, ord, credential, 49900);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_INITIATED');
			expect(convertRefundAmount).toHaveBeenCalledWith(49900, 'OPEN', 'NSL');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.api.layer.money/payments/OPEN-1/refund');
			expect(payload).toEqual(expect.objectContaining({ amount: 499, mtx: 'TXN-1' }));
		});

		it('fails without an acquirer payment id and does not call the API', async () => {
			const ord = { ...order, acquirer_transaction_id: undefined, temp_order_id: undefined };
			const res = await client.refund(reqId, ord, credential, 49900);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NO_PAYMENT_ID');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('verifies a valid HMAC-SHA256 signature', async () => {
			const crypto = require('crypto');
			const body = { id: 'pay_1', status: 'captured', payment_id: 'OPEN-1', mtx: 'TXN-1' };
			const rawBody = JSON.stringify(body);
			const signature = crypto.createHmac('sha256', credential.SECRET_KEY).update(rawBody).digest('hex');

			const res = await client.webhook(reqId, { headers: { 'x-o-signature': signature }, rawBody, body }, credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('OPEN-1');
		});

		it('rejects a tampered signature', async () => {
			const body = { id: 'pay_1', status: 'captured' };
			const res = await client.webhook(
				reqId,
				{ headers: { 'x-o-signature': 'deadbeef' }, rawBody: JSON.stringify(body), body },
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
