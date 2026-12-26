const { AdyenNonSeamlessClient } = require('./index.js');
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

describe('AdyenNonSeamlessClient', () => {
	let client;

	const credential = {
		API_KEY: 'AQE_test_key',
		MERCHANT_ACCOUNT: 'PayFlowTestECOM',
		ORDER_URL: 'https://checkout-test.adyen.com/v71/paymentLinks',
		REFUND_BASE_URL: 'https://checkout-test.adyen.com/v71',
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
		client = new AdyenNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a payment link and redirects to its url', async () => {
			jest
				.spyOn(client, 'createPaymentLink')
				.mockResolvedValueOnce({ id: 'PL_1', url: 'https://test.adyen.link/PL_1', status: 'active' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'PL_1' });
			expect(res).toEqual({
				success: true,
				render_type: viewTypes.REDIRECT,
				render_data: { action_url: 'https://test.adyen.link/PL_1' },
				action_url: 'https://test.adyen.link/PL_1',
			});
		});

		it('builds a minor-unit amount', async () => {
			const sp = jest
				.spyOn(client, 'createPaymentLink')
				.mockResolvedValueOnce({ id: 'PL_2', url: 'https://go', status: 'active' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const req = sp.mock.calls[0][0];
			expect(req.amount).toEqual({ currency: 'AED', value: 20000 });
			expect(req.reference).toBe('TXN_001');
		});

		it('persists OUR_END failure_reason when the link has no url', async () => {
			jest.spyOn(client, 'createPaymentLink').mockResolvedValueOnce({ id: 'PL_3', status: 'active' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_FAILED',
						message: 'Adyen payment link creation failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on an Adyen error body', async () => {
			const err = new Error('Bad request');
			err.response = {
				status: 422,
				data: { status: 422, errorCode: '130', message: 'Reference Missing', errorType: 'validation' },
			};
			jest.spyOn(client, 'createPaymentLink').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ4', baseOrder, {}, credential);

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

	describe('createPaymentLink', () => {
		it('posts JSON body with X-API-Key auth', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'PL_x', url: 'https://u' } });

			const res = await client.createPaymentLink({ reference: 'TXN_001' }, credential, 'idem_1');

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.ORDER_URL);
			expect(body).toEqual({ reference: 'TXN_001' });
			expect(cfg.headers).toEqual(
				expect.objectContaining({ 'X-API-Key': 'AQE_test_key', 'Idempotency-Key': 'idem_1' })
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ id: 'PL_x', url: 'https://u' });
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload from a payment link', async () => {
			const order = { ...baseOrder, temp_order_id: 'PL_100' };
			axios.get.mockResolvedValueOnce({ data: { id: 'PL_100', status: 'completed', reference: 'TXN_001' } });

			const res = await client.statusCheck('REQ5', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.ORDER_URL}/PL_100`,
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('completed');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns USER failure_* fields on an expired link', async () => {
			const order = { ...baseOrder, temp_order_id: 'PL_101' };
			axios.get.mockResolvedValueOnce({ data: { id: 'PL_101', status: 'expired' } });

			const res = await client.statusCheck('REQ6', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_code: 'link_expired',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields on an active link', async () => {
			const order = { ...baseOrder, temp_order_id: 'PL_102' };
			axios.get.mockResolvedValueOnce({ data: { id: 'PL_102', status: 'active' } });

			const res = await client.statusCheck('REQ7', order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});
	});

	describe('refund', () => {
		it('posts a refund against the webhook pspReference', async () => {
			const order = { ...baseOrder, temp_order_id: 'PL_200', acquirer_transaction_id: 'PSP_200' };
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { pspReference: 'RF_1', status: 'received' } });

			const res = await client.refund('REQ8', order, credential, 200);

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

		it('returns error when the pspReference has not been received yet', async () => {
			const order = { ...baseOrder, temp_order_id: 'PL_300' };
			const res = await client.refund('REQ9', order, credential, 50);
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
			expect(res.transaction_id).toBe('TXN_001');
			expect(res.data.status_code).toBe('AUTHORIZED');
			expect(res.data.payment_id).toBe('PSP_300');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('normalizes a flat standard-notification (form-urlencoded) payload', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			const flat = {
				eventCode: 'AUTHORISATION',
				success: 'true',
				merchantReference: '787df2ef36a4',
				pspReference: 'B4PZLSLV6KFJCK75',
				currency: 'AED',
				value: '10000',
				paymentMethod: 'visa',
				additionalData: { metadata: { trans_id: '787df2ef36a4' }, authCode: '022669' },
			};
			const res = await client.webhook(flat);
			expect(res.success).toBe(true);
			expect(res.transaction_id).toBe('787df2ef36a4');
			expect(res.status_code).toBe('AUTHORIZED');
			expect(res.data.payment_id).toBe('B4PZLSLV6KFJCK75');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ trans_id: '787df2ef36a4' },
				{ acquirer_transaction_id: 'B4PZLSLV6KFJCK75' }
			);
		});

		it('acknowledges non-transaction notifications without a merchant reference', async () => {
			const res = await client.webhook({ eventCode: 'REPORT_AVAILABLE' });
			expect(res.success).toBe(true);
			expect(res.isTestWebhook).toBe(true);
			expect(res.transaction_id).toBeUndefined();
		});

		it('resolves a REFUND notification to the original order and does not clobber pspReference', async () => {
			const res = await client.webhook({
				eventCode: 'REFUND',
				success: 'true',
				merchantReference: 'refund_TXN_001',
				pspReference: 'PSP_REF_1',
				originalReference: 'PSP_300',
			});
			expect(res.success).toBe(true);
			expect(res.transaction_id).toBe('TXN_001');
			expect(res.status_code).toBe('REFUNDED');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('falls back to originalReference when merchantReference is absent', async () => {
			const res = await client.webhook({
				eventCode: 'CANCELLATION',
				success: 'true',
				pspReference: 'PSP_CAN_1',
				originalReference: 'PSP_300',
			});
			expect(res.success).toBe(true);
			expect(res.transaction_id).toBe('PSP_300');
			expect(res.status_code).toBe('CANCELLED');
		});

		it('rejects a payload with no eventCode', async () => {
			const res = await client.webhook({ merchantReference: 'TXN_001' });
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/eventCode/);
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
							reason: 'Refused',
						},
					},
				],
			};
			const res = await client.webhook({ body });
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data).toEqual(expect.objectContaining({ failure_source: 'ACQUIRER', failure_step: 'WEBHOOK' }));
		});
	});

	describe('parseWebhookData ADYEN mapping', () => {
		const { parseWebhookData } = require('../../../../../shared/utils/webhook.js');

		it('extracts trans_id/event from a flat standard notification', () => {
			const res = parseWebhookData('ADYEN_NONSEAMLESS', {
				eventCode: 'AUTHORISATION',
				merchantReference: 'TXN_001',
				currency: 'AED',
				value: '10000',
			});
			expect(res.success).toBe(true);
			expect(res.data.trans_id).toBe('TXN_001');
			expect(res.data.event).toBe('AUTHORISATION');
			expect(res.data.curr_code).toBe('AED');
		});

		it('extracts trans_id from the JSON notification format', () => {
			const res = parseWebhookData('ADYEN_NONSEAMLESS', {
				notificationItems: [{ NotificationRequestItem: { merchantReference: 'TXN_002', eventCode: 'CAPTURE' } }],
			});
			expect(res.success).toBe(true);
			expect(res.data.trans_id).toBe('TXN_002');
		});
	});
});
