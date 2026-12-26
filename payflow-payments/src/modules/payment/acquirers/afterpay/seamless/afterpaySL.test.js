const { AfterpaySeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('AfterpaySeamlessClient', () => {
	let client;
	const reqId = 'REQ-AP-SL';
	const credential = {
		MERCHANT_ID: '32000000001',
		SECRET_KEY: 'shared_secret',
		BASE_URL: 'https://global-api-sandbox.afterpay.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'USD',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com', country: 'US' },
		callbackdata: {},
	};
	const expectedAuth = 'Basic ' + Buffer.from('32000000001:shared_secret').toString('base64');

	beforeEach(() => {
		client = new AfterpaySeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the checkout and returns the redirectCheckoutUrl via the seamless envelope', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					token: 'ck-tok-1',
					redirectCheckoutUrl: 'https://portal.sandbox.afterpay.com/checkout?token=ck-tok-1',
					expires: '2026-07-11T12:00:00Z',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.method).toBe('get');
			expect(res.form).toBe('');
			expect(res.action_url).toBe('https://portal.sandbox.afterpay.com/checkout?token=ck-tok-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'ck-tok-1' });

			const [checkoutUrl, checkoutPayload, checkoutConfig] = axios.post.mock.calls[0];
			expect(checkoutUrl).toBe('https://global-api-sandbox.afterpay.com/v2/checkouts');
			// MONEY: Afterpay amount is a DECIMAL STRING (major units), not minor units.
			expect(checkoutPayload.amount).toEqual({ amount: '499.00', currency: 'USD' });
			expect(checkoutPayload.amount.amount).not.toBe(49900);
			expect(checkoutPayload.merchantReference).toBe('TXN-1');
			expect(checkoutPayload.consumer.email).toBe('jd@example.com');
			expect(checkoutPayload.merchant.redirectConfirmUrl).toBe(
				'https://merchant.example.com/core/payment/response/OID-1?status=SUCCESS'
			);
			expect(checkoutPayload.merchant.redirectCancelUrl).toBe(
				'https://merchant.example.com/core/payment/response/OID-1?status=CANCELLED'
			);
			expect(checkoutConfig.headers.Authorization).toBe(expectedAuth);
			expect(checkoutConfig.metadata.type).toBe('SL');
		});

		it('returns an error render with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { MERCHANT_ID: '', SECRET_KEY: '' });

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

		it('classifies an Afterpay error response as ACQUIRER on create failure', async () => {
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
		it('captures the orderToken immediately and persists the payment id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'pay-1', status: 'APPROVED', paymentState: 'CAPTURED', merchantReference: 'TXN-1' },
			});
			const ord = { ...order, callbackdata: { status: 'SUCCESS', orderToken: 'ot-1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pay-1');
			expect(res.data.status_code).toBe('APPROVED');
			expect(axios.post).toHaveBeenCalledWith(
				'https://global-api-sandbox.afterpay.com/v2/payments/capture',
				expect.objectContaining({ token: 'ot-1', merchantReference: 'TXN-1' }),
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: expectedAuth }) })
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'pay-1' });
		});

		it('reads a captured payment back via the payments resource', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'pay-2', status: 'CAPTURED', merchantReference: 'TXN-1' },
			});
			const ord = { ...order, acquirer_transaction_id: 'pay-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_id).toBe('pay-2');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://global-api-sandbox.afterpay.com/v2/payments/pay-2',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: expectedAuth }) })
			);
		});

		it('classifies a DECLINED capture as ACQUIRER with failure fields', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'pay-3', status: 'DECLINED' } });
			const ord = { ...order, callbackdata: { status: 'SUCCESS', orderToken: 'ot-3' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('DECLINED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('DECLINED');
			expect(res.data.failure_message).toBe('Afterpay payment failed (DECLINED)');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('maps a customer cancel return to USER without calling Afterpay', async () => {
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
		it('refunds with a decimal-string amount object', async () => {
			axios.post.mockResolvedValueOnce({ data: { refundId: 'rf-1' } });
			const ord = { ...order, acquirer_transaction_id: 'pay-1' };

			const res = await client.refund(reqId, ord, credential, 499.0);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('pay-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(499.0, 'AFTERPAY', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://global-api-sandbox.afterpay.com/v2/payments/pay-1/refund',
				expect.objectContaining({ amount: { amount: '499', currency: 'USD' }, merchantReference: 'TXN-1' }),
				expect.any(Object)
			);
		});

		it('fails when no Afterpay payment id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 499.0);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Afterpay payment id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts an APPROVED push', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { id: 'pay-1', status: 'APPROVED', merchantReference: 'TXN-1' }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pay-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a DECLINED push as ACQUIRER with WEBHOOK step', async () => {
			const res = await client.webhook(reqId, { body: { id: 'pay-2', status: 'DECLINED' }, query: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
