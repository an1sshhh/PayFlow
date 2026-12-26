const { CheckoutNonSeamlessClient } = require('./index.js');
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
	convertRefundAmount: jest.fn((amt) => amt * 100),
}));

describe('CheckoutNonSeamlessClient', () => {
	let client;

	const credential = {
		ACCESS_KEY_ID: 'ack_test',
		ACCESS_VALUE: 'secret_value',
		TOKEN_URL: 'https://access.sandbox.checkout.com/connect/token',
		HOSTED_URL: 'https://api.sandbox.checkout.com/hosted-payments',
		STATUS_URL: 'https://api.sandbox.checkout.com/payments/',
		ORDER_URL: 'https://api.sandbox.checkout.com/payments',
		CHANNEL_ID: 'pc_test_channel',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 200,
		curr_code: 'AED',
		customer_email: 'a@example.com',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_country: 'AE',
		desc: 'Test Pay',
		payment_method_details: { type: 'CARD' },
	};

	beforeEach(() => {
		client = new CheckoutNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a hosted payment and redirects to its url', async () => {
			jest.spyOn(client, 'getAccessToken').mockResolvedValue('tok');
			axios.post.mockResolvedValueOnce({
				data: { id: 'hpp_1', _links: { redirect: { href: 'https://pay.sandbox.checkout.com/hpp_1' } } },
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'hpp_1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://pay.sandbox.checkout.com/hpp_1',
			});

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.HOSTED_URL);
			expect(body.amount).toBe(20000);
			expect(body.currency).toBe('AED');
			expect(body.reference).toBe('TXN_001');
			expect(body.success_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
			expect(body.processing_channel_id).toBe('pc_test_channel');
			expect(cfg.headers).toEqual(
				expect.objectContaining({ Authorization: 'Bearer tok', 'Cko-Idempotency-Key': 'TXN_001' })
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
		});

		it('persists OUR_END failure_reason when there is no redirect link', async () => {
			jest.spyOn(client, 'getAccessToken').mockResolvedValue('tok');
			axios.post.mockResolvedValueOnce({ data: { id: 'hpp_2', status: 'Declined' } });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ2', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_FAILED',
						message: 'Checkout hosted payment creation failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on a Checkout error body', async () => {
			jest.spyOn(client, 'getAccessToken').mockResolvedValue('tok');
			const err = new Error('Bad request');
			err.response = {
				status: 422,
				data: { error_type: 'request_invalid', error_codes: ['amount_invalid'] },
			};
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: '422',
						message: 'amount_invalid',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload without failure_* fields', async () => {
			jest.spyOn(client, 'getAccessToken').mockResolvedValue('tok');
			const order = { ...baseOrder, temp_order_id: 'pay_100' };
			axios.get.mockResolvedValueOnce({ data: { id: 'pay_100', status: 'Captured', reference: 'TXN_001' } });

			const res = await client.statusCheck('REQ4', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.STATUS_URL}pay_100`,
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Captured');
			expect(res.data.payment_id).toBe('pay_100');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns ACQUIRER failure_* fields on a Declined payment', async () => {
			jest.spyOn(client, 'getAccessToken').mockResolvedValue('tok');
			const order = { ...baseOrder, temp_order_id: 'pay_101' };
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'pay_101',
					status: 'Declined',
					response_code: '20005',
					response_summary: 'Declined - Do Not Honour',
				},
			});

			const res = await client.statusCheck('REQ5', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '20005',
					failure_message: 'Declined - Do Not Honour',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('returns USER failure_* fields on an Expired payment', async () => {
			jest.spyOn(client, 'getAccessToken').mockResolvedValue('tok');
			const order = { ...baseOrder, temp_order_id: 'pay_102' };
			axios.get.mockResolvedValueOnce({ data: { id: 'pay_102', status: 'Expired' } });

			const res = await client.statusCheck('REQ6', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_step: 'AUTHORIZATION',
				})
			);
		});
	});

	describe('refund', () => {
		it('posts a refund against the payment id', async () => {
			jest.spyOn(client, 'getAccessToken').mockResolvedValue('tok');
			const order = { ...baseOrder, temp_order_id: 'pay_200' };
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { id: 'rfnd_1', status: 'Pending' } });

			const res = await client.refund('REQ7', order, credential, 200);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.sandbox.checkout.com/payments/pay_200/refunds');
			expect(body).toEqual({ amount: 20000 });
			expect(cfg.headers).toEqual(expect.objectContaining({ Authorization: 'Bearer tok' }));
			expect(res).toEqual({
				success: true,
				status_code: 'Pending',
				refundid: 'rfnd_1',
				raw_response: { id: 'rfnd_1', status: 'Pending' },
			});
		});
	});

	describe('webhook', () => {
		it('normalizes a successful payment_captured event', async () => {
			const body = {
				type: 'payment_captured',
				data: { id: 'pay_300', reference: 'TXN_001', status: 'Captured' },
			};
			const res = await client.webhook({ body });

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Captured');
			expect(res.data.payment_id).toBe('pay_300');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.event_type).toBe('payment_captured');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on a payment_declined event', async () => {
			const body = {
				type: 'payment_declined',
				data: {
					id: 'pay_301',
					reference: 'TXN_001',
					status: 'Declined',
					response_code: '20005',
					response_summary: 'Do Not Honour',
				},
			};
			const res = await client.webhook({ body });

			expect(res.data.event_type).toBe('payment_declined');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '20005',
					failure_message: 'Do Not Honour',
					failure_step: 'AUTHORIZATION',
				})
			);
		});
	});
});
