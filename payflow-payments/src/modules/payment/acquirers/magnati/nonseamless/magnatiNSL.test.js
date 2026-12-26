const { MagnatiNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => Math.round(amt * 100)),
}));

describe('MagnatiNonSeamlessClient', () => {
	let client;

	const credential = {
		API_KEY: 'mag_test_key',
		MERCHANT_ID: 'MERCH_001',
		ORDER_URL: 'https://api.magnati.com/ecommerce/sessions',
		REFUND_URL: 'https://api.magnati.com/ecommerce/refunds',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 200,
		curr_code: 'AED',
		customer_email: 'a@example.com',
		desc: 'Test Pay',
		payment_method_details: { type: 'CARD' },
	};

	beforeEach(() => {
		client = new MagnatiNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a hosted session and redirects to its url', async () => {
			jest
				.spyOn(client, 'createSession')
				.mockResolvedValueOnce({ orderId: 'SES_1', paymentUrl: 'https://pay.magnati.test/SES_1', state: 'CREATED' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'SES_1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://pay.magnati.test/SES_1',
			});
		});

		it('builds a minor-unit amount', async () => {
			const sp = jest
				.spyOn(client, 'createSession')
				.mockResolvedValueOnce({ orderId: 'SES_2', paymentUrl: 'https://go', state: 'CREATED' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const req = sp.mock.calls[0][0];
			expect(req.amount).toEqual({ value: 20000, currency: 'AED' });
			expect(req.orderReference).toBe('TXN_001');
		});

		it('persists OUR_END failure_reason when the session has no url', async () => {
			jest.spyOn(client, 'createSession').mockResolvedValueOnce({ orderId: 'SES_3', state: 'CREATED' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_FAILED',
						message: 'Magnati hosted session creation failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on a Magnati error body', async () => {
			const err = new Error('Bad request');
			err.response = {
				status: 422,
				data: { code: 'INVALID_REQUEST', message: 'orderReference missing' },
			};
			jest.spyOn(client, 'createSession').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'INVALID_REQUEST',
						message: 'orderReference missing',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('createSession', () => {
		it('posts JSON body with Bearer auth', async () => {
			axios.post.mockResolvedValueOnce({ data: { orderId: 'SES_x', paymentUrl: 'https://u' } });

			const res = await client.createSession({ orderReference: 'TXN_001' }, credential, 'REQ_x');

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.ORDER_URL);
			expect(body).toEqual({ orderReference: 'TXN_001' });
			expect(cfg.headers).toEqual(expect.objectContaining({ Authorization: 'Bearer mag_test_key' }));
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ orderId: 'SES_x', paymentUrl: 'https://u' });
		});
	});

	describe('statusCheck', () => {
		it('returns a normalized success payload from a session', async () => {
			const order = { ...baseOrder, temp_order_id: 'SES_100' };
			axios.get.mockResolvedValueOnce({
				data: { orderId: 'SES_100', state: 'PURCHASED', orderReference: 'TXN_001', transactionId: 'TR_100' },
			});

			const res = await client.statusCheck('REQ5', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.ORDER_URL}/SES_100`,
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PURCHASED');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns USER failure_* fields on a CANCELLED session', async () => {
			const order = { ...baseOrder, temp_order_id: 'SES_101' };
			axios.get.mockResolvedValueOnce({
				data: { orderId: 'SES_101', state: 'CANCELLED', responseMessage: 'Customer cancelled' },
			});

			const res = await client.statusCheck('REQ6', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_message: 'Customer cancelled',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields on an active session', async () => {
			const order = { ...baseOrder, temp_order_id: 'SES_102' };
			axios.get.mockResolvedValueOnce({ data: { orderId: 'SES_102', state: 'CREATED' } });

			const res = await client.statusCheck('REQ7', order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});
	});

	describe('refund', () => {
		it('posts a refund against the transaction reference', async () => {
			const order = { ...baseOrder, temp_order_id: 'SES_200', acquirer_transaction_id: 'TR_200' };
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { refundId: 'RF_1', status: 'REFUNDED' } });

			const res = await client.refund('REQ8', order, credential, 200);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe(credential.REFUND_URL);
			expect(body.amount).toEqual({ value: 20000, currency: 'AED' });
			expect(res).toEqual({
				success: true,
				status_code: 'REFUNDED',
				refundid: 'RF_1',
				raw_response: { refundId: 'RF_1', status: 'REFUNDED' },
			});
		});

		it('returns error when the transaction reference cannot be resolved', async () => {
			const order = { ...baseOrder };
			const res = await client.refund('REQ9', order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/transaction reference/);
		});
	});

	describe('webhook', () => {
		it('normalizes a successful notification', async () => {
			const body = {
				state: 'PURCHASED',
				orderReference: 'TXN_001',
				transactionId: 'TR_300',
				eventType: 'PAYMENT',
			};
			const res = await client.webhook({ body });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PURCHASED');
			expect(res.data.payment_id).toBe('TR_300');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on an unsuccessful notification', async () => {
			const body = {
				state: 'DECLINED',
				orderReference: 'TXN_001',
				transactionId: 'TR_301',
				responseMessage: 'Refused',
			};
			const res = await client.webhook({ body });
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data).toEqual(expect.objectContaining({ failure_source: 'ACQUIRER', failure_step: 'WEBHOOK' }));
		});
	});
});
