const { PesakitNonSeamlessClient } = require('./index.js');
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

describe('PesakitNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PESAKIT-NSL';
	const credential = {
		CLIENT_ID: 'client_test',
		CLIENT_SECRET: 'secret_test',
		BASE_URL: 'https://sandbox.pesakit.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'KES',
		amount: 150,
		desc: 'Test order',
		customer_mobile: '254712345678',
		temp_order_id: '',
		callbackdata: {},
	};

	const mockToken = () => {
		axios.post.mockResolvedValueOnce({ data: { access_token: 'tok_abc' } });
	};

	beforeEach(() => {
		client = new PesakitNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('renders the mpesa_stk waiting view and saves the collection reference on success', async () => {
			mockToken();
			axios.post.mockResolvedValueOnce({
				data: { status: 'PENDING', reference: 'PSK-REF-1', transaction_id: 'PSK-TXN-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('mpesa_stk');
			expect(res.render_data.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(res.render_data.form_fields.reference).toBe('PSK-REF-1');
			expect(res.acquirer_type).toBe('PESAKIT_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PSK-REF-1' });

			// OAuth token call uses client_credentials against BASE_URL.
			const [tokenUrl, tokenPayload] = axios.post.mock.calls[0];
			expect(tokenUrl).toBe('https://sandbox.pesakit.com/oauth/token');
			expect(tokenPayload).toEqual({
				grant_type: 'client_credentials',
				client_id: 'client_test',
				client_secret: 'secret_test',
			});

			// Collection payload: bearer auth, integer KES amount, MPESA channel, our callback URL.
			const [url, payload, options] = axios.post.mock.calls[1];
			expect(url).toBe('https://sandbox.pesakit.com/api/v1/collections');
			expect(options.headers.Authorization).toBe('Bearer tok_abc');
			expect(payload.reference).toBe('TXN-1');
			expect(payload.amount).toBe(150);
			expect(payload.currency).toBe('KES');
			expect(payload.phone_number).toBe('254712345678');
			expect(payload.channel).toBe('MPESA');
			expect(payload.callback_url).toBe('https://merchant.example.com/core/acquirer_webhook/pesakit');
		});

		it('fails with OUR_END failure_reason when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, {});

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

		it('uses the x-api-key header fallback when only API_KEY is configured', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'PENDING', reference: 'PSK-REF-2' },
			});

			const res = await client.createOrder(reqId, order, null, { API_KEY: 'apikey_test' });

			expect(res.success).toBe(true);
			expect(res.render_data.view_name).toBe('mpesa_stk');
			// Only the collection call — no OAuth token round-trip.
			expect(axios.post).toHaveBeenCalledTimes(1);
			const [, , options] = axios.post.mock.calls[0];
			expect(options.headers['x-api-key']).toBe('apikey_test');
			expect(options.headers.Authorization).toBeUndefined();
		});

		it('classifies a FAILED collection response as ACQUIRER', async () => {
			mockToken();
			axios.post.mockResolvedValueOnce({
				data: { status: 'FAILED', reason: 'Insufficient funds', code: 'INSUFFICIENT_FUNDS' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INSUFFICIENT_FUNDS',
						message: 'Insufficient funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success and records the transaction id when the collection is SUCCESS', async () => {
			mockToken();
			axios.get.mockResolvedValueOnce({
				data: { status: 'SUCCESS', reference: 'PSK-REF-1', transaction_id: 'PSK-TXN-1' },
			});
			const ord = { ...order, temp_order_id: 'PSK-REF-1', callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_ref).toBe('PSK-REF-1');
			expect(res.data.payment_id).toBe('PSK-TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'PSK-TXN-1' });
			expect(axios.get).toHaveBeenCalledWith(
				'https://sandbox.pesakit.com/api/v1/collections/PSK-REF-1',
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer tok_abc' }),
				})
			);
		});

		it('classifies a FAILED collection as ACQUIRER with failure_* fields', async () => {
			mockToken();
			axios.get.mockResolvedValueOnce({
				data: { status: 'FAILED', reference: 'PSK-REF-1', reason: 'Transaction declined' },
			});
			const ord = { ...order, temp_order_id: 'PSK-REF-1', callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Transaction declined');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('treats PENDING as non-terminal: not success, no failure_* fields', async () => {
			mockToken();
			axios.get.mockResolvedValueOnce({
				data: { status: 'PENDING', reference: 'PSK-REF-1' },
			});
			const ord = { ...order, temp_order_id: 'PSK-REF-1', callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('returns OUR_END failure when no collection reference is present (no acquirer call)', async () => {
			const ord = { ...order, temp_order_id: '', callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('reports refund as not supported without calling the acquirer', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: 'PSK-TXN-1' }, credential, 150);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NOT_SUPPORTED');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
