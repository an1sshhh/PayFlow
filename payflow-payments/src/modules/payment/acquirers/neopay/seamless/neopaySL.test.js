const { NeopaySeamlessClient } = require('./index.js');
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

describe('NeopaySeamlessClient', () => {
	let client;

	const credential = {
		API_KEY: 'neo_test_key',
		MERCHANT_ID: 'VERNOST_UAE',
		ORDER_URL: 'https://api-uat.neopay.ae/v1/payments',
		STATUS_URL: 'https://api-uat.neopay.ae/v1/payments',
		REFUND_URL: 'https://api-uat.neopay.ae/v1/refunds',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 200,
		curr_code: 'aed',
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
		client = new NeopaySeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment methods', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
			const res = await client.createOrder('REQ0', order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
		});

		it('redirects the shopper on a 3DS redirect url', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				transactionId: 'TID_1',
				status: 'PENDING',
				redirectUrl: 'https://neopay.test/3ds/TID_1',
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'TID_1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://neopay.test/3ds/TID_1',
			});
		});

		it('sends a minor-unit amount and upper-cased currency', async () => {
			const sp = jest
				.spyOn(client, 'createPayment')
				.mockResolvedValueOnce({ transactionId: 'TID_2', status: 'CAPTURED' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const req = sp.mock.calls[0][0];
			expect(req.amount).toBe(20000);
			expect(req.currency).toBe('AED');
			expect(req.card.expiryMonth).toBe('03');
			expect(req.card.expiryYear).toBe('2030');
			expect(req.reference).toBe('TXN_001');
		});

		it('routes a CAPTURED result to the response handler', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({ transactionId: 'TID_3', status: 'CAPTURED' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(true);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
		});

		it('persists ACQUIRER failure_reason on a DECLINED result', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				transactionId: 'TID_4',
				status: 'DECLINED',
				responseCode: 'NP51',
				responseMessage: 'Insufficient funds',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenLastCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'NP51',
						message: 'Insufficient funds',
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
			jest.spyOn(client, 'createPayment').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(res.status).toBe(false);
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

	describe('createPayment', () => {
		it('posts JSON body with Bearer auth', async () => {
			axios.post.mockResolvedValueOnce({ data: { transactionId: 'TID_x', status: 'CAPTURED' } });

			const res = await client.createPayment({ reference: 'TXN_001' }, credential, 'idem_1');

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.ORDER_URL);
			expect(body).toEqual({ reference: 'TXN_001' });
			expect(cfg.headers).toEqual(
				expect.objectContaining({ Authorization: 'Bearer neo_test_key', 'Idempotency-Key': 'idem_1' })
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ transactionId: 'TID_x', status: 'CAPTURED' });
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload from a configured STATUS_URL', async () => {
			const order = { ...baseOrder, temp_order_id: 'TID_101' };
			axios.get.mockResolvedValueOnce({
				data: { transactionId: 'TID_101', status: 'CAPTURED', reference: 'TXN_001' },
			});

			const res = await client.statusCheck('REQ8', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.STATUS_URL}/TID_101`,
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_id).toBe('TID_101');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns ACQUIRER failure_* fields on a DECLINED status', async () => {
			const order = { ...baseOrder, temp_order_id: 'TID_102' };
			axios.get.mockResolvedValueOnce({
				data: {
					transactionId: 'TID_102',
					status: 'DECLINED',
					responseCode: 'NP05',
					responseMessage: 'Do Not Honor',
				},
			});

			const res = await client.statusCheck('REQ9', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'NP05',
					failure_message: 'Do Not Honor',
					failure_step: 'AUTHORIZATION',
				})
			);
		});
	});

	describe('refund', () => {
		it('posts a refund against the transactionId', async () => {
			const order = { ...baseOrder, acquirer_transaction_id: 'TID_200' };
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { refundId: 'RF_1', status: 'PENDING' } });

			const res = await client.refund('REQ10', order, credential, 200);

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

		it('returns error when transactionId cannot be resolved', async () => {
			const res = await client.refund('REQ11', { ...baseOrder }, credential, 50);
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
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on an unsuccessful notification', async () => {
			const body = {
				reference: 'TXN_001',
				status: 'DECLINED',
				transactionId: 'TID_301',
				responseMessage: 'Do not honor',
			};
			const res = await client.webhook({ body });
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_message: 'Do not honor',
					failure_step: 'WEBHOOK',
				})
			);
		});
	});
});
