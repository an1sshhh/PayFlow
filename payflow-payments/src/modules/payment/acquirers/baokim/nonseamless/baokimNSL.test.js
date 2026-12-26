const jwt = require('jsonwebtoken');

const { BaokimNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('BaokimNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-BK-NSL';
	const credential = {
		API_KEY: 'bk_api_key',
		SECRET_KEY: 'bk_secret_key',
		MERCHANT_ID: 'MER-1',
		BASE_URL: 'https://sandbox.baokim.vn',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'VND',
		amount: 250000,
		merchant_order_token: 'MORD-1',
		ord_title: 'Order title',
		desc: 'desc',
		temp_order_id: '',
	};

	beforeEach(() => {
		client = new BaokimNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the payment url and saves temp_order_id when code is 0', async () => {
			axios.post.mockResolvedValueOnce({
				data: { code: 0, data: { payment_url: 'https://sandbox.baokim.vn/payment/init?id=BK-1', order_id: 'BK-1' } },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://sandbox.baokim.vn/payment/init?id=BK-1');
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('BAOKIM_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'BK-1' });

			// The request must be signed with a valid HS256 JWT carrying the form.
			const [url, body] = axios.post.mock.calls[0];
			const token = new URL(url).searchParams.get('jwt');
			const claims = jwt.verify(token, credential.SECRET_KEY, { algorithms: ['HS256'] });
			expect(claims.api_key).toBe(credential.API_KEY);
			expect(claims.iss).toBe(credential.API_KEY);
			expect(claims.mrc_order_id).toBe(order.trans_id);
			expect(claims.total_amount).toBe(250000);
			expect(body.total_amount).toBe(250000);
			expect(body.merchant_id).toBe('MER-1');
			expect(body.webhooks).toBe('https://merchant.example.com/core/acquirer_webhook/baokim');
			expect(body.url_success).toBe('https://merchant.example.com/core/payment/response/OID-1');
		});

		it('fails with OUR_END failure_reason when credentials are missing without calling the acquirer', async () => {
			const res = await client.createOrder(reqId, order, null, { API_KEY: '', SECRET_KEY: '', MERCHANT_ID: '' });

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

		it('classifies a non-zero code response as an ACQUIRER create-order failure', async () => {
			axios.post.mockResolvedValueOnce({ data: { code: 113, message: 'Invalid merchant' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('113');
			expect(res.failure_message).toBe('Invalid merchant');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', step: 'CREATE_ORDER' }) }
			);
		});

		it('classifies a network exception without an acquirer body as OUR_END', async () => {
			axios.post.mockRejectedValueOnce(new Error('socket hang up'));

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'OUR_END', step: 'CREATE_ORDER' }) }
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a completed order with no failure fields', async () => {
			axios.get.mockResolvedValueOnce({
				data: { code: 0, data: { stat: 'c', order_id: 'BK-1', mrc_order_id: 'TXN-1' } },
			});
			const ord = { ...order, temp_order_id: 'BK-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('c');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('BK-1');
			expect(res.data.failure_source).toBeUndefined();

			// Signed order-detail request.
			const [url] = axios.get.mock.calls[0];
			const token = new URL(url).searchParams.get('jwt');
			const claims = jwt.verify(token, credential.SECRET_KEY, { algorithms: ['HS256'] });
			expect(claims.mrc_order_id).toBe('TXN-1');
		});

		it('classifies a failed order state as ACQUIRER', async () => {
			axios.get.mockResolvedValueOnce({
				data: { code: 0, message: 'Payment declined by bank', data: { stat: 'f', order_id: 'BK-2' } },
			});
			const ord = { ...order, temp_order_id: 'BK-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('f');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('f');
			expect(res.data.failure_message).toBe('Payment declined by bank');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a cancelled order state as USER', async () => {
			axios.get.mockResolvedValueOnce({ data: { code: 0, data: { stat: 'd', order_id: 'BK-3' } } });
			const ord = { ...order, temp_order_id: 'BK-3' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Payment cancelled by customer on BaoKim page');
		});

		it('returns OUR_END failure when no order reference exists without calling the acquirer', async () => {
			const ord = { ...order, trans_id: '', temp_order_id: '' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});

		it('classifies a status-check exception without a response as OUR_END', async () => {
			axios.get.mockRejectedValueOnce(new Error('timeout'));

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
		});
	});

	describe('webhook', () => {
		it('verifies a JWT-signed webhook and maps a completed order', async () => {
			const token = jwt.sign({ api_key: credential.API_KEY }, credential.SECRET_KEY, { algorithm: 'HS256' });
			const data = { jwt: token, order: { stat: 'c', mrc_order_id: 'TXN-1', order_id: 'BK-1' } };

			const res = await client.webhook(reqId, data, credential);

			expect(res.verified).toBe(true);
			expect(res.data.status_code).toBe('c');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('BK-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('rejects a webhook signed with the wrong key', async () => {
			const token = jwt.sign({ api_key: credential.API_KEY }, 'wrong_secret', { algorithm: 'HS256' });
			const res = await client.webhook(reqId, { jwt: token, order: { stat: 'c' } }, credential);

			expect(res.verified).toBe(false);
		});

		it('classifies a verified failed webhook as ACQUIRER', async () => {
			const token = jwt.sign({ api_key: credential.API_KEY }, credential.SECRET_KEY, { algorithm: 'HS256' });
			const data = { jwt: token, message: 'Card declined', order: { stat: 'f', mrc_order_id: 'TXN-1' } };

			const res = await client.webhook(reqId, data, credential);

			expect(res.verified).toBe(true);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Card declined');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('fails when SECRET_KEY is missing', async () => {
			const res = await client.webhook(reqId, { order: { stat: 'c' } }, {});
			expect(res.success).toBe(false);
		});
	});

	describe('refund', () => {
		it('initiates a refund when the acquirer returns code 0', async () => {
			axios.post.mockResolvedValueOnce({ data: { code: 0, message: 'ok' } });
			const ord = { ...order, temp_order_id: 'BK-1' };

			const res = await client.refund(reqId, ord, credential, 250000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_INITIATED');
		});

		it('returns REFUND_NOT_SUPPORTED when refund credentials are missing', async () => {
			const res = await client.refund(reqId, order, {}, 250000);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NOT_SUPPORTED');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
