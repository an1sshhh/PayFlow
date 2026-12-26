const { TumaNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOneAndUpdate: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount),
}));

describe('TumaNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-TUMA-NSL';
	const credential = {
		API_KEY: 'sk_test_key',
		BASE_URL: 'https://sandbox.tuma.example',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'KES',
		amount: 150,
		desc: 'Test order',
		customer_mobile: '254712345678',
		temp_order_id: '',
	};

	beforeEach(() => {
		client = new TumaNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the hosted page when Tuma returns a redirect_url', async () => {
			axios.post.mockResolvedValueOnce({
				data: { reference: 'TUMA-REF-1', status: 'PENDING', redirect_url: 'https://pay.tuma.example/p/abc' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.view_name).toBe('redirect');
			expect(res.render_data.action_url).toBe('https://pay.tuma.example/p/abc');
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('TUMA_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'TUMA-REF-1' });

			// Collection payload: integer KES amount, reference = trans_id, static Bearer API key.
			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.tuma.example/api/v1/payments');
			expect(payload.reference).toBe('TXN-1');
			expect(payload.amount).toBe(150);
			expect(payload.currency).toBe('KES');
			expect(payload.phone_number).toBe('254712345678');
			expect(payload.callback_url).toBe('https://merchant.example.com/core/acquirer_webhook/tuma');
			expect(payload.redirect_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(config.headers.Authorization).toBe('Bearer sk_test_key');
		});

		it('renders the mpesa_stk waiting view when Tuma fires an STK push (no redirect_url)', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transaction_id: 'TUMA-TID-1', status: 'PENDING' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('mpesa_stk');
			expect(res.render_data.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(res.render_data.form_fields.reference).toBe('TUMA-TID-1');
			expect(res.acquirer_type).toBe('TUMA_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'TUMA-TID-1' });
		});

		it('fails with OUR_END failure_reason when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, { BASE_URL: 'https://sandbox.tuma.example' });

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
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('requires CLIENT_ID + CLIENT_SECRET when AUTH_SCHEME is OAUTH (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, { AUTH_SCHEME: 'OAUTH', API_KEY: 'sk_test_key' });

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'OUR_END', code: 'MISSING_CREDENTIALS' }) }
			);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies an immediate Tuma decline as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'FAILED', failure_code: 'INVALID_PHONE', failure_reason: 'Invalid phone number' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INVALID_PHONE',
						message: 'Invalid phone number',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a network exception (no acquirer response) as OUR_END', async () => {
			axios.post.mockRejectedValueOnce(new Error('socket hang up'));

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'socket hang up',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success and records the transaction id on SUCCESS', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'SUCCESS', reference: 'TUMA-REF-1', transaction_id: 'TID-1', mpesa_receipt: 'NLJ7RT61SV' },
			});
			const ord = { ...order, temp_order_id: 'TUMA-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_ref).toBe('TUMA-REF-1');
			expect(res.data.payment_id).toBe('TID-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'TID-1' });

			const [url, config] = axios.get.mock.calls[0];
			expect(url).toBe('https://sandbox.tuma.example/api/v1/payments/TUMA-REF-1');
			expect(config.headers.Authorization).toBe('Bearer sk_test_key');
		});

		it('classifies a FAILED payment as ACQUIRER with Tuma failure text', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'FAILED', failure_code: 'INSUFFICIENT_FUNDS', failure_reason: 'Insufficient funds' },
			});
			const ord = { ...order, temp_order_id: 'TUMA-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('INSUFFICIENT_FUNDS');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('classifies CANCELLED as USER cancellation', async () => {
			axios.get.mockResolvedValueOnce({ data: { status: 'CANCELLED' } });
			const ord = { ...order, temp_order_id: 'TUMA-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('CANCELLED');
			expect(res.data.failure_message).toBe('Payment cancelled by customer');
		});

		it('leaves PENDING unclassified so the generic layer keeps polling', async () => {
			axios.get.mockResolvedValueOnce({ data: { status: 'PENDING', reference: 'TUMA-REF-1' } });
			const ord = { ...order, temp_order_id: 'TUMA-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('returns OUR_END failure when no payment reference is on the order (no acquirer call)', async () => {
			const res = await client.statusCheck(reqId, { ...order, temp_order_id: '' }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});

		it('classifies an acquirer HTTP error as ACQUIRER', async () => {
			const err = new Error('Request failed with status code 500');
			err.response = { data: { error_code: 'SERVER_ERROR', error_message: 'Internal error' } };
			axios.get.mockRejectedValueOnce(err);
			const ord = { ...order, temp_order_id: 'TUMA-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('SERVER_ERROR');
			expect(res.data.failure_message).toBe('Internal error');
		});
	});

	describe('webhook', () => {
		it('captures the order and stores the transaction id on SUCCESS', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });
			const webhookData = { reference: 'TUMA-REF-1', transaction_id: 'TID-1', status: 'SUCCESS' };

			const res = await client.webhook(webhookData);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN-1');
			expect(res.pay_id).toBe('TID-1');
			expect(res.acqName).toBe('TUMA_NSL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: { $in: ['TUMA-REF-1', 'TUMA-REF-1', 'TID-1'] } },
				expect.objectContaining({ status: 'CAPTURED', acquirer_transaction_id: 'TID-1' }),
				{ new: true }
			);
		});

		it('fails the order with a USER failure_reason on CANCELLED', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });
			const webhookData = { reference: 'TUMA-REF-1', status: 'CANCELLED' };

			const res = await client.webhook(webhookData);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: { $in: ['TUMA-REF-1', 'TUMA-REF-1'] } },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'USER',
						code: 'CANCELLED',
						step: 'WEBHOOK',
					}),
				}),
				{ new: true }
			);
		});

		it('rejects a callback with no payment reference', async () => {
			const res = await client.webhook({ status: 'SUCCESS' });

			expect(res.status).toBe(false);
			expect(res.message).toContain('Missing payment reference');
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('reports refund as not supported (no acquirer call)', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: 'TID-1' }, credential, 150);

			expect(res.success).toBe(false);
			expect(res.message).toContain('REFUND_NOT_SUPPORTED');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
