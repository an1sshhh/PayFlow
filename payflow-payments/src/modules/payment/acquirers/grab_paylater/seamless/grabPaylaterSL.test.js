const crypto = require('crypto');

const { GrabPaylaterSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('GrabPaylaterSeamlessClient', () => {
	let client;
	const reqId = 'REQ-GRAB-SL';
	const credential = {
		PARTNER_SECRET: 'super_secret_partner_key',
		ACCESS_TOKEN: 'grab_access_token_value',
		BASE_URL: 'https://partner-gateway.stg-myteksi.com',
		MERCHANT_ID: 'MID-GRAB-1',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'SGD',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com', country: 'SG' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new GrabPaylaterSeamlessClient();
		jest.clearAllMocks();
	});

	// Asserts the partner secret / access token never leak into the request
	// metadata that the logger receives.
	const assertNoSecretInConfig = (config) => {
		const serialized = JSON.stringify(config.metadata || {});
		expect(serialized).not.toContain(credential.PARTNER_SECRET);
		expect(serialized).not.toContain(credential.ACCESS_TOKEN);
	};

	describe('createOrder', () => {
		it('inits the charge and returns the Grab checkout url via the seamless envelope with a minor-unit amount', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					request: 'signed-request-blob',
					transactionID: 'grab-txn-1',
					checkoutURL: 'https://pay.grab.com/checkout/abc',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			// Seamless success envelope (mirrors the shipped seamless clients).
			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toBe('');
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://pay.grab.com/checkout/abc');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'grab-txn-1' });

			const [chargeUrl, chargePayload, chargeConfig] = axios.post.mock.calls[0];
			expect(chargeUrl).toBe('https://partner-gateway.stg-myteksi.com/grabpay/partner/v2/charge/init');
			// Minor units — 499.00 * 100. TODO(go-live): zero-decimal currencies differ.
			expect(chargePayload.amount).toBe(49900);
			expect(chargePayload.currency).toBe('SGD');
			expect(chargePayload.partnerTxID).toBe('TXN-1');
			// OAuth bearer + HMAC signature headers are present.
			expect(chargeConfig.headers.Authorization).toBe(`Bearer ${credential.ACCESS_TOKEN}`);
			expect(typeof chargeConfig.headers['X-GID-AUX-POP']).toBe('string');
			expect(chargeConfig.headers['X-GID-AUX-POP'].length).toBeGreaterThan(0);
			expect(chargeConfig.metadata.type).toBe('SL');
			// The HMAC secret must never appear in the logged metadata.
			assertNoSecretInConfig(chargeConfig);
			expect(JSON.stringify(chargeConfig.headers)).not.toContain(credential.PARTNER_SECRET);
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { PARTNER_SECRET: '', ACCESS_TOKEN: '' });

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

		it('classifies a Grab error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 402');
			err.response = { status: 402, data: { error_code: 'CHARGE_DECLINED', error_message: 'Charge declined' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'CHARGE_DECLINED',
						message: 'Charge declined',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a settled charge and persists the acquirer transaction id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'settled', txID: 'grab-txn-1', partnerTxID: 'TXN-1' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('settled');
			expect(res.data.payment_id).toBe('grab-txn-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'grab-txn-1' });

			const [statusUrl, statusConfig] = axios.get.mock.calls[0];
			expect(statusUrl).toBe('https://partner-gateway.stg-myteksi.com/grabpay/partner/v2/charge/TXN-1/status');
			expect(statusConfig.headers.Authorization).toBe(`Bearer ${credential.ACCESS_TOKEN}`);
			expect(statusConfig.metadata.type).toBe('SL');
			assertNoSecretInConfig(statusConfig);
		});

		it('classifies a failed charge as an ACQUIRER decline', async () => {
			axios.get.mockResolvedValueOnce({ data: { status: 'failed', txID: 'grab-txn-2' } });

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('failed');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('maps a customer cancel return to USER without calling Grab', async () => {
			const ord = { ...order, callbackdata: { grab_status: 'cancel' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds via the refund endpoint with the converted amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { refundTxID: 'grab-rf-1' } });
			const ord = { ...order, acquirer_transaction_id: 'grab-txn-1' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('grab-rf-1');
			expect(res.payment_id).toBe('grab-txn-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'GRABPAYLATER', 'SL');

			const [refundUrl, refundPayload, refundConfig] = axios.post.mock.calls[0];
			expect(refundUrl).toBe('https://partner-gateway.stg-myteksi.com/grabpay/partner/v2/refund');
			expect(refundPayload).toMatchObject({ partnerTxID: 'TXN-1', txID: 'grab-txn-1', amount: 5000 });
			expect(refundConfig.metadata.type).toBe('SL');
			assertNoSecretInConfig(refundConfig);
		});

		it('fails when no Grab transaction id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Grab transaction id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts a settled charge notification', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { type: 'settled', txID: 'grab-txn-1', partnerTxID: 'TXN-1' }, query: {}, headers: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('grab-txn-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a failed webhook as ACQUIRER with the WEBHOOK step', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { type: 'failed', txID: 'grab-txn-2' }, query: {}, headers: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects a webhook whose HMAC signature does not match (OUR_END)', async () => {
			const body = { type: 'settled', txID: 'grab-txn-1' };
			const res = await client.webhook(
				reqId,
				{ body, query: {}, headers: { 'x-gid-aux-pop': 'tampered-signature' } },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('accepts a webhook whose HMAC signature matches', async () => {
			const body = { type: 'settled', txID: 'grab-txn-1' };
			const signature = crypto
				.createHmac('sha256', credential.PARTNER_SECRET)
				.update(JSON.stringify(body), 'utf8')
				.digest('base64');

			const res = await client.webhook(reqId, { body, query: {}, headers: { 'x-gid-aux-pop': signature } }, credential);

			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBeUndefined();
		});
	});
});
