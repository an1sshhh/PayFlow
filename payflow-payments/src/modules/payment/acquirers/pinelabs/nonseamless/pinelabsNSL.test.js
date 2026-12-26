const crypto = require('crypto');

const { PinelabsNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('PinelabsNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PL-NSL';
	const credential = {
		CLIENT_ID: 'cid_abc',
		CLIENT_SECRET: 'secret_xyz',
		WEBHOOK_SECRET: 'whsec_123',
		BASE_URL: 'https://pluraluat.v2.pinepg.in',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'INR',
		amount: 499.0,
		customer_email: 'jd@example.com',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_mobile: '9999999999',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new PinelabsNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('authenticates, creates a checkout order, and redirects to the hosted page', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } }) // token
				.mockResolvedValueOnce({
					data: { data: { order_id: 'PL-ORD-1', redirect_url: 'https://checkout.pluralpay.in/pay/PL-ORD-1' } },
				}); // checkout order

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://checkout.pluralpay.in/pay/PL-ORD-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PL-ORD-1' });

			// Amount must be sent in MINOR units (paise).
			const createCall = axios.post.mock.calls[1];
			expect(createCall[0]).toBe('https://pluraluat.v2.pinepg.in/api/checkout/v1/orders');
			expect(createCall[1].order_amount).toEqual({ value: 49900, currency: 'INR' });
			expect(createCall[1].merchant_order_reference).toBe('TXN-1');
			expect(createCall[1].callback_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { CLIENT_ID: '', CLIENT_SECRET: '' });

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

		it('classifies a create-order rejection as ACQUIRER', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } })
				.mockResolvedValueOnce({ data: { error_code: 'INVALID_AMOUNT', error_message: 'Amount too small' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INVALID_AMOUNT',
						message: 'Amount too small',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a network exception without an acquirer body as OUR_END', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } })
				.mockRejectedValueOnce(new Error('socket hang up'));

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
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
		it('returns success for a PROCESSED order and records the payment id', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					data: {
						order_id: 'PL-ORD-1',
						status: 'PROCESSED',
						merchant_order_reference: 'TXN-1',
						payments: [{ id: 'PAY-1' }],
					},
				},
			});
			const ord = { ...order, temp_order_id: 'PL-ORD-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PROCESSED');
			expect(res.data.payment_id).toBe('PAY-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'PAY-1' });
			expect(axios.get).toHaveBeenCalledWith(
				'https://pluraluat.v2.pinepg.in/api/pay/v1/orders/PL-ORD-1',
				expect.any(Object)
			);
		});

		it('classifies a FAILED order as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					data: {
						order_id: 'PL-ORD-1',
						status: 'FAILED',
						payments: [{ id: 'PAY-2', error_code: '51', error_message: 'Insufficient funds' }],
					},
				},
			});
			const ord = { ...order, temp_order_id: 'PL-ORD-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a CANCELLED order as USER', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({ data: { data: { order_id: 'PL-ORD-1', status: 'CANCELLED' } } });
			const ord = { ...order, temp_order_id: 'PL-ORD-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
		});

		it('does not emit failure fields for a pending order', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({ data: { data: { order_id: 'PL-ORD-1', status: 'PENDING' } } });
			const ord = { ...order, temp_order_id: 'PL-ORD-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns OUR_END failure when no order reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {}, temp_order_id: undefined }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts the refund in minor units against the Plural order id', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } }).mockResolvedValueOnce({
				data: {
					data: {
						order_id: 'RF-1',
						parent_order_id: 'PL-ORD-1',
						merchant_order_reference: 'TXN-1_RF_1',
						status: 'PROCESSED',
					},
				},
			});
			const ord = { ...order, temp_order_id: 'PL-ORD-1' };

			// Refund amount arrives in MINOR units (paise), same unit as order.amount.
			const res = await client.refund(reqId, ord, credential, 10050);

			expect(res.success).toBe(true);
			expect(res.payment_id).toBe('RF-1');
			expect(res.payment_ref).toBe('TXN-1_RF_1');
			expect(res.status_code).toBe('REFUNDED');
			const refundCall = axios.post.mock.calls[1];
			expect(refundCall[0]).toBe('https://pluraluat.v2.pinepg.in/api/pay/v1/refunds/PL-ORD-1');
			expect(refundCall[1].order_amount).toEqual({ value: 10050, currency: 'INR' });
			expect(refundCall[1].merchant_order_reference).toMatch(/^TXN-1_RF_/);
		});
	});

	describe('webhook', () => {
		it('verifies a valid signature and maps a PROCESSED order to success', async () => {
			const rawBody = JSON.stringify({
				data: { order_id: 'PL-ORD-1', status: 'PROCESSED', merchant_order_reference: 'TXN-1' },
			});
			const signature = crypto.createHmac('sha256', credential.WEBHOOK_SECRET).update(rawBody).digest('hex');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-plural-signature': signature }, rawBody, body: JSON.parse(rawBody) },
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('PL-ORD-1');
			expect(res.data.payment_ref).toBe('TXN-1');
		});

		it('classifies a verified FAILED webhook as ACQUIRER at step WEBHOOK', async () => {
			const rawBody = JSON.stringify({
				data: { order_id: 'PL-ORD-1', status: 'FAILED', error_code: 'Z9', error_message: 'Insufficient balance' },
			});
			const signature = crypto.createHmac('sha256', credential.WEBHOOK_SECRET).update(rawBody).digest('hex');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-plural-signature': signature }, rawBody, body: JSON.parse(rawBody) },
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('Z9');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects a tampered signature', async () => {
			const rawBody = JSON.stringify({ data: { order_id: 'PL-ORD-1', status: 'PROCESSED' } });

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-plural-signature': 'deadbeef' }, rawBody, body: JSON.parse(rawBody) },
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
