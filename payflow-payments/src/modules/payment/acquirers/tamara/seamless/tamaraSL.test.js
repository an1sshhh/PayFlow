const crypto = require('crypto');

const { TamaraSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('TamaraSeamlessClient', () => {
	let client;
	const reqId = 'REQ-TM-SL';
	const credential = {
		API_TOKEN: 'tamara_api_token_123',
		NOTIFICATION_TOKEN: 'notif_secret',
		BASE_URL: 'https://api-sandbox.tamara.co',
		COUNTRY_CODE: 'SA',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'SAR',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John Doe', email: 'jd@example.com', phone: '966500000000', country: 'SA' },
		callbackdata: {},
	};
	const expectedAuth = 'Bearer tamara_api_token_123';

	beforeEach(() => {
		client = new TamaraSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the checkout session and returns checkout_url via the seamless envelope', async () => {
			axios.post.mockResolvedValueOnce({
				data: { order_id: 'to-1', checkout_id: 'co-1', checkout_url: 'https://checkout-sandbox.tamara.co/abc' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe('https://checkout-sandbox.tamara.co/abc');
			expect(res.method).toBe('get');
			expect(res.form).toBe('');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'to-1' });

			const [checkoutUrl, payload, config] = axios.post.mock.calls[0];
			expect(checkoutUrl).toBe('https://api-sandbox.tamara.co/checkout');
			// MONEY: decimal-string amount, never minor units.
			expect(payload.total_amount.amount).toBe('499.00');
			expect(payload.total_amount.currency).toBe('SAR');
			expect(payload.items[0].total_amount.amount).toBe('499.00');
			expect(payload.payment_type).toBe('PAY_BY_INSTALMENTS');
			expect(payload.order_reference_id).toBe('TXN-1');
			expect(payload.merchant_url.success).toBe(
				'https://merchant.example.com/core/payment/response/OID-1?paymentStatus=approved'
			);
			expect(payload.merchant_url.cancel).toBe(
				'https://merchant.example.com/core/payment/response/OID-1?paymentStatus=canceled'
			);
			expect(config.headers.Authorization).toBe(expectedAuth);
			expect(config.metadata.type).toBe('SL');
		});

		it('fails with OUR_END failure_reason and error render when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { API_TOKEN: '' });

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

		it('classifies a Tamara server error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 502');
			err.response = { status: 502, data: { errors: [{ error_code: 'gateway_error', detail: 'Gateway error' }] } };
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
						message: 'Gateway error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('authorises then reads the order and succeeds for an approved order, persisting the id', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'authorised' } });
			axios.get.mockResolvedValueOnce({
				data: { order_id: 'to-1', status: 'approved', order_reference_id: 'TXN-1' },
			});
			const ord = { ...order, callbackdata: { paymentStatus: 'approved', orderId: 'to-1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('approved');
			expect(res.data.payment_id).toBe('to-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.post).toHaveBeenCalledWith(
				'https://api-sandbox.tamara.co/orders/to-1/authorise',
				{},
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: expectedAuth }) })
			);
			expect(axios.get).toHaveBeenCalledWith(
				'https://api-sandbox.tamara.co/orders/to-1',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: expectedAuth }) })
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'to-1' });
		});

		it('classifies a declined order as ACQUIRER with failure fields', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'declined' } });
			axios.get.mockResolvedValueOnce({ data: { order_id: 'to-2', status: 'declined' } });
			const ord = { ...order, callbackdata: { paymentStatus: 'approved', orderId: 'to-2' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('declined');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Order declined by Tamara');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('maps a customer cancel return to USER without calling Tamara', async () => {
			const ord = { ...order, callbackdata: { paymentStatus: 'canceled', orderId: 'to-3' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELED');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns OUR_END failure when no Tamara order reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds via simplified-refund with the converted decimal-string amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { refund_id: 'rf-1' } });
			const ord = { ...order, acquirer_transaction_id: 'to-1' };

			const res = await client.refund(reqId, ord, credential, 49.9);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('to-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(49.9, 'TAMARA', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api-sandbox.tamara.co/payments/simplified-refund/to-1',
				expect.objectContaining({ total_amount: { amount: '49.9', currency: 'SAR' } }),
				expect.any(Object)
			);
		});

		it('fails when no Tamara order id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 49.9);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Tamara order id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		const sign = (body) =>
			crypto.createHmac('sha256', credential.NOTIFICATION_TOKEN).update(JSON.stringify(body)).digest('base64');

		it('accepts a signed order_approved notification', async () => {
			const body = { event_type: 'order_approved', order_id: 'to-1', order_reference_id: 'TXN-1' };
			const res = await client.webhook(
				reqId,
				{ body, rawBody: JSON.stringify(body), headers: { 'tamara-hmac-sha256': sign(body) }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('to-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a signed order_declined notification as ACQUIRER with WEBHOOK step', async () => {
			const body = { event_type: 'order_declined', order_id: 'to-2', order_status: 'declined' };
			const res = await client.webhook(
				reqId,
				{ body, rawBody: JSON.stringify(body), headers: { 'tamara-hmac-sha256': sign(body) }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects a notification with an invalid signature as OUR_END', async () => {
			const body = { event_type: 'order_approved', order_id: 'to-3' };
			const res = await client.webhook(
				reqId,
				{ body, rawBody: JSON.stringify(body), headers: { 'tamara-hmac-sha256': 'bad-signature' }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('INVALID_SIGNATURE');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
