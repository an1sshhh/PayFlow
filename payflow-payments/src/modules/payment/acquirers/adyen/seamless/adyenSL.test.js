const { AdyenSeamlessClient } = require('./index.js');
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

describe('AdyenSeamlessClient', () => {
	let client;

	const credential = {
		API_KEY: 'AQE_test_key',
		MERCHANT_ACCOUNT: 'VernostTestECOM',
		ORDER_URL: 'https://checkout-test.adyen.com/v71/payments',
		STATUS_URL: 'https://checkout-test.adyen.com/v71/payments/status',
		REFUND_BASE_URL: 'https://checkout-test.adyen.com/v71',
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
		client = new AdyenSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment methods', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
			const res = await client.createOrder('REQ0', order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
		});

		it('redirects the shopper on a 3DS RedirectShopper action', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				pspReference: 'PSP_1',
				resultCode: 'RedirectShopper',
				action: { type: 'redirect', method: 'GET', url: 'https://adyen.test/3ds/PSP_1' },
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'PSP_1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://adyen.test/3ds/PSP_1',
			});
		});

		it('sends a minor-unit amount and scheme paymentMethod', async () => {
			const sp = jest
				.spyOn(client, 'createPayment')
				.mockResolvedValueOnce({ pspReference: 'PSP_2', resultCode: 'Authorised' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const req = sp.mock.calls[0][0];
			expect(req.amount).toEqual({ currency: 'AED', value: 20000 });
			expect(req.paymentMethod.type).toBe('scheme');
			expect(req.paymentMethod.expiryMonth).toBe('03');
			expect(req.paymentMethod.expiryYear).toBe('2030');
			expect(req.reference).toBe('TXN_001');
		});

		it('routes an Authorised result to the response handler', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({ pspReference: 'PSP_3', resultCode: 'Authorised' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(true);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
		});

		it('persists ACQUIRER failure_reason on a Refused result', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				pspReference: 'PSP_4',
				resultCode: 'Refused',
				refusalReason: 'Insufficient funds',
				refusalReasonCode: '51',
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

		it('classifies a 3DS refusal (code 11) with step 3DS', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				pspReference: 'PSP_5',
				resultCode: 'Refused',
				refusalReason: '3D Not Authenticated',
				refusalReasonCode: '11',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenLastCalledWith(
				{ _id: baseOrder._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: '11', step: '3DS' }) }
			);
		});

		it('persists OUR_END failure_reason on an Adyen error body', async () => {
			const err = new Error('Bad request');
			err.response = {
				status: 422,
				data: { status: 422, errorCode: '130', message: 'Reference Missing', errorType: 'validation' },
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
						code: '130',
						message: 'Reference Missing',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('createPayment', () => {
		it('posts JSON body with X-API-Key auth', async () => {
			axios.post.mockResolvedValueOnce({ data: { pspReference: 'PSP_x', resultCode: 'Authorised' } });

			const res = await client.createPayment({ reference: 'TXN_001' }, credential, 'idem_1');

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.ORDER_URL);
			expect(body).toEqual({ reference: 'TXN_001' });
			expect(cfg.headers).toEqual(
				expect.objectContaining({ 'X-API-Key': 'AQE_test_key', 'Idempotency-Key': 'idem_1' })
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ pspReference: 'PSP_x', resultCode: 'Authorised' });
		});
	});

	describe('statusCheck', () => {
		it('reports PENDING when no STATUS_URL is configured (webhook-driven)', async () => {
			const order = { ...baseOrder, temp_order_id: 'PSP_100' };
			const res = await client.statusCheck('REQ7', order, { API_KEY: 'k', MERCHANT_ACCOUNT: 'm' });

			expect(axios.get).not.toHaveBeenCalled();
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.payment_id).toBe('PSP_100');
		});

		it('returns normalized success payload from a configured STATUS_URL', async () => {
			const order = { ...baseOrder, temp_order_id: 'PSP_101' };
			axios.get.mockResolvedValueOnce({
				data: { pspReference: 'PSP_101', resultCode: 'Authorised', merchantReference: 'TXN_001' },
			});

			const res = await client.statusCheck('REQ8', order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Authorised');
			expect(res.data.payment_id).toBe('PSP_101');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns ACQUIRER failure_* fields on a Refused status', async () => {
			const order = { ...baseOrder, temp_order_id: 'PSP_102' };
			axios.get.mockResolvedValueOnce({
				data: {
					pspReference: 'PSP_102',
					resultCode: 'Refused',
					refusalReason: 'Do Not Honor',
					refusalReasonCode: '05',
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
		it('posts a refund against the pspReference', async () => {
			const order = { ...baseOrder, acquirer_transaction_id: 'PSP_200' };
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { pspReference: 'RF_1', status: 'received' } });

			const res = await client.refund('REQ10', order, credential, 200);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://checkout-test.adyen.com/v71/payments/PSP_200/refunds');
			expect(body.amount).toEqual({ currency: 'AED', value: 20000 });
			expect(res).toEqual({
				success: true,
				status_code: 'received',
				refundid: 'RF_1',
				raw_response: { pspReference: 'RF_1', status: 'received' },
			});
		});

		it('returns error when pspReference cannot be resolved', async () => {
			const res = await client.refund('REQ11', { ...baseOrder }, credential, 50);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/pspReference/);
		});
	});

	describe('webhook', () => {
		it('normalizes a successful AUTHORISATION notification', async () => {
			const body = {
				notificationItems: [
					{
						NotificationRequestItem: {
							eventCode: 'AUTHORISATION',
							success: 'true',
							pspReference: 'PSP_300',
							merchantReference: 'TXN_001',
						},
					},
				],
			};
			const res = await client.webhook({ body });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('AUTHORISATION');
			expect(res.data.payment_id).toBe('PSP_300');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on an unsuccessful AUTHORISATION', async () => {
			const body = {
				notificationItems: [
					{
						NotificationRequestItem: {
							eventCode: 'AUTHORISATION',
							success: 'false',
							pspReference: 'PSP_301',
							merchantReference: 'TXN_001',
							reason: '05 : Do not honor',
						},
					},
				],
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
