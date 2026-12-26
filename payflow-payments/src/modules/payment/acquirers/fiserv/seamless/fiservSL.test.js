const { FiservSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn(() => 499.9) }));

describe('FiservSeamlessClient', () => {
	let client;
	const reqId = 'REQ-FIS-SL';
	const credential = {
		API_KEY: 'key_abc',
		API_SECRET: 'secret_xyz',
		MERCHANT_ID: '100008000',
		TERMINAL_ID: '10000001',
		BASE_URL: 'https://cert.api.fiservapps.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'usd',
		amount: 499.9,
		merchant_order_token: 'MORD-1',
		payment_method_details: {
			type: 'CARD',
			card_details: { card_number: '4005550000000019', exp_date: '12/28', card_cvv: '123' },
		},
	};

	beforeEach(() => {
		client = new FiservSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment methods without calling Fiserv', async () => {
			const ord = { ...order, payment_method_details: { type: 'UPI' } };

			const res = await client.createOrder(reqId, ord, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toContain('CARD only');
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns success to our response handler when the charge is AUTHORIZED', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					gatewayResponse: {
						transactionState: 'AUTHORIZED',
						transactionProcessingDetails: { transactionId: 'FIS-9' },
					},
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'FIS-9' });

			// PaymentCard source with major-unit 2dp amount, HMAC-signed per call.
			const [url, bodyString, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://cert.api.fiservapps.com/ch/payments/v1/payments');
			const body = JSON.parse(bodyString);
			expect(body.amount).toEqual({ total: '499.90', currency: 'USD' });
			expect(body.source.sourceType).toBe('PaymentCard');
			expect(body.source.card).toEqual({
				cardData: '4005550000000019',
				expirationMonth: '12',
				expirationYear: '2028',
				securityCode: '123',
			});
			expect(body.transactionDetails.captureFlag).toBe(true);
			expect(config.headers['Api-Key']).toBe('key_abc');
			expect(config.headers['Message-Signature']).toEqual(expect.any(String));
		});

		it('redirects the customer when Fiserv returns a 3DS challenge', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					gatewayResponse: {
						transactionState: 'AUTHENTICATION_REQUIRED',
						transactionProcessingDetails: { transactionId: 'FIS-3DS' },
					},
					authenticationDetails: { redirectUrl: 'https://3ds.example.com/challenge' },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://3ds.example.com/challenge');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'FIS-3DS' });
		});

		it('persists an ACQUIRER failure_reason on a synchronous decline', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					gatewayResponse: {
						transactionState: 'DECLINED',
						transactionProcessingDetails: { transactionId: 'FIS-10' },
					},
					paymentReceipt: {
						processorResponseDetails: {
							responseCode: '005',
							responseMessage: 'Declined',
							hostResponseCode: '05',
							hostResponseMessage: 'Do not honour',
						},
					},
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '05',
						message: 'Do not honour',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists an OUR_END failure_reason on a validation error', async () => {
			axios.post.mockRejectedValueOnce({
				response: {
					status: 400,
					data: { error: [{ type: 'APIM', code: 'INVALID_DATA', message: 'expirationMonth is invalid' }] },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'INVALID_DATA',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a CAPTURED transaction', async () => {
			axios.post.mockResolvedValueOnce({
				data: [
					{
						gatewayResponse: {
							transactionState: 'CAPTURED',
							transactionProcessingDetails: { transactionId: 'FIS-9' },
						},
						transactionDetails: { merchantTransactionId: 'TXN-1' },
					},
				],
			});
			const ord = { ...order, temp_order_id: 'FIS-9' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_id).toBe('FIS-9');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a DECLINED transaction as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({
				data: [
					{
						gatewayResponse: {
							transactionState: 'DECLINED',
							transactionProcessingDetails: { transactionId: 'FIS-10' },
						},
						paymentReceipt: {
							processorResponseDetails: { hostResponseCode: '51', hostResponseMessage: 'Insufficient funds' },
						},
					},
				],
			});
			const ord = { ...order, temp_order_id: 'FIS-10' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure when temp_order_id is missing', async () => {
			const res = await client.statusCheck(reqId, { ...order }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts a refund with the converted amount', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					gatewayResponse: {
						transactionState: 'CAPTURED',
						transactionProcessingDetails: { transactionId: 'FIS-REF-1' },
					},
				},
			});
			const ord = { ...order, temp_order_id: 'FIS-9' };

			const res = await client.refund(reqId, ord, credential, 49990);

			expect(convertRefundAmount).toHaveBeenCalledWith(49990, 'FISERV', 'SL');
			expect(res.success).toBe(true);
			expect(res.refundid).toBe('FIS-REF-1');
			const [url, bodyString] = axios.post.mock.calls[0];
			expect(url).toBe('https://cert.api.fiservapps.com/ch/payments/v1/refunds');
			const body = JSON.parse(bodyString);
			expect(body.referenceTransactionDetails.referenceTransactionId).toBe('FIS-9');
			expect(body.amount).toEqual({ total: '499.90', currency: 'USD' });
		});
	});
});
