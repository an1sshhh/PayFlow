const { FiservNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('FiservNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-FIS-NSL';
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
		callbackdata: {},
	};

	beforeEach(() => {
		client = new FiservNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the hosted checkout when the checkout is created', async () => {
			axios.post.mockResolvedValueOnce({
				data: { checkoutId: 'CHK-1', redirectUrl: 'https://cert.api.fiservapps.com/checkout/CHK-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://cert.api.fiservapps.com/checkout/CHK-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'CHK-1' });

			// The request is HMAC-signed per call and the amount is major units 2dp.
			const [url, bodyString, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://cert.api.fiservapps.com/ch/payments/v1/checkouts');
			const body = JSON.parse(bodyString);
			expect(body.transactionAmount).toEqual({ total: '499.90', currency: 'USD' });
			expect(body.checkout.returnUrl).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(config.headers['Api-Key']).toBe('key_abc');
			expect(config.headers['Auth-Token-Type']).toBe('HMAC');
			expect(config.headers['Message-Signature']).toEqual(expect.any(String));
			expect(config.headers['Client-Request-Id']).toEqual(expect.any(String));
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { API_KEY: '', API_SECRET: '' });

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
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
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies an acquirer rejection as ACQUIRER when no redirect URL is returned', async () => {
			axios.post.mockRejectedValueOnce({
				response: {
					status: 400,
					data: { error: [{ type: 'GATEWAY', code: 'INVALID_MERCHANT', message: 'Merchant not enabled' }] },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INVALID_MERCHANT',
						message: 'Merchant not enabled',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a CAPTURED transaction and records the acquirer transaction id', async () => {
			axios.post.mockResolvedValueOnce({
				data: [
					{
						gatewayResponse: {
							transactionState: 'CAPTURED',
							transactionProcessingDetails: { transactionId: 'FIS-1' },
						},
						transactionDetails: { merchantTransactionId: 'TXN-1' },
					},
				],
			});
			const ord = { ...order, temp_order_id: 'FIS-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_id).toBe('FIS-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'FIS-1' });
		});

		it('classifies a DECLINED transaction as ACQUIRER with the processor decline detail', async () => {
			axios.post.mockResolvedValueOnce({
				data: [
					{
						gatewayResponse: {
							transactionState: 'DECLINED',
							transactionProcessingDetails: { transactionId: 'FIS-2' },
						},
						paymentReceipt: {
							processorResponseDetails: {
								responseCode: '005',
								responseMessage: 'Declined',
								hostResponseCode: '51',
								hostResponseMessage: 'Insufficient funds',
							},
						},
					},
				],
			});
			const ord = { ...order, temp_order_id: 'FIS-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('DECLINED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure when no transaction reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
