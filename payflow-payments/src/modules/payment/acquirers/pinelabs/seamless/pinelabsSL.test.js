const crypto = require('crypto');

const { PinelabsSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('PinelabsSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PL-SL';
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
		payment_method_details: {
			type: 'CARD',
			card_details: { card_number: '4111111111111111', card_cvv: '123', exp_date: '12/28' },
		},
	};

	beforeEach(() => {
		client = new PinelabsSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the order, submits the card S2S, and redirects to the 3DS challenge', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } }) // token
				.mockResolvedValueOnce({ data: { data: { order_id: 'PL-ORD-1' } } }) // create order
				.mockResolvedValueOnce({
					data: { data: { status: 'PENDING', challenge_url: 'https://acs.pluralpay.in/3ds/PL-ORD-1' } },
				}); // create payment

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe('https://acs.pluralpay.in/3ds/PL-ORD-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PL-ORD-1' });

			// Order amount in MINOR units (paise); card details submitted S2S.
			const orderCall = axios.post.mock.calls[1];
			expect(orderCall[0]).toBe('https://pluraluat.v2.pinepg.in/api/pay/v1/orders');
			expect(orderCall[1].order_amount).toEqual({ value: 49900, currency: 'INR' });
			const paymentCall = axios.post.mock.calls[2];
			expect(paymentCall[0]).toBe('https://pluraluat.v2.pinepg.in/api/pay/v1/orders/PL-ORD-1/payments');
			expect(paymentCall[1].payments[0].payment_option.card_details).toEqual({
				name: 'John Doe',
				card_number: '4111111111111111',
				cvv: '123',
				expiry_month: '12',
				expiry_year: '2028',
			});
		});

		it('hands a PROCESSED payment back to our response handler', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } })
				.mockResolvedValueOnce({ data: { data: { order_id: 'PL-ORD-1' } } })
				.mockResolvedValueOnce({ data: { data: { status: 'PROCESSED' } } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
		});

		it('rejects non-CARD payment methods', async () => {
			const upiOrder = { ...order, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };

			const res = await client.createOrder(reqId, upiOrder, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { CLIENT_ID: '', CLIENT_SECRET: '' });

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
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

		it('classifies a synchronous decline as ACQUIRER and persists failure_reason', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } })
				.mockResolvedValueOnce({ data: { data: { order_id: 'PL-ORD-1' } } })
				.mockResolvedValueOnce({
					data: { data: { status: 'FAILED', error_code: '51', error_message: 'Insufficient funds' } },
				});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '51',
						message: 'Insufficient funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a network exception without an acquirer body as OUR_END', async () => {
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
		it('returns the PROCESSED status without failure fields', async () => {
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

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
		});

		it('returns a STATUS_CHECK_ERROR envelope when the reference is missing', async () => {
			const res = await client.statusCheck(reqId, { ...order, temp_order_id: undefined }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('converts via convertRefundAmount and posts the refund in minor units', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } }).mockResolvedValueOnce({
				data: {
					data: {
						order_id: 'RF-1',
						parent_order_id: 'PL-ORD-1',
						status: 'PROCESSED',
					},
				},
			});
			const ord = { ...order, temp_order_id: 'PL-ORD-1' };

			// Refund amount arrives in MINOR units (paise), same unit as order.amount.
			const res = await client.refund(reqId, ord, credential, 10050);

			expect(res.success).toBe(true);
			expect(res.refundid).toBe('RF-1');
			expect(res.status_code).toBe('REFUNDED');
			expect(convertRefundAmount).toHaveBeenCalledWith(10050, 'PINELABS', 'SL');
			const refundCall = axios.post.mock.calls[1];
			expect(refundCall[0]).toBe('https://pluraluat.v2.pinepg.in/api/pay/v1/refunds/PL-ORD-1');
			expect(refundCall[1].order_amount).toEqual({ value: 10050, currency: 'INR' });
			expect(refundCall[1].merchant_order_reference).toMatch(/^TXN-1_RF_/);
		});
	});

	describe('webhook', () => {
		it('classifies a verified FAILED webhook as ACQUIRER at step WEBHOOK', async () => {
			const rawBody = JSON.stringify({
				data: { order_id: 'PL-ORD-1', status: 'FAILED', error_code: 'Z9', error_message: 'Insufficient balance' },
			});
			const signature = crypto.createHmac('sha256', credential.WEBHOOK_SECRET).update(rawBody).digest('hex');

			const res = await client.webhook({
				headers: { 'x-plural-signature': signature },
				rawBody,
				body: JSON.parse(rawBody),
				credential,
			});

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects a tampered signature', async () => {
			const rawBody = JSON.stringify({ data: { order_id: 'PL-ORD-1', status: 'PROCESSED' } });

			const res = await client.webhook({
				headers: { 'x-plural-signature': 'deadbeef' },
				rawBody,
				body: JSON.parse(rawBody),
				credential,
			});

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
