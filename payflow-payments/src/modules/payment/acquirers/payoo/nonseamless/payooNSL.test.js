const crypto = require('crypto');

const { PayooNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const { viewTypes } = require('../../../types.js');

// Mock Order model (DB writes)
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOneAndUpdate: jest.fn(),
}));

// Mock config used by index.js (appUrl)
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));

describe('PayooNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PAYOO-NSL';

	const credential = {
		SHOP_ID: 'SHOP123',
		SECRET_KEY: 'payoo_secret_key_abc',
		CHECKSUM_KEY: 'payoo_checksum_key_xyz',
		API_USERNAME: 'api_user_1',
	};

	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'VND',
		amount: 150000.4,
		merchant_order_token: 'MORD-1',
		desc: 'Order description',
		ord_title: 'Order title',
		callbackdata: {},
	};

	/**
	 * Recomputes the HMAC-SHA512 checksum exactly as the client is expected to,
	 * so the tests independently verify the signing scheme.
	 */
	function hmacSha512(data, key) {
		return crypto.createHmac('sha512', key).update(data, 'utf8').digest('hex');
	}

	/**
	 * Builds a signed encrypted callback ({ data, checksum }) for a given
	 * decrypted Payoo response object.
	 */
	function buildCallback(statusResp) {
		const data = client._encryptAES(JSON.stringify(statusResp), credential.SECRET_KEY);
		return { data, checksum: hmacSha512(data, credential.CHECKSUM_KEY) };
	}

	beforeEach(() => {
		client = new PayooNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns a signed POST_FORM render whose data round-trips and whose checksum recomputes', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.type).toBe('POST_FORM');
			expect(res.render_data.view_name).toBe('post_form');
			expect(res.render_data.action_url).toBe('https://newsandbox.payoo.com.vn/paynow');
			expect(res.render_data.method).toBe('POST');

			const fields = res.render_data.form_fields;
			expect(fields.session).toBe(credential.API_USERNAME);
			expect(typeof fields.data).toBe('string');
			expect(fields.data.length).toBeGreaterThan(0);

			// Independently recompute the checksum over the encrypted data.
			expect(fields.checksum).toBe(hmacSha512(fields.data, credential.CHECKSUM_KEY));

			// Round-trip: decrypt the posted data and verify the order payload.
			const payload = JSON.parse(client._decryptAES(fields.data, credential.SECRET_KEY));
			expect(payload).toEqual(
				expect.objectContaining({
					shop_id: credential.SHOP_ID,
					shop_title: order.ord_title,
					order_no: order.trans_id,
					amount: 150000, // VND integer — rounded
					order_description: order.desc,
					notify_url: 'https://merchant.example.com/core/acquirer_webhook/payoo',
					return_url: `https://merchant.example.com/core/payment/response/${order._id}`,
				})
			);

			// temp_order_id is saved so the notify webhook can locate the order.
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: order.trans_id });
		});

		it('uses credential.URL as the base when provided', async () => {
			const res = await client.createOrder(reqId, order, null, {
				...credential,
				URL: 'https://newpg.payoo.com.vn',
			});
			expect(res.success).toBe(true);
			expect(res.render_data.action_url).toBe('https://newpg.payoo.com.vn/paynow');
		});

		it('fails with configuration error if required creds are missing and persists OUR_END failure_reason', async () => {
			const badCreds = { SHOP_ID: '', SECRET_KEY: '', CHECKSUM_KEY: '', API_USERNAME: '' };
			const res = await client.createOrder(reqId, order, null, badCreds);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/Payoo configuration error/i);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						message: 'Missing required Payoo credentials',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('fails when encryption returns null and persists OUR_END failure_reason', async () => {
			jest.spyOn(client, '_encryptAES').mockReturnValueOnce(null);

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/Payment processing error/i);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'ENCRYPTION_FAILED',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('does not break the failure response if the failure_reason DB write throws', async () => {
			jest.spyOn(client, '_encryptAES').mockReturnValueOnce(null);
			Order.updateOne.mockRejectedValueOnce(new Error('db down'));

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.render_data.errormsg).toMatch(/Payment processing error/i);
		});
	});

	describe('statusCheck', () => {
		it('verifies checksum, decrypts and returns success while updating acquirer_transaction_id', async () => {
			const statusResp = {
				status: '1',
				order_no: order.trans_id,
				payment_id: 'PAYOO-123',
				message: 'Payment successful',
			};
			const ord = { ...order, callbackdata: buildCallback(statusResp) };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'PAYOO-123' });

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: '1',
					payment_ref: order.trans_id,
					payment_id: 'PAYOO-123',
				})
			);
			expect(res.data.raw_response).toBeDefined();
			// Success must never emit failure classification fields.
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('returns FAILED with OUR_END failure fields when no callback data is present', async () => {
			const ord = { ...order, callbackdata: {} };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.message).toMatch(/No response data received/i);
			expect(res.data.payment_ref).toBe(order.trans_id);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('returns FAILED with OUR_END CHECKSUM_MISMATCH when the checksum does not verify', async () => {
			const callback = buildCallback({ status: '1', order_no: order.trans_id });
			const ord = { ...order, callbackdata: { data: callback.data, checksum: 'deadbeef' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.message).toMatch(/Checksum verification failed/i);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('CHECKSUM_MISMATCH');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
			// A tampered payload must never be decrypted into a success.
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('classifies a declined payment as ACQUIRER with the acquirer message, keeping status_code untouched', async () => {
			const statusResp = {
				status: '-1',
				order_no: order.trans_id,
				payment_id: 'PAYOO-456',
				error_code: 'PO-051',
				message: 'Insufficient balance',
			};
			const ord = { ...order, callbackdata: buildCallback(statusResp) };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('-1');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('PO-051');
			expect(res.data.failure_message).toBe('Insufficient balance');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies customer cancellation as USER', async () => {
			const statusResp = {
				status: 'cancelled',
				order_no: order.trans_id,
			};
			const ord = { ...order, callbackdata: buildCallback(statusResp) };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toMatch(/cancelled by customer/i);
		});

		it('never emits failure fields for a pending status', async () => {
			const statusResp = { status: '0', order_no: order.trans_id };
			const ord = { ...order, callbackdata: buildCallback(statusResp) };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('0');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('catches decryption errors and returns ERROR status with OUR_END failure fields', async () => {
			const garbage = Buffer.from('garbage-not-a-valid-ciphertext-block!!').toString('base64');
			const ord = {
				...order,
				callbackdata: { data: garbage, checksum: hmacSha512(garbage, credential.CHECKSUM_KEY) },
			};

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.message).toBeTruthy();
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});
	});

	describe('webhook', () => {
		it('verifies checksum, maps success to CAPTURED and updates the order via temp_order_id', async () => {
			const statusResp = { status: '1', order_no: order.trans_id, payment_id: 'PAYOO-789' };
			const webhookData = buildCallback(statusResp);
			Order.findOneAndUpdate.mockResolvedValueOnce({ ...order, trans_id: order.trans_id });

			const res = await client.webhook(webhookData, credential);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: order.trans_id },
				{ status: 'CAPTURED', acquirer_transaction_id: 'PAYOO-789' },
				{ new: true }
			);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.pay_id).toBe('PAYOO-789');
			expect(res.acqName).toBe('PAYOO_NSL');
		});

		it('maps a failed payment to FAIL and persists a classified failure_reason', async () => {
			const statusResp = {
				status: '-1',
				order_no: order.trans_id,
				error_code: 'PO-051',
				message: 'Insufficient balance',
			};
			const webhookData = buildCallback(statusResp);
			Order.findOneAndUpdate.mockResolvedValueOnce({ ...order });

			const res = await client.webhook(webhookData, credential);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: order.trans_id },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'PO-051',
						message: 'Insufficient balance',
						step: 'WEBHOOK',
					}),
				}),
				{ new: true }
			);
		});

		it('rejects a webhook whose checksum does not verify without touching the order', async () => {
			const { data } = buildCallback({ status: '1', order_no: order.trans_id });
			const res = await client.webhook({ data, checksum: 'deadbeef' }, credential);

			expect(res.status).toBe(false);
			expect(res.message).toMatch(/checksum verification failed/i);
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('returns REFUND_NOT_SUPPORTED', async () => {
			const res = await client.refund(reqId, order, credential, 100);
			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NOT_SUPPORTED');
			expect(res.message).toMatch(/Refund not implemented/i);
		});
	});
});
