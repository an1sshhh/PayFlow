const { MagnatiSeamlessClient } = require('./index.js');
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

describe('MagnatiSeamlessClient', () => {
	let client;

	const credential = {
		API_KEY: 'mag_test_key',
		MERCHANT_ID: 'MERCH_001',
		ORDER_URL: 'https://api.magnati.com/ecommerce/payments',
		STATUS_URL: 'https://api.magnati.com/ecommerce/payments',
		REFUND_URL: 'https://api.magnati.com/ecommerce/refunds',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 200,
		curr_code: 'AED',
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
		client = new MagnatiSeamlessClient();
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
				orderId: 'ORD_1',
				state: 'AWAITING_3DS',
				redirectUrl: 'https://magnati.test/3ds/ORD_1',
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'ORD_1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://magnati.test/3ds/ORD_1',
			});
		});

		it('sends a minor-unit amount and card block', async () => {
			const sp = jest.spyOn(client, 'createPayment').mockResolvedValueOnce({ orderId: 'ORD_2', state: 'PURCHASED' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const req = sp.mock.calls[0][0];
			expect(req.amount).toEqual({ value: 20000, currency: 'AED' });
			expect(req.card.number).toBe('4111111111111111');
			expect(req.card.expiryMonth).toBe('03');
			expect(req.card.expiryYear).toBe('2030');
			expect(req.orderReference).toBe('TXN_001');
		});

		it('routes a terminal PURCHASED state to the response handler', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({ orderId: 'ORD_3', state: 'PURCHASED' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(true);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
		});

		it('persists ACQUIRER failure_reason on a DECLINED state', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				orderId: 'ORD_4',
				state: 'DECLINED',
				responseCode: '51',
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
						code: '51',
						message: 'Insufficient funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a 3DS failure with step 3DS', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				orderId: 'ORD_5',
				state: 'FAILED',
				responseCode: 'T0',
				responseMessage: '3D Secure authentication failed',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenLastCalledWith(
				{ _id: baseOrder._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: 'T0', step: '3DS' }) }
			);
		});

		it('persists OUR_END failure_reason on a Magnati error body', async () => {
			const err = new Error('Bad request');
			err.response = {
				status: 422,
				data: { code: 'INVALID_REQUEST', message: 'orderReference missing' },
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
						code: 'INVALID_REQUEST',
						message: 'orderReference missing',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('createPayment', () => {
		it('posts JSON body with Bearer auth', async () => {
			axios.post.mockResolvedValueOnce({ data: { orderId: 'ORD_x', state: 'PURCHASED' } });

			const res = await client.createPayment({ orderReference: 'TXN_001' }, credential, 'REQ_x');

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.ORDER_URL);
			expect(body).toEqual({ orderReference: 'TXN_001' });
			expect(cfg.headers).toEqual(expect.objectContaining({ Authorization: 'Bearer mag_test_key' }));
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ orderId: 'ORD_x', state: 'PURCHASED' });
		});
	});

	describe('statusCheck', () => {
		it('returns a normalized success payload with no failure_* fields', async () => {
			const order = { ...baseOrder, temp_order_id: 'ORD_101' };
			axios.get.mockResolvedValueOnce({
				data: { orderId: 'ORD_101', state: 'PURCHASED', orderReference: 'TXN_001', transactionId: 'TR_101' },
			});

			const res = await client.statusCheck('REQ8', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.STATUS_URL}/ORD_101`,
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PURCHASED');
			expect(res.data.payment_id).toBe('TR_101');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns ACQUIRER failure_* fields on a DECLINED status', async () => {
			const order = { ...baseOrder, temp_order_id: 'ORD_102' };
			axios.get.mockResolvedValueOnce({
				data: {
					orderId: 'ORD_102',
					state: 'DECLINED',
					responseCode: '05',
					responseMessage: 'Do Not Honor',
				},
			});

			const res = await client.statusCheck('REQ9', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '05',
					failure_message: 'Do Not Honor',
					failure_step: 'AUTHORIZATION',
				})
			);
		});
	});

	describe('refund', () => {
		it('posts a refund against the transaction reference', async () => {
			const order = { ...baseOrder, acquirer_transaction_id: 'TR_200' };
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { refundId: 'RF_1', status: 'REFUNDED' } });

			const res = await client.refund('REQ10', order, credential, 200);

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
			const res = await client.refund('REQ11', { ...baseOrder }, credential, 50);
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
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on an unsuccessful notification', async () => {
			const body = {
				state: 'DECLINED',
				orderReference: 'TXN_001',
				transactionId: 'TR_301',
				responseMessage: '05 : Do not honor',
			};
			const res = await client.webhook({ body });
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_message: '05 : Do not honor',
					failure_step: 'WEBHOOK',
				})
			);
		});
	});
});
