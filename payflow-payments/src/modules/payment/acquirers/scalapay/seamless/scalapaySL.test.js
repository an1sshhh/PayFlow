const { ScalapaySeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('ScalapaySeamlessClient', () => {
	let client;
	const reqId = 'REQ-SP-SL';
	const credential = {
		API_KEY: 'qhVAsuffwQdChTQGZGuxTd91z7Uk6Ukgu3nfy9uw1D',
		BASE_URL: 'https://staging.api.scalapay.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'EUR',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', surname: 'Doe', email: 'jd@example.com', country: 'IT' },
		callbackdata: {},
	};
	const expectedAuth = 'Bearer qhVAsuffwQdChTQGZGuxTd91z7Uk6Ukgu3nfy9uw1D';

	beforeEach(() => {
		client = new ScalapaySeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the order and returns the checkoutUrl via the seamless envelope', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					token: 'sp-tok-1',
					checkoutUrl: 'https://portal.staging.scalapay.com/checkout/sp-tok-1',
					expires: '2026-07-11T12:00:00Z',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			// Seamless (S2S) envelope — mirrors the shipped PayPal seamless client.
			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toBe('');
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://portal.staging.scalapay.com/checkout/sp-tok-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'sp-tok-1' });

			const [ordersUrl, orderPayload, orderConfig] = axios.post.mock.calls[0];
			expect(ordersUrl).toBe('https://staging.api.scalapay.com/v2/orders');
			// MONEY: Scalapay amount is a DECIMAL STRING (major units), not minor units.
			expect(orderPayload.totalAmount).toEqual({ amount: '499.00', currency: 'EUR' });
			expect(orderPayload.totalAmount.amount).not.toBe(49900);
			expect(orderPayload.items).toHaveLength(1);
			expect(orderPayload.items[0].price).toEqual({ amount: '499.00', currency: 'EUR' });
			expect(orderPayload.merchantReference).toBe('TXN-1');
			expect(orderPayload.consumer.email).toBe('jd@example.com');
			expect(orderPayload.redirectConfirmUrl).toBe(
				'https://merchant.example.com/core/payment/response/OID-1?status=SUCCESS'
			);
			expect(orderPayload.redirectCancelUrl).toBe(
				'https://merchant.example.com/core/payment/response/OID-1?status=CANCELLED'
			);
			expect(orderConfig.headers.Authorization).toBe(expectedAuth);
			expect(orderConfig.metadata.type).toBe('SL');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { API_KEY: '' });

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

		it('classifies a Scalapay error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 422');
			err.response = { status: 422, data: { errorCode: 'merchant_account_error', message: 'Not allowed' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'merchant_account_error',
						message: 'Not allowed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('captures the orderToken and persists the payment token', async () => {
			axios.post.mockResolvedValueOnce({
				data: { token: 'pay-tok-1', status: 'APPROVED', merchantReference: 'TXN-1' },
			});
			const ord = { ...order, callbackdata: { status: 'SUCCESS', orderToken: 'ot-1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pay-tok-1');
			expect(res.data.status_code).toBe('APPROVED');
			expect(axios.post).toHaveBeenCalledWith(
				'https://staging.api.scalapay.com/v2/payments/capture',
				expect.objectContaining({ token: 'ot-1', merchantReference: 'TXN-1' }),
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: expectedAuth }) })
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'pay-tok-1' });
		});

		it('reads a captured payment back via the payments resource', async () => {
			axios.get.mockResolvedValueOnce({
				data: { token: 'pay-tok-2', status: 'CAPTURED', merchantReference: 'TXN-1' },
			});
			const ord = { ...order, acquirer_transaction_id: 'pay-tok-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_id).toBe('pay-tok-2');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://staging.api.scalapay.com/v2/payments/pay-tok-2',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: expectedAuth }) })
			);
		});

		it('classifies a DECLINED capture as ACQUIRER with failure fields', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'pay-tok-3', status: 'DECLINED' } });
			const ord = { ...order, callbackdata: { status: 'SUCCESS', orderToken: 'ot-3' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('DECLINED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('DECLINED');
			expect(res.data.failure_message).toBe('Scalapay payment failed (DECLINED)');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('maps a customer cancel return to USER without calling Scalapay', async () => {
			const ord = { ...order, callbackdata: { status: 'CANCELLED' } };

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
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds with a decimal-string refundAmount object', async () => {
			axios.post.mockResolvedValueOnce({ data: { refundId: 'rf-1' } });
			const ord = { ...order, acquirer_transaction_id: 'pay-tok-1' };

			const res = await client.refund(reqId, ord, credential, 499.0);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('pay-tok-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(499.0, 'SCALAPAY', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://staging.api.scalapay.com/v2/payments/pay-tok-1/refund',
				expect.objectContaining({ refundAmount: { amount: '499', currency: 'EUR' }, merchantReference: 'TXN-1' }),
				expect.any(Object)
			);
		});

		it('fails when no Scalapay payment token is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 499.0);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Scalapay payment token for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts an APPROVED push', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { token: 'pay-tok-1', status: 'APPROVED', merchantReference: 'TXN-1' }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pay-tok-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a DECLINED push as ACQUIRER with WEBHOOK step', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { token: 'pay-tok-2', status: 'DECLINED' }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
