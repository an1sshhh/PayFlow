const { WorldpayNonSeamlessClient } = require('./index.js');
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

describe('WorldpayNonSeamlessClient', () => {
	let client;

	const credential = {
		USERNAME: 'user',
		PASSWORD: 'pass',
		ENTITY: 'default',
		ORDER_URL: 'https://try.access.worldpay.com/payment_pages',
		STATUS_URL: 'https://try.access.worldpay.com/payments/events',
		REFUND_URL: 'https://try.access.worldpay.com/payments/refunds',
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
		client = new WorldpayNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a hosted payment page and redirects to its url', async () => {
			jest
				.spyOn(client, 'createPaymentPage')
				.mockResolvedValueOnce({ url: 'https://payments.worldpay.com/app/hpp/PAGE_1' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'TXN_001' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://payments.worldpay.com/app/hpp/PAGE_1',
			});
		});

		it('builds a minor-unit amount and result URLs', async () => {
			const sp = jest.spyOn(client, 'createPaymentPage').mockResolvedValueOnce({ url: 'https://go' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const req = sp.mock.calls[0][0];
			expect(req.value).toEqual({ currency: 'AED', amount: 20000 });
			expect(req.transactionReference).toBe('TXN_001');
			expect(req.merchant.entity).toBe('default');
			expect(req.resultURLs.successURL).toBe('https://merchant.example.com/core/payment/response/OID_1');
		});

		it('persists OUR_END failure_reason when the page has no url', async () => {
			jest.spyOn(client, 'createPaymentPage').mockResolvedValueOnce({ outcome: 'error' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_FAILED',
						message: 'Worldpay hosted payment page creation failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on a Worldpay error body', async () => {
			const err = new Error('Bad request');
			err.response = {
				status: 400,
				data: { errorName: 'bodyDoesNotMatchSchema', message: 'Invalid request' },
			};
			jest.spyOn(client, 'createPaymentPage').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'bodyDoesNotMatchSchema',
						message: 'Invalid request',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('createPaymentPage', () => {
		it('posts JSON body with HTTP Basic auth and Worldpay media type', async () => {
			axios.post.mockResolvedValueOnce({ data: { url: 'https://u' } });

			const res = await client.createPaymentPage({ transactionReference: 'TXN_001' }, credential);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.ORDER_URL);
			expect(body).toEqual({ transactionReference: 'TXN_001' });
			expect(cfg.headers.Authorization).toBe('Basic ' + Buffer.from('user:pass').toString('base64'));
			expect(cfg.headers['Content-Type']).toBe('application/vnd.worldpay.payments-v7+json');
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ url: 'https://u' });
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload from a settled payment', async () => {
			const order = { ...baseOrder, temp_order_id: 'TXN_001' };
			axios.get.mockResolvedValueOnce({ data: { lastEvent: 'Settled', transactionReference: 'TXN_001' } });

			const res = await client.statusCheck('REQ5', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.STATUS_URL}/TXN_001`,
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Settled');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns ACQUIRER failure_* fields on a Refused event', async () => {
			const order = { ...baseOrder, temp_order_id: 'TXN_002' };
			axios.get.mockResolvedValueOnce({
				data: { lastEvent: 'Refused', transactionReference: 'TXN_002', description: 'Do not honor' },
			});

			const res = await client.statusCheck('REQ6', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_message: 'Do not honor',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields on an in-flight event', async () => {
			const order = { ...baseOrder, temp_order_id: 'TXN_003' };
			axios.get.mockResolvedValueOnce({ data: { lastEvent: 'SentForSettlement', transactionReference: 'TXN_003' } });

			const res = await client.statusCheck('REQ7', order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});
	});

	describe('refund', () => {
		it('posts a minor-unit refund against the payment reference', async () => {
			const order = { ...baseOrder, temp_order_id: 'TXN_001', acquirer_transaction_id: 'PAY_1' };
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { outcome: 'sentForRefund', refundId: 'RF_1' } });

			const res = await client.refund('REQ8', order, credential, 200);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe(credential.REFUND_URL);
			expect(body.value).toEqual({ currency: 'AED', amount: 20000 });
			expect(res).toEqual({
				success: true,
				status_code: 'sentForRefund',
				refundid: 'RF_1',
				raw_response: { outcome: 'sentForRefund', refundId: 'RF_1' },
			});
		});

		it('returns error when the payment reference cannot be resolved', async () => {
			const res = await client.refund('REQ9', { ...baseOrder }, credential, 50);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/payment reference/);
		});
	});

	describe('webhook', () => {
		it('normalizes a successful Authorized event', async () => {
			const body = {
				eventId: 'EV_1',
				eventDetails: { type: 'Authorized', transactionReference: 'TXN_001' },
			};
			const res = await client.webhook({ body });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Authorized');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on a Refused event', async () => {
			const body = {
				eventId: 'EV_2',
				eventDetails: { type: 'Refused', transactionReference: 'TXN_001' },
			};
			const res = await client.webhook({ body });
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data).toEqual(expect.objectContaining({ failure_source: 'ACQUIRER', failure_step: 'WEBHOOK' }));
		});
	});
});
