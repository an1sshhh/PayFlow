const { NeopayNonSeamlessClient } = require('./index.js');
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

describe('NeopayNonSeamlessClient', () => {
	let client;

	const credential = {
		API_KEY: 'neo_test_key',
		MERCHANT_ID: 'VERNOST_UAE',
		ORDER_URL: 'https://api-uat.neopay.ae/v1/sessions',
		REFUND_URL: 'https://api-uat.neopay.ae/v1/refunds',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 200,
		curr_code: 'aed',
		customer_email: 'a@example.com',
		desc: 'Test Pay',
		payment_method_details: { type: 'CARD' },
	};

	beforeEach(() => {
		client = new NeopayNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a hosted session and redirects to its url', async () => {
			jest
				.spyOn(client, 'createSession')
				.mockResolvedValueOnce({ sessionId: 'SESS_1', paymentUrl: 'https://pay.neopay.ae/SESS_1', status: 'CREATED' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'SESS_1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://pay.neopay.ae/SESS_1',
			});
		});

		it('builds a minor-unit amount and upper-cased currency', async () => {
			const sp = jest
				.spyOn(client, 'createSession')
				.mockResolvedValueOnce({ sessionId: 'SESS_2', paymentUrl: 'https://go', status: 'CREATED' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const req = sp.mock.calls[0][0];
			expect(req.amount).toBe(20000);
			expect(req.currency).toBe('AED');
			expect(req.reference).toBe('TXN_001');
		});

		it('persists OUR_END failure_reason when the session has no url', async () => {
			jest.spyOn(client, 'createSession').mockResolvedValueOnce({ sessionId: 'SESS_3', status: 'CREATED' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_FAILED',
						message: 'NEOPAY payment session creation failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on a NEOPAY error body', async () => {
			const err = new Error('Bad request');
			err.response = {
				status: 422,
				data: { code: 'NP130', message: 'Reference Missing' },
			};
			jest.spyOn(client, 'createSession').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'NP130',
						message: 'Reference Missing',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('createSession', () => {
		it('posts JSON body with Bearer auth', async () => {
			axios.post.mockResolvedValueOnce({ data: { sessionId: 'SESS_x', paymentUrl: 'https://u' } });

			const res = await client.createSession({ reference: 'TXN_001' }, credential, 'idem_1');

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.ORDER_URL);
			expect(body).toEqual({ reference: 'TXN_001' });
			expect(cfg.headers).toEqual(
				expect.objectContaining({ Authorization: 'Bearer neo_test_key', 'Idempotency-Key': 'idem_1' })
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ sessionId: 'SESS_x', paymentUrl: 'https://u' });
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload from a session status', async () => {
			const order = { ...baseOrder, temp_order_id: 'SESS_100' };
			axios.get.mockResolvedValueOnce({
				data: { sessionId: 'SESS_100', status: 'CAPTURED', reference: 'TXN_001', transactionId: 'TID_100' },
			});

			const res = await client.statusCheck('REQ5', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.ORDER_URL}/SESS_100`,
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_id).toBe('TID_100');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns USER failure_* fields on an expired session', async () => {
			const order = { ...baseOrder, temp_order_id: 'SESS_101' };
			axios.get.mockResolvedValueOnce({ data: { sessionId: 'SESS_101', status: 'EXPIRED' } });

			const res = await client.statusCheck('REQ6', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_code: 'EXPIRED',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields on a pending session', async () => {
			const order = { ...baseOrder, temp_order_id: 'SESS_102' };
			axios.get.mockResolvedValueOnce({ data: { sessionId: 'SESS_102', status: 'PENDING' } });

			const res = await client.statusCheck('REQ7', order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});
	});

	describe('refund', () => {
		it('posts a refund against the webhook transactionId', async () => {
			const order = { ...baseOrder, temp_order_id: 'SESS_200', acquirer_transaction_id: 'TID_200' };
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { refundId: 'RF_1', status: 'PENDING' } });

			const res = await client.refund('REQ8', order, credential, 200);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe(credential.REFUND_URL);
			expect(body.amount).toBe(20000);
			expect(body.transactionId).toBe('TID_200');
			expect(res).toEqual({
				success: true,
				status_code: 'PENDING',
				refundid: 'RF_1',
				raw_response: { refundId: 'RF_1', status: 'PENDING' },
			});
		});

		it('returns error when the transactionId has not been received yet', async () => {
			const order = { ...baseOrder, temp_order_id: 'SESS_300' };
			const res = await client.refund('REQ9', order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/transactionId/);
		});
	});

	describe('webhook', () => {
		it('normalizes a successful notification', async () => {
			const body = { reference: 'TXN_001', status: 'CAPTURED', transactionId: 'TID_300' };
			const res = await client.webhook({ body });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_id).toBe('TID_300');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on an unsuccessful notification', async () => {
			const body = { reference: 'TXN_001', status: 'DECLINED', transactionId: 'TID_301', responseMessage: 'Refused' };
			const res = await client.webhook({ body });
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data).toEqual(expect.objectContaining({ failure_source: 'ACQUIRER', failure_step: 'WEBHOOK' }));
		});
	});
});
