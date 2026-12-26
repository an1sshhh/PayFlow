const crypto = require('crypto');

const { PhonepeSeamlessClient } = require('./index.js');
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

/**
 * Builds a mock OAuth2 token response for the token-generation POST.
 */
function mockTokenResponse() {
	return {
		data: {
			access_token: 'eyJhbGciOiJIUzI1NiJ9.mock-token',
			expires_at: Date.now() + 3600000,
			token_type: 'O-Bearer',
		},
	};
}

describe('PhonepeSeamlessClient (V2 — checkout redirect)', () => {
	let client;
	const reqId = 'REQ-PHONEPE-SL-V2';
	const credential = {
		CLIENT_ID: 'test_client_id',
		CLIENT_VERSION: '1',
		CLIENT_SECRET: 'test_client_secret',
		BASE_URL: 'https://api-preprod.phonepe.com/apis/pg-sandbox',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'INR',
		amount: 150,
		customer_email: 'buyer@example.com',
		customer_first_name: 'Test',
		customer_last_name: 'Buyer',
		customer_mobile: '9199999999',
		temp_order_id: '',
	};

	beforeEach(() => {
		client = new PhonepeSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('obtains an OAuth2 token, creates a V2 payment session, and returns redirect URL', async () => {
			axios.post
				.mockResolvedValueOnce(mockTokenResponse())
				.mockResolvedValueOnce({
					data: {
						orderId: 'OMO123456789',
						state: 'PENDING',
						expireAt: Date.now() + 1200000,
						redirectUrl: 'https://mercury-uat.phonepe.com/transact/uat_v2?token=mock-token',
					},
				});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.render_type).toBe('redirect');
			expect(res.render_data.action_url).toBe(
				'https://mercury-uat.phonepe.com/transact/uat_v2?token=mock-token'
			);
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('PHONEPE_SL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'TXN-1' });

			// First call = OAuth2 token generation (x-www-form-urlencoded).
			const [tokenUrl, tokenBody, tokenConfig] = axios.post.mock.calls[0];
			expect(tokenUrl).toBe('https://api-preprod.phonepe.com/apis/pg-sandbox/v1/oauth/token');
			expect(tokenConfig.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
			expect(tokenBody).toContain('client_id=test_client_id');
			expect(tokenBody).toContain('grant_type=client_credentials');

			// Second call = Create payment (JSON body, O-Bearer auth).
			const [payUrl, payBody, payConfig] = axios.post.mock.calls[1];
			expect(payUrl).toBe('https://api-preprod.phonepe.com/apis/pg-sandbox/checkout/v2/pay');
			expect(payConfig.headers['Authorization']).toBe('O-Bearer eyJhbGciOiJIUzI1NiJ9.mock-token');
			expect(payBody.merchantOrderId).toBe('TXN-1');
			expect(payBody.amount).toBe(15000); // 150 INR -> 15000 paise
			expect(payBody.paymentFlow.type).toBe('PG_CHECKOUT');
			expect(payBody.paymentFlow.merchantUrls.redirectUrl).toBe(
				'https://merchant.example.com/core/payment/response/OID-1'
			);
			// Verify default paymentModeConfig is present with V2 schema.
			expect(payBody.paymentFlow.paymentModeConfig).toBeDefined();
			expect(payBody.paymentFlow.paymentModeConfig.version).toBe('V2');
			expect(payBody.paymentFlow.paymentModeConfig.enabledPaymentModes).toBeDefined();
			expect(payBody.paymentFlow.paymentModeConfig.enabledPaymentModes.length).toBe(1);
			const cardMode = payBody.paymentFlow.paymentModeConfig.enabledPaymentModes[0];
			expect(cardMode.type).toBe('CARD');
			expect(cardMode.types).toContain('CREDIT_CARD');
			expect(cardMode.types).toContain('DEBIT_CARD');
			expect(cardMode.networks).toContain('VISA');
			expect(cardMode.networks).toContain('MASTER_CARD');
			// Only CARD mode should be enabled by default (no UPI, NB, etc.)
			expect(payBody.paymentFlow.paymentModeConfig.enabledPaymentModes.every(
				(m) => m.type === 'CARD'
			)).toBe(true);
			expect(payBody.paymentFlow.disablePaymentRetry).toBe(true);
			expect(payBody.expireAfter).toBe(1200);
			expect(payBody.metaInfo.udf1).toBe('buyer@example.com');
			expect(payBody.metaInfo.udf2).toBe('9199999999');
			expect(payBody.prefillUserLoginDetails).toEqual({ phoneNumber: '9199999999' });
		});

		it('fails with an OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, {
				CLIENT_ID: '',
				CLIENT_VERSION: '',
				CLIENT_SECRET: '',
			});

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('MISSING_CREDENTIALS');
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

		it('classifies a V2 API error (no redirectUrl) as a create-order failure', async () => {
			axios.post
				.mockResolvedValueOnce(mockTokenResponse())
				.mockResolvedValueOnce({
					data: {
						code: 'BAD_REQUEST',
						message: 'Please check the inputs you have provided.',
					},
				});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			// BAD_REQUEST is in PHONEPE_OUR_END_CODES, so classified as OUR_END.
			expect(res.failure_source).toBe('OUR_END');
		});

		it('returns failure when token generation fails', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network error'));

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(res.failure_source).toBe('OUR_END');
		});
	});

	describe('statusCheck', () => {
		it('returns success and records the acquirer transaction ID on COMPLETED state', async () => {
			axios.post.mockResolvedValueOnce(mockTokenResponse());
			axios.get.mockResolvedValueOnce({
				data: {
					orderId: 'OMO123456789',
					state: 'COMPLETED',
					amount: 15000,
					paymentDetails: [
						{
							transactionId: 'OM2403282020198651071949',
							paymentMode: 'UPI_QR',
							state: 'COMPLETED',
							amount: 15000,
						},
					],
				},
			});
			const ord = { ...order, temp_order_id: 'TXN-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('COMPLETED');
			expect(res.data.payment_id).toBe('OM2403282020198651071949');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: ord._id },
				{ acquirer_transaction_id: 'OM2403282020198651071949' }
			);

			// GET /checkout/v2/order/{merchantOrderId}/status with O-Bearer token.
			const [url, config] = axios.get.mock.calls[0];
			expect(url).toBe(
				'https://api-preprod.phonepe.com/apis/pg-sandbox/checkout/v2/order/TXN-1/status?details=false'
			);
			expect(config.headers['Authorization']).toBe('O-Bearer eyJhbGciOiJIUzI1NiJ9.mock-token');
		});

		it('emits no failure fields on PENDING state', async () => {
			axios.post.mockResolvedValueOnce(mockTokenResponse());
			axios.get.mockResolvedValueOnce({
				data: {
					orderId: 'OMO123456789',
					state: 'PENDING',
					amount: 15000,
					paymentDetails: [],
				},
			});
			const ord = { ...order, temp_order_id: 'TXN-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns success:true on COMPLETED state', async () => {
			axios.post.mockResolvedValueOnce(mockTokenResponse());
			axios.get.mockResolvedValueOnce({
				data: {
					orderId: 'OMO123456789',
					state: 'COMPLETED',
					amount: 15000,
					paymentDetails: [
						{
							transactionId: 'OM2403282020198651071949',
							paymentMode: 'CARD',
							state: 'COMPLETED',
							amount: 15000,
						},
					],
				},
			});
			const ord = { ...order, temp_order_id: 'TXN-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('COMPLETED');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies FAILED state with errorContext as a failure', async () => {
			axios.post.mockResolvedValueOnce(mockTokenResponse());
			axios.get.mockResolvedValueOnce({
				data: {
					orderId: 'OMO123456789',
					state: 'FAILED',
					amount: 15000,
					errorCode: 'INVALID_MPIN',
					detailedErrorCode: 'ZM',
					errorContext: {
						errorCode: 'INVALID_MPIN',
						detailedErrorCode: 'ZM',
						source: 'CUSTOMER',
						stage: 'AUTHENTICATION',
						description: 'Wrong MPIN was entered',
					},
					paymentDetails: [
						{
							transactionId: 'OM2407121214579231302711',
							state: 'FAILED',
							errorCode: 'INVALID_MPIN',
							detailedErrorCode: 'ZM',
						},
					],
				},
			});
			const ord = { ...order, temp_order_id: 'TXN-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('ZM');
			expect(res.data.failure_message).toBe('Wrong MPIN was entered');
			// Error is authentication-related (stage: AUTHENTICATION, code: INVALID_MPIN), so step is 3DS.
			expect(res.data.failure_step).toBe('3DS');
		});
	});

	describe('webhook', () => {
		const buildWebhook = (eventType, payloadOverrides = {}, secret = null) => {
			const payload = {
				orderId: 'OMO123456789',
				merchantOrderId: 'TXN-1',
				state: 'COMPLETED',
				amount: 10000,
				...payloadOverrides,
			};
			const body = { event: eventType, payload };
			const webhookData = { body, headers: {} };

			if (secret) {
				const rawBody = JSON.stringify(body);
				const sig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
				webhookData.rawBody = rawBody;
				webhookData.headers['x-phonepe-checksum-signature'] = sig;
			}

			return webhookData;
		};

		it('captures the order on checkout.order.completed webhook', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });
			const webhookData = buildWebhook('checkout.order.completed', {
				merchantId: 'MID_TEST',
				merchantOrderId: 'TXN-1',
				state: 'COMPLETED',
				amount: 10000,
				paymentDetails: [
					{ transactionId: 'T2407PP123', paymentMode: 'UPI_QR', state: 'COMPLETED' },
				],
			});

			const res = await client.webhook(webhookData, credential);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN-1');
			expect(res.pay_id).toBe('T2407PP123');
			expect(res.acqName).toBe('PHONEPE_SL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'TXN-1' },
				expect.objectContaining({ status: 'CAPTURED', acquirer_transaction_id: 'T2407PP123' }),
				{ new: true }
			);
		});

		it('fails the order with classified failure_reason on checkout.order.failed webhook', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });
			const webhookData = buildWebhook('checkout.order.failed', {
				merchantOrderId: 'TXN-1',
				state: 'FAILED',
				errorCode: 'AUTHORIZATION_ERROR',
				detailedErrorCode: 'ZM',
				paymentDetails: [
					{
						transactionId: 'OM12333',
						state: 'FAILED',
						errorCode: 'AUTHORIZATION_ERROR',
						detailedErrorCode: 'ZM',
					},
				],
			});

			const res = await client.webhook(webhookData, credential);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'TXN-1' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'ZM',
						// AUTHORIZATION_ERROR triggers the auth-failure regex (authori[sz]),
						// so step is classified as 3DS.
						step: '3DS',
					}),
				}),
				{ new: true }
			);
		});

		it('verifies HMAC signature when WEBHOOK_SECRET is configured', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });
			const secret = 'test-webhook-secret';
			const webhookData = buildWebhook('checkout.order.completed', {
				merchantOrderId: 'TXN-1',
				state: 'COMPLETED',
				paymentDetails: [{ transactionId: 'T2407PP123' }],
			}, secret);
			const credWithSecret = { ...credential, WEBHOOK_SECRET: secret };

			const res = await client.webhook(webhookData, credWithSecret);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
		});

		it('rejects a webhook with invalid HMAC signature', async () => {
			const webhookData = buildWebhook('checkout.order.completed', {
				merchantOrderId: 'TXN-1',
				state: 'COMPLETED',
			}, 'correct-secret');
			// Tamper by using a different secret to verify.
			const credWithWrongSecret = { ...credential, WEBHOOK_SECRET: 'wrong-secret' };

			const res = await client.webhook(webhookData, credWithWrongSecret);

			expect(res.status).toBe(false);
			expect(res.message).toContain('signature mismatch');
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('initiates a V2 refund via POST /payments/v2/refund', async () => {
			axios.post
				.mockResolvedValueOnce(mockTokenResponse())
				.mockResolvedValueOnce({
					data: {
						refundId: 'OMR123456',
						amount: 15000,
						state: 'PENDING',
					},
				});
			const ord = { ...order, temp_order_id: 'TXN-1', acquirer_transaction_id: 'T2407PP123' };

			const res = await client.refund(reqId, ord, credential, 15000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('PENDING');
			expect(res.payment_ref).toMatch(/^RF\d+/);

			const [refundUrl, refundBody, refundConfig] = axios.post.mock.calls[1];
			expect(refundUrl).toBe('https://api-preprod.phonepe.com/apis/pg-sandbox/payments/v2/refund');
			expect(refundConfig.headers['Authorization']).toBe('O-Bearer eyJhbGciOiJIUzI1NiJ9.mock-token');
			expect(refundBody.originalMerchantOrderId).toBe('TXN-1');
			expect(refundBody.amount).toBe(15000);
		});
	});

	describe('refundStatus', () => {
		it('checks refund status via GET /payments/v2/refund/{merchantRefundId}/status', async () => {
			axios.post.mockResolvedValueOnce(mockTokenResponse());
			axios.get.mockResolvedValueOnce({
				data: {
					originalMerchantOrderId: 'TXN-1',
					amount: 15000,
					state: 'COMPLETED',
					refundId: 'OMR123456',
					timestamp: Date.now(),
				},
			});
			const ord = { ...order, temp_order_id: 'TXN-1' };

			const res = await client.refundStatus(reqId, ord, credential, 'RF123456');

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('COMPLETED');
			expect(res.data.payment_id).toBe('OMR123456');

			const [url, config] = axios.get.mock.calls[0];
			expect(url).toBe(
				'https://api-preprod.phonepe.com/apis/pg-sandbox/payments/v2/refund/RF123456/status'
			);
			expect(config.headers['Authorization']).toBe('O-Bearer eyJhbGciOiJIUzI1NiJ9.mock-token');
		});
	});
});
