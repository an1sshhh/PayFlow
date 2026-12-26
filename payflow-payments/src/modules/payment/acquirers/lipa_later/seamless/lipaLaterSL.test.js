const { LipaLaterSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('LipaLaterSeamlessClient', () => {
	let client;
	const reqId = 'REQ-LL-SL';
	const credential = {
		API_KEY: 'll_test_api_key',
		CLIENT_ID: 'client-123',
		BASE_URL: 'https://api.sandbox.lipalater.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'KES',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { email: 'jd@example.com', phone: '254700000000', first_name: 'John', last_name: 'D' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new LipaLaterSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the order and returns the checkout_url via the seamless envelope with decimal KES amount', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'll-order-1', checkout_url: 'https://checkout.sandbox.lipalater.com/pay/abc', status: 'PENDING' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			// Seamless envelope (mirrors the shipped PayPal seamless client).
			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toBe('');
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://checkout.sandbox.lipalater.com/pay/abc');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'll-order-1' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.sandbox.lipalater.com/api/v2/orders');
			// DECIMAL KES amount — no *100.
			expect(payload.amount).toBe('499.00');
			expect(payload.currency).toBe('KES');
			expect(payload.external_reference).toBe('TXN-1');
			expect(payload.items[0].total_amount).toBe('499.00');
			expect(payload.customer.email).toBe('jd@example.com');
			expect(payload.redirect_url).toContain('https://merchant.example.com/core/payment/response/OID-1');
			expect(config.headers.Authorization).toBe('Bearer ll_test_api_key');
			expect(config.headers['X-Client-Id']).toBe('client-123');
			expect(config.metadata.type).toBe('SL');
		});

		it('returns the seamless error envelope with OUR_END failure_reason when credentials are missing', async () => {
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

		it('classifies a Lipa Later 5xx error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 502');
			err.response = { status: 502, data: { error_code: 'GATEWAY_ERROR', message: 'Upstream error' } };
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
						message: 'Upstream error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for an APPROVED order and persists the acquirer_transaction_id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'll-order-1', status: 'APPROVED', external_reference: 'TXN-1' },
			});
			const ord = { ...order, acquirer_transaction_id: 'll-order-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('APPROVED');
			expect(res.data.payment_id).toBe('ll-order-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'll-order-1' });
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.sandbox.lipalater.com/api/v2/orders/ll-order-1',
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer ll_test_api_key', 'X-Client-Id': 'client-123' }),
				})
			);
		});

		it('classifies a DECLINED order as ACQUIRER with failure fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'll-order-2', status: 'DECLINED' } });
			const ord = { ...order, callbackdata: { order_id: 'll-order-2' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('DECLINED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('DECLINED');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling Lipa Later', async () => {
			const ord = { ...order, callbackdata: { lipa_status: 'cancel' } };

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
		});
	});

	describe('refund', () => {
		it('refunds via the order refund endpoint with the converted decimal amount as a string', async () => {
			axios.post.mockResolvedValueOnce({ data: { refund_id: 'rf-1' } });
			const ord = { ...order, acquirer_transaction_id: 'll-order-1' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('ll-order-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'LIPALATER', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.sandbox.lipalater.com/api/v2/orders/ll-order-1/refund',
				expect.objectContaining({ amount: '5000', currency: 'KES' }),
				expect.any(Object)
			);
		});

		it('fails when no Lipa Later order id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Lipa Later order id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts an APPROVED status push', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { status: 'APPROVED', id: 'll-order-1', external_reference: 'TXN-1' }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('ll-order-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a DECLINED status push as ACQUIRER at the WEBHOOK step', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { status: 'DECLINED', id: 'll-order-2' }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
