const { MpesaNonSeamlessClient } = require('./index.js');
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

describe('MpesaNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-MPESA-NSL';
	const credential = {
		CONSUMER_KEY: 'ck_test',
		CONSUMER_SECRET: 'cs_test',
		SHORTCODE: '174379',
		PASSKEY: 'passkey_test',
		BASE_URL: 'https://sandbox.safaricom.co.ke',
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

	const mockToken = () => {
		axios.get.mockResolvedValueOnce({ data: { access_token: 'tok_abc' } });
	};

	beforeEach(() => {
		client = new MpesaNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('renders the mpesa_stk view and saves the CheckoutRequestID when the STK push is accepted', async () => {
			mockToken();
			axios.post.mockResolvedValueOnce({
				data: { ResponseCode: '0', CheckoutRequestID: 'ws_CO_1', MerchantRequestID: 'MR-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('mpesa_stk');
			expect(res.render_data.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(res.render_data.form_fields.CheckoutRequestID).toBe('ws_CO_1');
			expect(res.acquirer_type).toBe('MPESA_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'ws_CO_1' });

			// Token call uses Basic base64(CONSUMER_KEY:CONSUMER_SECRET).
			expect(axios.get).toHaveBeenCalledWith(
				'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials',
				expect.objectContaining({
					headers: { Authorization: `Basic ${Buffer.from('ck_test:cs_test').toString('base64')}` },
				})
			);

			// STK payload: Password = base64(SHORTCODE + PASSKEY + Timestamp), integer KES amount.
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest');
			expect(payload.Timestamp).toMatch(/^\d{14}$/);
			expect(Buffer.from(payload.Password, 'base64').toString()).toBe(
				`${credential.SHORTCODE}${credential.PASSKEY}${payload.Timestamp}`
			);
			expect(payload.Amount).toBe(150);
			expect(payload.TransactionType).toBe('CustomerPayBillOnline');
			expect(payload.PartyA).toBe('254712345678');
			expect(payload.PartyB).toBe(credential.SHORTCODE);
			expect(payload.CallBackURL).toBe('https://merchant.example.com/core/acquirer_webhook/mpesa');
			expect(payload.AccountReference).toBe('TXN-1');
		});

		it('fails with OUR_END failure_reason when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, { CONSUMER_KEY: '', CONSUMER_SECRET: '' });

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

		it('classifies a rejected STK push (ResponseCode != 0) as ACQUIRER', async () => {
			mockToken();
			axios.post.mockResolvedValueOnce({
				data: { ResponseCode: '1', ResponseDescription: 'Invalid PhoneNumber' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '1',
						message: 'Invalid PhoneNumber',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('parses a successful stkCallback and records the MpesaReceiptNumber', async () => {
			const ord = {
				...order,
				temp_order_id: 'ws_CO_1',
				callbackdata: {
					Body: {
						stkCallback: {
							CheckoutRequestID: 'ws_CO_1',
							ResultCode: 0,
							ResultDesc: 'The service request is processed successfully.',
							CallbackMetadata: {
								Item: [
									{ Name: 'Amount', Value: 150 },
									{ Name: 'MpesaReceiptNumber', Value: 'NLJ7RT61SV' },
									{ Name: 'PhoneNumber', Value: 254712345678 },
								],
							},
						},
					},
				},
			};

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('0');
			expect(res.data.payment_id).toBe('NLJ7RT61SV');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'NLJ7RT61SV' });
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies STK query ResultCode 1032 as USER cancellation', async () => {
			mockToken();
			axios.post.mockResolvedValueOnce({
				data: { ResultCode: '1032', ResultDesc: 'Request cancelled by user' },
			});
			const ord = { ...order, temp_order_id: 'ws_CO_1', callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('1032');
			expect(res.data.failure_message).toBe('Request cancelled by user');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');

			// STK query payload carries the CheckoutRequestID and a valid Password.
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.safaricom.co.ke/mpesa/stkpushquery/v1/query');
			expect(payload.CheckoutRequestID).toBe('ws_CO_1');
			expect(Buffer.from(payload.Password, 'base64').toString()).toBe(
				`${credential.SHORTCODE}${credential.PASSKEY}${payload.Timestamp}`
			);
		});

		it('returns success on STK query ResultCode 0', async () => {
			mockToken();
			axios.post.mockResolvedValueOnce({
				data: { ResultCode: '0', ResultDesc: 'The service request is processed successfully.' },
			});
			const ord = { ...order, temp_order_id: 'ws_CO_1', acquirer_transaction_id: 'NLJ7RT61SV', callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('0');
			expect(res.data.payment_id).toBe('NLJ7RT61SV');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns OUR_END failure when no CheckoutRequestID is present', async () => {
			const ord = { ...order, temp_order_id: '', callbackdata: {} };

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
		it('captures the order and stores the MpesaReceiptNumber on ResultCode 0', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });
			const webhookData = {
				Body: {
					stkCallback: {
						MerchantRequestID: 'MR-1',
						CheckoutRequestID: 'ws_CO_1',
						ResultCode: 0,
						ResultDesc: 'The service request is processed successfully.',
						CallbackMetadata: { Item: [{ Name: 'MpesaReceiptNumber', Value: 'NLJ7RT61SV' }] },
					},
				},
			};

			const res = await client.webhook(webhookData);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN-1');
			expect(res.pay_id).toBe('NLJ7RT61SV');
			expect(res.acqName).toBe('MPESA_NSL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'ws_CO_1' },
				expect.objectContaining({ status: 'CAPTURED', acquirer_transaction_id: 'NLJ7RT61SV' }),
				{ new: true }
			);
		});

		it('fails the order with a USER failure_reason on ResultCode 1032', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });
			const webhookData = {
				Body: {
					stkCallback: {
						CheckoutRequestID: 'ws_CO_1',
						ResultCode: 1032,
						ResultDesc: 'Request cancelled by user',
					},
				},
			};

			const res = await client.webhook(webhookData);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'ws_CO_1' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'USER',
						code: '1032',
						message: 'Request cancelled by user',
						step: 'WEBHOOK',
					}),
				}),
				{ new: true }
			);
		});
	});

	describe('refund', () => {
		it('reports refund as not supported when initiator credentials are absent', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: 'NLJ7RT61SV' }, credential, 150);

			expect(res.success).toBe(false);
			expect(res.message).toContain('REFUND_NOT_SUPPORTED');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
