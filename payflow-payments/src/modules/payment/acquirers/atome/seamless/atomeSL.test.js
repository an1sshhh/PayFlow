const { AtomeSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('AtomeSeamlessClient', () => {
	let client;
	const reqId = 'REQ-ATOME-SL';
	const credential = {
		API_KEY: 'atome_pk_123',
		SECRET_KEY: 'atome_secret_456',
		BASE_URL: 'https://api.sandbox.apps.atome.sg',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'SGD',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com', country: 'SG' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new AtomeSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the payment S2S and returns the redirectUrl via the seamless envelope with minor-unit amount', async () => {
			axios.post.mockResolvedValueOnce({
				data: { paymentId: 'pay-1', redirectUrl: 'https://checkout.sandbox.apps.atome.sg/pay/pay-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe('https://checkout.sandbox.apps.atome.sg/pay/pay-1');
			expect(res.method).toBe('get');
			expect(res.form).toBe('');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'pay-1' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.sandbox.apps.atome.sg/v1/payments');
			expect(payload.orderReferenceId).toBe('TXN-1');
			expect(payload.totalAmount).toEqual({ amount: 49900, currency: 'SGD' });
			expect(payload.items).toHaveLength(1);
			expect(payload.items[0].price).toEqual({ amount: 49900, currency: 'SGD' });
			expect(payload.redirectUrl).toContain('https://merchant.example.com/core/payment/response/OID-1');
			expect(payload.cancelUrl).toContain('atome_status=cancel');
			// Auth headers: bearer API key + HMAC signature (SECRET_KEY never sent raw).
			expect(config.headers.Authorization).toBe('Bearer atome_pk_123');
			expect(config.headers['X-Timestamp']).toEqual(expect.any(String));
			expect(config.headers['X-Signature']).toMatch(/^[a-f0-9]{64}$/);
			expect(config.headers['X-Signature']).not.toContain('atome_secret_456');
		});

		it('fails with OUR_END failure_reason and a RENDER envelope when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { API_KEY: '', SECRET_KEY: '' });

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

		it('classifies an Atome 5xx error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 502');
			err.response = { status: 502, data: { errorCode: 'GATEWAY_ERROR', message: 'Upstream failed' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'GATEWAY_ERROR',
						message: 'Upstream failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a SUCCEEDED payment and persists the payment id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { paymentId: 'pay-1', status: 'SUCCEEDED', orderReferenceId: 'TXN-1' },
			});
			const ord = { ...order, acquirer_transaction_id: 'pay-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCEEDED');
			expect(res.data.payment_id).toBe('pay-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'pay-1' });
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.sandbox.apps.atome.sg/v1/payments/pay-1',
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer atome_pk_123' }),
				})
			);
		});

		it('classifies a FAILED payment as ACQUIRER with failure fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { paymentId: 'pay-2', status: 'FAILED' } });
			const ord = { ...order, acquirer_transaction_id: 'pay-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('FAILED');
			expect(res.data.failure_message).toBe('Atome payment failed (FAILED)');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling Atome', async () => {
			const ord = { ...order, callbackdata: { atome_status: 'cancel' } };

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
		it('refunds via the payment refunds endpoint with the converted raw-cents amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { refundId: 'rf-1', status: 'REFUNDED' } });
			const ord = { ...order, acquirer_transaction_id: 'pay-1' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('pay-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'ATOME', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.sandbox.apps.atome.sg/v1/payments/pay-1/refunds',
				expect.objectContaining({ amount: { amount: 5000, currency: 'SGD' } }),
				expect.any(Object)
			);
		});

		it('fails when no Atome payment id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Atome payment id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts a PAID payment notification', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { eventType: 'payment.updated', payment: { paymentId: 'pay-1', status: 'PAID' } }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pay-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a CANCELLED payment notification as USER with WEBHOOK step', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { payment: { paymentId: 'pay-2', status: 'CANCELLED' } }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
