const { TabbyNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('TabbyNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-TB-NSL';
	const credential = {
		SECRET_KEY: 'sk_test_abcdef',
		PUBLIC_KEY: 'pk_test_abcdef',
		MERCHANT_CODE: 'ae',
		BASE_URL: 'https://api.tabby.ai',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'AED',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com', phone: '+971500000000' },
		callbackdata: {},
	};
	const expectedAuth = 'Bearer sk_test_abcdef';

	beforeEach(() => {
		client = new TabbyNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the checkout session and redirects to the installments web_url', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: 'created',
					id: 'sess-1',
					payment: { id: 'pay-1' },
					configuration: {
						available_products: {
							installments: [{ web_url: 'https://checkout.tabby.ai/abc' }],
						},
					},
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://checkout.tabby.ai/abc');
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('TABBY_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'pay-1' });

			const [checkoutUrl, checkoutPayload, checkoutConfig] = axios.post.mock.calls[0];
			expect(checkoutUrl).toBe('https://api.tabby.ai/api/v2/checkout');
			// MONEY: decimal string, NOT minor units.
			expect(checkoutPayload.payment.amount).toBe('499.00');
			expect(checkoutPayload.payment.order.items[0].unit_price).toBe('499.00');
			expect(checkoutPayload.payment.currency).toBe('AED');
			expect(checkoutPayload.payment.order.reference_id).toBe('TXN-1');
			expect(checkoutPayload.merchant_code).toBe('ae');
			expect(checkoutPayload.merchant_urls.success).toBe(
				'https://merchant.example.com/core/payment/response/OID-1?tabby_status=success'
			);
			expect(checkoutConfig.headers.Authorization).toBe(expectedAuth);
		});

		it('classifies a rejected checkout session as ACQUIRER with failure fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'rejected', configuration: { rejection_reason: 'not_available' } },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'not_available',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { SECRET_KEY: '', MERCHANT_CODE: '' });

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

		it('classifies a Tabby validation error response as OUR_END on create failure', async () => {
			const err = new Error('Request failed with status code 400');
			err.response = { status: 400, data: { errorType: 'invalid_request', error: 'amount is invalid' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'invalid_request',
						message: 'amount is invalid',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for an AUTHORIZED payment and captures it', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'pay-1', status: 'AUTHORIZED', order: { reference_id: 'TXN-1' } },
			});
			axios.post.mockResolvedValueOnce({ data: { id: 'cap-1' } });
			const ord = { ...order, callbackdata: { payment_id: 'pay-1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('AUTHORIZED');
			expect(res.data.payment_id).toBe('pay-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.tabby.ai/api/v2/payments/pay-1',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: expectedAuth }) })
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'pay-1' });
			// Capture attempted on AUTHORIZED with a decimal-string amount.
			const [captureUrl, capturePayload] = axios.post.mock.calls[0];
			expect(captureUrl).toBe('https://api.tabby.ai/api/v2/payments/pay-1/captures');
			expect(capturePayload.amount).toBe('499.00');
		});

		it('classifies a REJECTED payment as ACQUIRER with failure fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'pay-2', status: 'REJECTED' } });
			const ord = { ...order, acquirer_transaction_id: 'pay-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('REJECTED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('REJECTED');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling Tabby', async () => {
			const ord = { ...order, callbackdata: { tabby_status: 'cancel' } };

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
		it('refunds the payment with the converted decimal-string amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'rf-1' } });
			const ord = { ...order, acquirer_transaction_id: 'pay-1' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('pay-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'TABBY', 'NSL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.tabby.ai/api/v2/payments/pay-1/refunds',
				expect.objectContaining({ amount: '5000' }),
				expect.any(Object)
			);
		});

		it('fails when no Tabby payment id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Tabby payment id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts an AUTHORIZED payment push', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { id: 'pay-1', status: 'AUTHORIZED', order: { reference_id: 'TXN-1' } }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pay-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a REJECTED payment push as ACQUIRER with step WEBHOOK', async () => {
			const res = await client.webhook(reqId, { body: { id: 'pay-2', status: 'REJECTED' }, query: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
