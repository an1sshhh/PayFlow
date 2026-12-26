const crypto = require('crypto');

const { SpaylaterSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('SpaylaterSeamlessClient', () => {
	let client;
	const reqId = 'REQ-SPL-SL';
	const credential = {
		PARTNER_ID: 'partner-123',
		MERCHANT_ID: 'merch-456',
		SECRET_KEY: 'super_secret_shopee_key',
		BASE_URL: 'https://open.test.shopeepay.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'SGD',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new SpaylaterSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the payment and returns the seamless envelope with redirect_url as action_url', async () => {
			axios.post.mockResolvedValueOnce({
				data: { redirect_url: 'https://open.test.shopeepay.com/pay/abc', transaction_id: 'sp-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toBe('');
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://open.test.shopeepay.com/pay/abc');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'TXN-1' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://open.test.shopeepay.com/v3/payment/pay');
			expect(payload.amount).toBe(49900);
			expect(payload.currency).toBe('SGD');
			expect(payload.partner_id).toBe('partner-123');
			expect(payload.merchant_ext_id).toBe('merch-456');
			expect(payload.reference_id).toBe('TXN-1');
			expect(payload.payment_method).toBe('spaylater');
			expect(config.metadata.type).toBe('SL');
			// Signed headers present; a real HMAC hex, never the raw secret.
			expect(config.headers['X-Timestamp']).toEqual(expect.any(String));
			expect(config.headers.Authorization).toMatch(/^Signature keyVersion=1, nonce=[a-f0-9]+, signature=[a-f0-9]{64}$/);
		});

		it('signature never exposes the secret key in headers or metadata', async () => {
			axios.post.mockResolvedValueOnce({ data: { redirect_url: 'https://open.test.shopeepay.com/pay/abc' } });

			await client.createOrder(reqId, order, null, credential);

			const [, , config] = axios.post.mock.calls[0];
			const serialised = JSON.stringify({ headers: config.headers, metadata: config.metadata });
			expect(serialised).not.toContain(credential.SECRET_KEY);
		});

		it('produces the documented HMAC signature over method|path|timestamp|body', async () => {
			axios.post.mockResolvedValueOnce({ data: { redirect_url: 'https://open.test.shopeepay.com/pay/abc' } });

			await client.createOrder(reqId, order, null, credential);

			const [, payload, config] = axios.post.mock.calls[0];
			const timestamp = config.headers['X-Timestamp'];
			const bodyString = JSON.stringify(payload);
			const expectedSig = crypto
				.createHmac('sha256', credential.SECRET_KEY)
				.update(`POST|/v3/payment/pay|${timestamp}|${bodyString}`)
				.digest('hex');
			expect(config.headers.Authorization).toContain(`signature=${expectedSig}`);
		});

		it('fails with OUR_END failure_reason and a RENDER error envelope when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { PARTNER_ID: '', SECRET_KEY: '' });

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

		it('classifies a ShopeePay error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 402');
			err.response = { status: 402, data: { error_code: 'PAYMENT_DECLINED', error_message: 'Declined' } };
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
						message: 'Declined',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a SUCCESS status and persists the transaction id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'SUCCESS', transaction_id: 'sp-9', reference_id: 'TXN-1' },
			});
			const ord = { ...order, temp_order_id: 'TXN-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_id).toBe('sp-9');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'sp-9' });
			const [url] = axios.post.mock.calls[0];
			expect(url).toBe('https://open.test.shopeepay.com/v3/payment/query');
		});

		it('classifies a FAILED status as an ACQUIRER decline', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'FAILED', error_code: 'INSUFFICIENT_LIMIT' } });
			const ord = { ...order, temp_order_id: 'TXN-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('INSUFFICIENT_LIMIT');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a cancel return marker to USER without calling ShopeePay', async () => {
			const ord = { ...order, callbackdata: { spaylater_status: 'cancel' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds via /v3/payment/refund with the converted amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'SUCCESS', refund_id: 'rf-1' } });
			const ord = { ...order, temp_order_id: 'TXN-1', acquirer_transaction_id: 'sp-9' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_INITIATED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('sp-9');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'SPAYLATER', 'SL');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://open.test.shopeepay.com/v3/payment/refund');
			expect(payload.amount).toBe(5000);
			expect(payload.reference_id).toBe('TXN-1');
			expect(payload.refund_reference_id).toMatch(/^TXN-1-R\d+$/);
		});

		it('fails when no reference id is available', async () => {
			const res = await client.refund(reqId, { ...order, trans_id: '', temp_order_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NO_PAYMENT_ID');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts a signed SUCCESS callback', async () => {
			const body = { status: 'SUCCESS', reference_id: 'TXN-1', transaction_id: 'sp-9' };
			const signature = crypto.createHmac('sha256', credential.SECRET_KEY).update(JSON.stringify(body)).digest('hex');

			const res = await client.webhook(reqId, { body, headers: { 'x-signature': signature } }, credential);

			expect(res.success).toBe(true);
			expect(res.verified).toBe(true);
			expect(res.data.payment_id).toBe('sp-9');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.acqName).toBe('SPAYLATER_SL');
		});

		it('rejects a callback with a bad signature and classifies OUR_END', async () => {
			const body = { status: 'SUCCESS', reference_id: 'TXN-1', transaction_id: 'sp-9' };

			const res = await client.webhook(reqId, { body, headers: { 'x-signature': 'deadbeef' } }, credential);

			expect(res.success).toBe(false);
			expect(res.verified).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
