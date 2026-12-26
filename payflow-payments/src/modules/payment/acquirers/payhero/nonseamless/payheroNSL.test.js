const { PayheroNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOneAndUpdate: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount),
}));

describe('PayheroNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PAYHERO-NSL';
	const credential = {
		API_USERNAME: 'api_user_test',
		API_PASSWORD: 'api_pass_test',
		CHANNEL_ID: '911',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'KES',
		amount: 150,
		desc: 'Test order',
		customer_mobile: '254712345678',
		temp_order_id: '',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new PayheroNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('renders the mpesa_stk view and saves the PayHero reference when the STK push is queued', async () => {
			axios.post.mockResolvedValueOnce({
				data: { success: true, status: 'QUEUED', reference: 'PH-REF-1', CheckoutRequestID: 'ws_CO_1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('mpesa_stk');
			expect(res.render_data.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(res.render_data.form_fields.reference).toBe('PH-REF-1');
			expect(res.render_data.form_fields.message).toBe('STK push sent — approve on your phone');
			expect(res.acquirer_type).toBe('PAYHERO_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PH-REF-1' });

			// One S2S call: Basic base64(API_USERNAME:API_PASSWORD), integer KES amount.
			const [url, payload, options] = axios.post.mock.calls[0];
			expect(url).toBe('https://backend.payhero.co.ke/api/v2/payments');
			expect(options.headers.Authorization).toBe(
				`Basic ${Buffer.from('api_user_test:api_pass_test').toString('base64')}`
			);
			expect(payload).toEqual({
				amount: 150,
				phone_number: '254712345678',
				channel_id: '911',
				provider: 'm-pesa',
				external_reference: 'TXN-1',
				callback_url: 'https://merchant.example.com/core/acquirer_webhook/payhero',
			});
			expect(axios.get).not.toHaveBeenCalled();
		});

		it('falls back to CheckoutRequestID for temp_order_id when reference is absent', async () => {
			axios.post.mockResolvedValueOnce({
				data: { success: true, status: 'QUEUED', CheckoutRequestID: 'ws_CO_2' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_data.form_fields.reference).toBe('ws_CO_2');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'ws_CO_2' });
		});

		it('rounds a decimal amount to an integer (KES has no decimals at PayHero)', async () => {
			axios.post.mockResolvedValueOnce({
				data: { success: true, status: 'QUEUED', reference: 'PH-REF-3' },
			});

			await client.createOrder(reqId, { ...order, amount: 150.6 }, null, credential);

			const [, payload] = axios.post.mock.calls[0];
			expect(payload.amount).toBe(151);
		});

		it('fails with OUR_END failure_reason when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, { API_USERNAME: '', API_PASSWORD: '' });

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies a rejected STK push (success: false) as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({
				data: { success: false, status: 'FAILED', error_message: 'Invalid phone number' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'FAILED',
						message: 'Invalid phone number',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success on transaction-status SUCCESS and records the receipt', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'SUCCESS', third_party_reference: 'NLJ7RT61SV' },
			});
			const ord = { ...order, temp_order_id: 'PH-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('NLJ7RT61SV');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'NLJ7RT61SV' });

			const [url, options] = axios.get.mock.calls[0];
			expect(url).toBe('https://backend.payhero.co.ke/api/v2/transaction-status?reference=PH-REF-1');
			expect(options.headers.Authorization).toBe(
				`Basic ${Buffer.from('api_user_test:api_pass_test').toString('base64')}`
			);
		});

		it('classifies transaction-status FAILED as ACQUIRER', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'FAILED', error_message: 'Insufficient funds' },
			});
			const ord = { ...order, temp_order_id: 'PH-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('FAILED');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('classifies a user cancellation message as USER', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'FAILED', error_message: 'Request cancelled by user' },
			});
			const ord = { ...order, temp_order_id: 'PH-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Request cancelled by user');
		});

		it('treats QUEUED as pending with no failure fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { status: 'QUEUED' } });
			const ord = { ...order, temp_order_id: 'PH-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('QUEUED');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('returns OUR_END failure when no PayHero reference is present', async () => {
			const ord = { ...order, temp_order_id: '' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('captures the order and stores the MpesaReceiptNumber on Status Success', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });
			const webhookData = {
				forward_url: '',
				response: {
					Status: 'Success',
					MpesaReceiptNumber: 'NLJ7RT61SV',
					ExternalReference: 'TXN-1',
					CheckoutRequestID: 'ws_CO_1',
				},
			};

			const res = await client.webhook(webhookData);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN-1');
			expect(res.pay_id).toBe('NLJ7RT61SV');
			expect(res.acqName).toBe('PAYHERO_NSL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-1' },
				expect.objectContaining({ status: 'CAPTURED', acquirer_transaction_id: 'NLJ7RT61SV' }),
				{ new: true }
			);
		});

		it('fails the order with a USER failure_reason on a cancelled STK push', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });
			const webhookData = {
				response: {
					Status: 'Failed',
					ExternalReference: 'TXN-1',
					ResultDesc: 'Request cancelled by user',
				},
			};

			const res = await client.webhook(webhookData);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-1' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'USER',
						code: 'Failed',
						message: 'Request cancelled by user',
						step: 'WEBHOOK',
					}),
				}),
				{ new: true }
			);
		});

		it('rejects a callback without response.ExternalReference', async () => {
			const res = await client.webhook({ response: { Status: 'Success' } });

			expect(res.status).toBe(false);
			expect(res.message).toContain('ExternalReference');
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('reports refund as not supported (no PayHero refund API)', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: 'NLJ7RT61SV' }, credential, 150);

			expect(res.success).toBe(false);
			expect(res.message).toContain('REFUND_NOT_SUPPORTED');
			expect(axios.post).not.toHaveBeenCalled();
			expect(axios.get).not.toHaveBeenCalled();
		});
	});
});
