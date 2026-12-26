const { InstamojoNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('InstamojoNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-IM-NSL';
	const credential = {
		API_KEY: 'key_abc',
		AUTH_TOKEN: 'token_xyz',
		SALT: 'salt_123',
		BASE_URL: 'https://test.instamojo.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'INR',
		amount: 499.0,
		merchant_order_token: 'MORD-1',
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com', phone: '9999999999' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new InstamojoNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to longurl when the payment request is created', async () => {
			axios.post.mockResolvedValueOnce({
				data: { success: true, payment_request: { id: 'PR-1', longurl: 'https://test.instamojo.com/@pr/1' } },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://test.instamojo.com/@pr/1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PR-1' });
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { API_KEY: '', AUTH_TOKEN: '' });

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

		it('classifies an acquirer rejection as ACQUIRER on a non-success response', async () => {
			axios.post.mockResolvedValueOnce({ data: { success: false, message: { amount: ['Must be greater than 9'] } } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', step: 'CREATE_ORDER' }) }
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a Credit payment and records the payment id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { success: true, payment_request: { id: 'PR-1', payment: { status: 'Credit', payment_id: 'MOJO-1' } } },
			});
			const ord = { ...order, callbackdata: { payment_request_id: 'PR-1', payment_id: 'MOJO-1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Credit');
			expect(res.data.payment_id).toBe('MOJO-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'MOJO-1' });
		});

		it('classifies a Failed payment as ACQUIRER with the failure reason', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					success: true,
					payment_request: {
						id: 'PR-1',
						payment: {
							status: 'Failed',
							payment_id: 'MOJO-2',
							failure: { reason: 'PaymentDeclined', message: 'Card declined by bank' },
						},
					},
				},
			});
			const ord = { ...order, callbackdata: { payment_request_id: 'PR-1', payment_id: 'MOJO-2' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('PaymentDeclined');
			expect(res.data.failure_message).toBe('Card declined by bank');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure when no payment reference is present', async () => {
			const ord = { ...order, callbackdata: {} };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('verifies a valid mac', async () => {
			const crypto = require('crypto');
			const data = { payment_id: 'MOJO-1', payment_request_id: 'PR-1', status: 'Credit' };
			const values = Object.keys(data)
				.sort()
				.map((k) => data[k]);
			data.mac = crypto.createHmac('sha1', credential.SALT).update(values.join('|')).digest('hex');

			const res = await client.webhook(reqId, data, credential);
			expect(res.verified).toBe(true);
			expect(res.data.payment_id).toBe('MOJO-1');
		});

		it('rejects a tampered mac', async () => {
			const res = await client.webhook(reqId, { payment_id: 'MOJO-1', status: 'Credit', mac: 'deadbeef' }, credential);
			expect(res.verified).toBe(false);
		});
	});
});
