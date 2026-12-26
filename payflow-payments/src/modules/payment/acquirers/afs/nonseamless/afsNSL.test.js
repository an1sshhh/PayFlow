const { AfsNonSeamlessClient } = require('./index.js');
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

describe('AfsNonSeamlessClient', () => {
	let client;

	const credential = {
		API_KEY: 'afs_test_key',
		MERCHANT_ID: 'AFSM_001',
		TERMINAL_ID: 'TERM_01',
		ORDER_URL: 'https://gateway.afs.com.bh/v1/sessions',
		STATUS_URL: 'https://gateway.afs.com.bh/v1/orders',
		REFUND_URL: 'https://gateway.afs.com.bh/v1/refunds',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 200,
		curr_code: 'BHD',
		customer_email: 'a@example.com',
		desc: 'Test Pay',
		payment_method_details: { type: 'CARD' },
	};

	beforeEach(() => {
		client = new AfsNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a hosted session and redirects to its url', async () => {
			jest.spyOn(client, 'createSession').mockResolvedValueOnce({
				transactionId: 'AFS_1',
				paymentUrl: 'https://hosted.afs.test/pay/AFS_1',
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'AFS_1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://hosted.afs.test/pay/AFS_1',
			});
		});

		it('builds a minor-unit amount', async () => {
			const sp = jest
				.spyOn(client, 'createSession')
				.mockResolvedValueOnce({ transactionId: 'AFS_2', paymentUrl: 'https://go' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const req = sp.mock.calls[0][0];
			expect(req.amount).toBe(20000);
			expect(req.currency).toBe('BHD');
			expect(req.orderId).toBe('TXN_001');
		});

		it('persists OUR_END failure_reason when the session has no url', async () => {
			jest.spyOn(client, 'createSession').mockResolvedValueOnce({ sessionId: 'AFS_3', responseCode: '96' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_FAILED',
						message: 'AFS hosted session creation failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on an AFS error body', async () => {
			const err = new Error('Bad request');
			err.response = {
				status: 400,
				data: { errorCode: 'INVALID_MERCHANT', message: 'Merchant not configured' },
			};
			jest.spyOn(client, 'createSession').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'INVALID_MERCHANT',
						message: 'Merchant not configured',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('createSession', () => {
		it('posts JSON body with Bearer auth', async () => {
			axios.post.mockResolvedValueOnce({ data: { transactionId: 'AFS_x', paymentUrl: 'https://u' } });

			const res = await client.createSession({ orderId: 'TXN_001' }, credential);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.ORDER_URL);
			expect(body).toEqual({ orderId: 'TXN_001' });
			expect(cfg.headers).toEqual(
				expect.objectContaining({ Authorization: 'Bearer afs_test_key', 'Content-Type': 'application/json' })
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ transactionId: 'AFS_x', paymentUrl: 'https://u' });
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload without failure_* on an approved (00) status', async () => {
			const order = { ...baseOrder, temp_order_id: 'AFS_100' };
			axios.get.mockResolvedValueOnce({
				data: { transactionId: 'AFS_100', responseCode: '00', orderId: 'TXN_001', status: 'CAPTURED' },
			});

			const res = await client.statusCheck('REQ5', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.STATUS_URL}/AFS_100`,
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('00');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns ACQUIRER failure_* fields with an ISO 8583 message on a terminal decline (51)', async () => {
			const order = { ...baseOrder, temp_order_id: 'AFS_101' };
			axios.get.mockResolvedValueOnce({
				data: { transactionId: 'AFS_101', responseCode: '51', orderId: 'TXN_001', status: 'DECLINED' },
			});

			const res = await client.statusCheck('REQ6', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '51',
					failure_message: expect.stringContaining('Insufficient funds'),
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('classifies a cancelled/timed-out session as USER', async () => {
			const order = { ...baseOrder, temp_order_id: 'AFS_102' };
			axios.get.mockResolvedValueOnce({
				data: { transactionId: 'AFS_102', responseCode: '17', orderId: 'TXN_001', status: 'CANCELLED' },
			});

			const res = await client.statusCheck('REQ7', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({ failure_source: 'USER', failure_code: '17', failure_step: 'AUTHORIZATION' })
			);
		});
	});

	describe('refund', () => {
		it('posts a refund against the transaction reference', async () => {
			const order = { ...baseOrder, temp_order_id: 'AFS_200', acquirer_transaction_id: 'AFS_TXN_200' };
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { refundId: 'RF_1', responseCode: '00' } });

			const res = await client.refund('REQ8', order, credential, 200);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe(credential.REFUND_URL);
			expect(body.amount).toBe(20000);
			expect(res).toEqual({
				success: true,
				status_code: '00',
				refundid: 'RF_1',
				raw_response: { refundId: 'RF_1', responseCode: '00' },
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
		it('normalizes a successful (00) notification', async () => {
			const body = { data: { responseCode: '00', transactionId: 'AFS_300', orderId: 'TXN_001', status: 'CAPTURED' } };
			const res = await client.webhook({ body });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_id).toBe('AFS_300');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields with an ISO 8583 message on a decline (05)', async () => {
			const body = { data: { responseCode: '05', transactionId: 'AFS_301', orderId: 'TXN_001', status: 'DECLINED' } };
			const res = await client.webhook({ body });
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '05',
					failure_message: expect.stringContaining('Do not honour'),
					failure_step: 'WEBHOOK',
				})
			);
		});
	});
});
