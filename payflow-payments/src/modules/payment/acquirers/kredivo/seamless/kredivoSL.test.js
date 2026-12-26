const { KredivoSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('KredivoSeamlessClient', () => {
	let client;
	const reqId = 'REQ-KR-SL';
	const credential = {
		SERVER_KEY: 'srv-key-abc',
		BASE_URL: 'https://sandbox.kredivo.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'IDR',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'Budi S', email: 'budi@example.com', phone: '0811111111' },
		callbackdata: {},
	};
	const expectedAuth = 'Bearer srv-key-abc';

	beforeEach(() => {
		client = new KredivoSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the checkout and returns redirect_url via the seamless envelope with an integer IDR amount', async () => {
			axios.post.mockResolvedValueOnce({
				data: { redirect_url: 'https://sandbox.kredivo.com/checkout/abc', order_id: 'TXN-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe('https://sandbox.kredivo.com/checkout/abc');
			expect(res.method).toBe('get');
			expect(res.form).toBe('');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'TXN-1' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.kredivo.com/v2/payment/checkout_url');
			expect(payload.payment_type).toBe('kredivo');
			// IDR has no minor unit — amount is the integer 499, NOT 49900.
			expect(payload.transaction_details.amount).toBe(499);
			expect(payload.transaction_details.order_id).toBe('TXN-1');
			expect(payload.item_details).toHaveLength(1);
			expect(payload.item_details[0].price).toBe(499);
			expect(payload.server_key).toBe('srv-key-abc');
			expect(payload.redirect_url).toContain('https://merchant.example.com/core/payment/response/OID-1');
			expect(payload.redirect_url).toContain('order_id=TXN-1');
			expect(config.headers.Authorization).toBe(expectedAuth);
			expect(config.metadata.type).toBe('SL');
		});

		it('fails with OUR_END failure_reason via the error render envelope when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { SERVER_KEY: '' });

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

		it('classifies a Kredivo error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 403');
			err.response = { status: 403, data: { status_code: '403', status_message: 'Not allowed' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '403',
						message: 'Not allowed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a settlement status and persists the transaction id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transaction_status: 'settlement', transaction_id: 'kr-1', order_id: 'TXN-1' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('settlement');
			expect(res.data.payment_id).toBe('kr-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'kr-1' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.kredivo.com/v2/payment/status');
			expect(payload.order_id).toBe('TXN-1');
			expect(typeof payload.signature_key).toBe('string');
			expect(payload.signature_key).toHaveLength(128); // sha512 hex
			expect(config.headers.Authorization).toBe(expectedAuth);
			expect(config.metadata.type).toBe('SL');
		});

		it('classifies a deny status as ACQUIRER with failure fields', async () => {
			axios.post.mockResolvedValueOnce({ data: { transaction_status: 'deny', order_id: 'TXN-1' } });

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('deny');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Payment denied by Kredivo');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling Kredivo', async () => {
			const ord = { ...order, callbackdata: { kredivo_status: 'cancel' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds via the refund endpoint with the converted amount', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transaction_status: 'refund', refund_id: 'rf-1', transaction_id: 'kr-1' },
			});
			const ord = { ...order, acquirer_transaction_id: 'kr-1' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('kr-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'KREDIVO', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://sandbox.kredivo.com/v2/payment/refund',
				expect.objectContaining({ order_id: 'TXN-1', amount: 5000 }),
				expect.any(Object)
			);
		});

		it('fails when no Kredivo order id is available', async () => {
			const res = await client.refund(reqId, { ...order, trans_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Kredivo order id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts a settlement push', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { transaction_status: 'settlement', order_id: 'TXN-1', transaction_id: 'kr-1' }, query: {} },
				{ SERVER_KEY: '' }
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('kr-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a deny push as ACQUIRER on the WEBHOOK step', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { transaction_status: 'deny', order_id: 'TXN-2' }, query: {} },
				{ SERVER_KEY: '' }
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
