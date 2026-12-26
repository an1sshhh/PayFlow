const crypto = require('crypto');

const { ValuSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
// VALU_SL is wired to divide by 100 (decimal EGP) in common.js.
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount / 100) }));

describe('ValuSeamlessClient', () => {
	let client;
	const reqId = 'REQ-VALU-SL';
	const credential = {
		ACCESS_TOKEN: 'valu_access_token_secret',
		SECRET_KEY: 'valu_hmac_secret_key',
		MERCHANT_ID: 'VALU-MID-123',
		BASE_URL: 'https://staging.valu.com.eg',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'EGP',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com', phone: '+201000000000' },
		callbackdata: {},
	};

	const expectedSignature = (bodyString) =>
		crypto.createHmac('sha256', credential.SECRET_KEY).update(bodyString).digest('hex');

	beforeEach(() => {
		client = new ValuSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the payment and returns the redirectUrl via the seamless envelope', async () => {
			axios.post.mockResolvedValueOnce({
				data: { paymentId: 'pay-1', redirectUrl: 'https://checkout.valu.com.eg/pay/abc', status: 'PENDING' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			// Seamless (S2S) envelope: redirectUrl handed back to the merchant.
			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toBe('');
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://checkout.valu.com.eg/pay/abc');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'pay-1' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://staging.valu.com.eg/api/v1/payments');
			// Money: DECIMAL EGP as a 2dp string, NOT minor units.
			expect(payload.amount).toBe('499.00');
			expect(payload.currency).toBe('EGP');
			expect(payload.merchantReference).toBe('TXN-1');
			expect(payload.customer.email).toBe('jd@example.com');
			expect(payload.successUrl).toContain('https://merchant.example.com/core/payment/response/OID-1');
			// Metadata is tagged with the seamless type.
			expect(config.metadata.type).toBe('SL');
			// Auth headers: bearer token + HMAC signature + merchant id.
			expect(config.headers.Authorization).toBe('Bearer valu_access_token_secret');
			expect(config.headers['X-Merchant-Id']).toBe('VALU-MID-123');
			expect(config.headers['X-Signature']).toBe(expectedSignature(JSON.stringify(payload)));
		});

		it('fails with OUR_END failure_reason and a RENDER envelope when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { ACCESS_TOKEN: '', SECRET_KEY: '', MERCHANT_ID: '' });

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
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

		it('classifies a ValU error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 402');
			err.response = { status: 402, data: { error_code: 'PAYMENT_DECLINED', error_message: 'Declined by ValU' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'PAYMENT_DECLINED',
						message: 'Declined by ValU',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a PAID payment and persists the payment id', async () => {
			axios.get.mockResolvedValueOnce({ data: { status: 'PAID', merchantReference: 'TXN-1' } });
			const ord = { ...order, callbackdata: { valu_status: 'success', paymentId: 'pay-1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PAID');
			expect(res.data.payment_id).toBe('pay-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'pay-1' });
			expect(axios.get).toHaveBeenCalledWith(
				'https://staging.valu.com.eg/api/v1/payments/pay-1',
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer valu_access_token_secret' }),
				})
			);
		});

		it('classifies a FAILED payment as ACQUIRER with failure fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { status: 'FAILED' } });
			const ord = { ...order, acquirer_transaction_id: 'pay-2', callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('FAILED');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling ValU', async () => {
			const ord = { ...order, callbackdata: { valu_status: 'cancel' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.get).not.toHaveBeenCalled();
		});

		it('returns OUR_END failure when no payment reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds via the payment refund endpoint with the converted decimal amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { refundId: 'rf-1', status: 'REFUNDED' } });
			const ord = { ...order, acquirer_transaction_id: 'pay-1' };

			const res = await client.refund(reqId, ord, credential, 49900);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('pay-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(49900, 'VALU', 'SL');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://staging.valu.com.eg/api/v1/payments/pay-1/refund');
			// System cents 49900 → decimal EGP string '499'.
			expect(payload.amount).toBe('499');
			expect(payload.currency).toBe('EGP');
		});

		it('fails when no ValU payment id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 49900);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve ValU payment id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts a PAID webhook with a valid HMAC signature', async () => {
			const body = { paymentId: 'pay-1', status: 'PAID', merchantReference: 'TXN-1' };
			const signature = expectedSignature(JSON.stringify(body));

			const res = await client.webhook(reqId, { body, query: {}, headers: { 'x-signature': signature } }, credential);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pay-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('rejects a webhook with an invalid signature as OUR_END', async () => {
			const body = { paymentId: 'pay-1', status: 'PAID' };

			const res = await client.webhook(reqId, { body, query: {}, headers: { 'x-signature': 'tampered' } }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('INVALID_SIGNATURE');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('classifies a FAILED (validly signed) webhook as ACQUIRER', async () => {
			const body = { paymentId: 'pay-2', status: 'FAILED' };
			const signature = expectedSignature(JSON.stringify(body));

			const res = await client.webhook(reqId, { body, query: {}, headers: { 'x-signature': signature } }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});

	describe('security', () => {
		it('never exposes the HMAC secret or access token in request metadata', async () => {
			axios.post.mockResolvedValueOnce({ data: { paymentId: 'pay-1', redirectUrl: 'https://x/y', status: 'PENDING' } });

			await client.createOrder(reqId, order, null, credential);

			const serialized = JSON.stringify(axios.post.mock.calls[0][2].metadata);
			expect(serialized).not.toContain(credential.SECRET_KEY);
			expect(serialized).not.toContain(credential.ACCESS_TOKEN);
		});
	});
});
