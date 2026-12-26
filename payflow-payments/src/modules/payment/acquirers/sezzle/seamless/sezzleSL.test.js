const { SezzleSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('SezzleSeamlessClient', () => {
	let client;
	const reqId = 'REQ-SZ-SL';
	const credential = {
		PUBLIC_KEY: 'pk_test_abc',
		PRIVATE_KEY: 'sk_test_secret',
		BASE_URL: 'https://sandbox.gateway.sezzle.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'USD',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John Doe', email: 'jd@example.com', country: 'US' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new SezzleSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('authenticates then creates a session and returns the checkout_url via the seamless envelope', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'sezzle-tok-1' } }).mockResolvedValueOnce({
				data: { order: { uuid: 'so-uuid-1', checkout_url: 'https://checkout.sezzle.com/abc' }, token: 'sezzle-tok-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toBe('');
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://checkout.sezzle.com/abc');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'so-uuid-1' });

			// 1st call: authenticate with the key pair.
			const [authUrl, authBody] = axios.post.mock.calls[0];
			expect(authUrl).toBe('https://sandbox.gateway.sezzle.com/v2/authentication');
			expect(authBody).toEqual({ public_key: 'pk_test_abc', private_key: 'sk_test_secret' });

			// 2nd call: create session with minor-unit amount + Bearer token.
			const [sessionUrl, sessionPayload, sessionConfig] = axios.post.mock.calls[1];
			expect(sessionUrl).toBe('https://sandbox.gateway.sezzle.com/v2/session');
			expect(sessionPayload.order.order_amount).toEqual({ amount_in_cents: 49900, currency: 'USD' });
			expect(sessionPayload.order.items[0].price.amount_in_cents).toBe(49900);
			expect(sessionPayload.order.reference_id).toBe('TXN-1');
			expect(sessionPayload.customer.first_name).toBe('John');
			expect(sessionPayload.customer.last_name).toBe('Doe');
			expect(sessionPayload.complete_url.href).toContain('https://merchant.example.com/core/payment/response/OID-1');
			expect(sessionConfig.headers.Authorization).toBe('Bearer sezzle-tok-1');
			expect(sessionConfig.metadata.type).toBe('SL');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { PUBLIC_KEY: '', PRIVATE_KEY: '' });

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

		it('classifies a Sezzle decline error response as ACQUIRER on create failure', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'sezzle-tok-1' } });
			const err = new Error('Request failed with status code 402');
			err.response = { status: 402, data: { code: 'DECLINED', message: 'Order declined' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'DECLINED',
						message: 'Order declined',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a CAPTURED order and persists the uuid', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'sezzle-tok-1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					uuid: 'so-1',
					status: { name: 'CAPTURED' },
					reference_id: 'TXN-1',
					authorization: { approved: true },
					checkout: { completed_at: '2026-07-11T00:00:00Z' },
				},
			});
			const ord = { ...order, callbackdata: { order_uuid: 'so-1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_id).toBe('so-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'so-1' });
			expect(axios.get).toHaveBeenCalledWith(
				'https://sandbox.gateway.sezzle.com/v2/order/so-1',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer sezzle-tok-1' }) })
			);
		});

		it('classifies a declined order as ACQUIRER with failure fields', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'sezzle-tok-1' } });
			axios.get.mockResolvedValueOnce({
				data: { uuid: 'so-2', status: { name: 'DECLINED' }, authorization: { approved: false } },
			});
			const ord = { ...order, callbackdata: { order_uuid: 'so-2' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('DECLINED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('DECLINED');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling Sezzle', async () => {
			const ord = { ...order, callbackdata: { sezzle_status: 'cancel' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns OUR_END failure when no order reference is present', async () => {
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
		it('refunds via /refund with the converted minor-unit amount', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { token: 'sezzle-tok-1' } })
				.mockResolvedValueOnce({ data: { uuid: 'rf-1' } });
			const ord = { ...order, acquirer_transaction_id: 'so-1' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('so-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'SEZZLE', 'SL');
			expect(axios.post).toHaveBeenLastCalledWith(
				'https://sandbox.gateway.sezzle.com/v2/order/so-1/refund',
				{ amount_in_cents: 5000, currency: 'USD' },
				expect.any(Object)
			);
		});

		it('fails when no Sezzle order uuid is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Sezzle order uuid for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts an order.captured event', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { event: 'order.captured', order: { uuid: 'so-1', reference_id: 'TXN-1' } }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('so-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies an order.failed decline event as ACQUIRER on the WEBHOOK step', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { event: 'order.failed', order: { uuid: 'so-2', status: { name: 'DECLINED' } } }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
