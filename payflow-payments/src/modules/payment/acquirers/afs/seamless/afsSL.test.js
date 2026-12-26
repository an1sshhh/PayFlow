const { AfsSeamlessClient } = require('./index.js');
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

describe('AfsSeamlessClient', () => {
	let client;

	const credential = {
		API_KEY: 'afs_test_key',
		MERCHANT_ID: 'AFSM_001',
		TERMINAL_ID: 'TERM_01',
		ORDER_URL: 'https://gateway.afs.com.bh/v1/orders',
		STATUS_URL: 'https://gateway.afs.com.bh/v1/orders',
		REFUND_URL: 'https://gateway.afs.com.bh/v1/refunds',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 200,
		curr_code: 'BHD',
		customer_email: 'a@example.com',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		desc: 'Test Pay',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				exp_date: '03/30',
				card_cvv: '737',
				card_holder_name: 'John Doe',
			},
		},
	};

	beforeEach(() => {
		client = new AfsSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment methods', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
			const res = await client.createOrder('REQ0', order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
		});

		it('redirects the shopper on a 3DS redirectUrl', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				transactionId: 'AFS_1',
				redirectUrl: 'https://acs.afs.test/3ds/AFS_1',
				redirectMethod: 'POST',
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'AFS_1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'post',
				action_url: 'https://acs.afs.test/3ds/AFS_1',
			});
		});

		it('sends a minor-unit amount and card payload', async () => {
			const sp = jest
				.spyOn(client, 'createPayment')
				.mockResolvedValueOnce({ transactionId: 'AFS_2', responseCode: '00' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const req = sp.mock.calls[0][0];
			expect(req.amount).toBe(20000);
			expect(req.currency).toBe('BHD');
			expect(req.card.number).toBe('4111111111111111');
			expect(req.card.expiryMonth).toBe('03');
			expect(req.card.expiryYear).toBe('2030');
			expect(req.orderId).toBe('TXN_001');
		});

		it('routes an approved (00) result to the response handler', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({ transactionId: 'AFS_3', responseCode: '00' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(true);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
		});

		it('persists ACQUIRER failure_reason with an ISO 8583 auto-filled message on a decline (51)', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				transactionId: 'AFS_4',
				responseCode: '51',
				status: 'DECLINED',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenLastCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '51',
						message: expect.stringContaining('Insufficient funds'),
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a 3DS response code (T0) with step 3DS', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				transactionId: 'AFS_5',
				responseCode: 'T0',
				status: 'DECLINED',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenLastCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'T0',
						message: expect.stringContaining('3DS authentication failed'),
						step: '3DS',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on an AFS error body (exception)', async () => {
			const err = new Error('Bad request');
			err.response = {
				status: 400,
				data: { errorCode: 'INVALID_TERMINAL', message: 'Terminal not configured' },
			};
			jest.spyOn(client, 'createPayment').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ6', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'INVALID_TERMINAL',
						message: 'Terminal not configured',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('createPayment', () => {
		it('posts JSON body with Bearer auth', async () => {
			axios.post.mockResolvedValueOnce({ data: { transactionId: 'AFS_x', responseCode: '00' } });

			const res = await client.createPayment({ orderId: 'TXN_001' }, credential);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.ORDER_URL);
			expect(body).toEqual({ orderId: 'TXN_001' });
			expect(cfg.headers).toEqual(
				expect.objectContaining({ Authorization: 'Bearer afs_test_key', 'Content-Type': 'application/json' })
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ transactionId: 'AFS_x', responseCode: '00' });
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload without failure_* on an approved (00) status', async () => {
			const order = { ...baseOrder, temp_order_id: 'AFS_100' };
			axios.get.mockResolvedValueOnce({
				data: { transactionId: 'AFS_100', responseCode: '00', orderId: 'TXN_001', status: 'CAPTURED' },
			});

			const res = await client.statusCheck('REQ7', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.STATUS_URL}/AFS_100`,
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('00');
			expect(res.data.payment_id).toBe('AFS_100');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns ACQUIRER failure_* fields with an ISO 8583 message on a terminal decline (54)', async () => {
			const order = { ...baseOrder, temp_order_id: 'AFS_101' };
			axios.get.mockResolvedValueOnce({
				data: { transactionId: 'AFS_101', responseCode: '54', orderId: 'TXN_001', status: 'DECLINED' },
			});

			const res = await client.statusCheck('REQ8', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '54',
					failure_message: expect.stringContaining('Expired card'),
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('returns a STATUS_CHECK_ERROR envelope when temp_order_id is missing', async () => {
			const res = await client.statusCheck('REQ9', { ...baseOrder }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
		});
	});

	describe('refund', () => {
		it('posts a refund against the transaction reference', async () => {
			const order = { ...baseOrder, acquirer_transaction_id: 'AFS_200' };
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { refundId: 'RF_1', responseCode: '00' } });

			const res = await client.refund('REQ10', order, credential, 200);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe(credential.REFUND_URL);
			expect(body.amount).toBe(20000);
			expect(body.currency).toBe('BHD');
			expect(res).toEqual({
				success: true,
				status_code: '00',
				refundid: 'RF_1',
				raw_response: { refundId: 'RF_1', responseCode: '00' },
			});
		});

		it('returns error when the transaction reference cannot be resolved', async () => {
			const res = await client.refund('REQ11', { ...baseOrder }, credential, 50);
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
			expect(res.data.payment_ref).toBe('TXN_001');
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
