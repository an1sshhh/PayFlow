const { PaceSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('PaceSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PACE-SL';
	const credential = {
		API_KEY: 'pace_test_key',
		CLIENT_ID: 'pace_client_1',
		BASE_URL: 'https://api-playground.pacenow.co',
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
		client = new PaceSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the checkout and returns the checkoutUrl via the seamless envelope', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'pace-1',
					checkoutUrl: 'https://pay-playground.pacenow.co/checkout/abc',
					status: 'PENDING_CONFIRMATION',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			// Seamless (S2S) envelope: hand the checkout URL back to the merchant.
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://pay-playground.pacenow.co/checkout/abc',
			});
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'pace-1' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api-playground.pacenow.co/v1/checkouts');
			// Money is DECIMAL major units — no *100.
			expect(payload.amount.actualAmount).toBe('499.00');
			expect(payload.amount.currency).toBe('SGD');
			expect(payload.referenceId).toBe('TXN-1');
			expect(payload.items).toHaveLength(1);
			expect(payload.items[0].price.actualAmount).toBe('499.00');
			expect(payload.redirectUrls.success).toContain('https://merchant.example.com/core/payment/response/OID-1');
			expect(config.headers.Authorization).toBe('Bearer pace_test_key');
			expect(config.headers['X-Client-Id']).toBe('pace_client_1');
			expect(config.metadata.type).toBe('SL');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { API_KEY: '', CLIENT_ID: '' });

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

		it('classifies a Pace error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 502');
			err.response = { status: 502, data: { errorCode: 'GATEWAY_ERROR', message: 'Upstream unavailable' } };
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
						message: 'Upstream unavailable',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for an APPROVED checkout and persists the id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'pace-1', status: 'APPROVED', referenceId: 'TXN-1' },
			});
			const ord = { ...order, acquirer_transaction_id: 'pace-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('APPROVED');
			expect(res.data.payment_id).toBe('pace-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'pace-1' });
			expect(axios.get).toHaveBeenCalledWith(
				'https://api-playground.pacenow.co/v1/checkouts/pace-1',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer pace_test_key' }) })
			);
		});

		it('classifies a DECLINED checkout as ACQUIRER with failure fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'pace-2', status: 'DECLINED' } });
			const ord = { ...order, callbackdata: { id: 'pace-2', pace_status: 'success' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('DECLINED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('DECLINED');
			expect(res.data.failure_message).toBe('Pace payment failed (DECLINED)');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling Pace', async () => {
			const ord = { ...order, callbackdata: { pace_status: 'cancel' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns OUR_END failure when no checkout reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds with the converted decimal amount string', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'rf-1', status: 'REFUNDED' } });
			const ord = { ...order, acquirer_transaction_id: 'pace-1' };

			const res = await client.refund(reqId, ord, credential, 499);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('pace-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(499, 'PACE', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api-playground.pacenow.co/v1/payments/pace-1/refunds',
				expect.objectContaining({ amount: { actualAmount: '499', currency: 'SGD' } }),
				expect.any(Object)
			);
		});

		it('fails when no Pace payment id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 499);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Pace payment id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts a COMPLETED checkout event', async () => {
			const res = await client.webhook(reqId, { body: { status: 'COMPLETED', id: 'pace-1' }, query: {} }, credential);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pace-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a DECLINED checkout event as ACQUIRER with WEBHOOK step', async () => {
			const res = await client.webhook(reqId, { body: { status: 'DECLINED', id: 'pace-2' }, query: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
