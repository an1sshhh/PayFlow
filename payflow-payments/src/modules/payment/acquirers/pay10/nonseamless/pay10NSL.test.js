const crypto = require('crypto');

const { Pay10NonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const { viewTypes } = require('../../../types.js');

// Mock Order model (DB writes)
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));

// Mock config used by index.js (appUrl)
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));

describe('Pay10NonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PAY10-NSL';

	const credential = {
		MERCHANT_ID: 'P10MID123',
		KEY: 'pay10_aes_key_abc',
		SALT: 'pay10_salt_xyz',
		URL: 'https://test.pay10.example/hosted/checkout',
	};

	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'INR',
		amount: 499.0,
		merchant_order_token: 'MORD-1',
		billing_details: {
			name: 'John D',
			email: 'jd@example.com',
			phone: '9999999999',
			address: {
				line1: 'Street 1',
				line2: 'Area',
				city: 'Mumbai',
				country: 'IN',
			},
		},
		callbackdata: {},
	};

	/**
	 * Encrypts a response object the same way the client expects Pay10 to,
	 * optionally appending a valid checksum parameter over the signed portion.
	 */
	function buildEncResponse(plainObj, { withChecksum = false, tamperChecksum = false } = {}) {
		let plain = client._generateString(plainObj);
		if (withChecksum) {
			let checksum = client._checksum(plain, credential.SALT);
			if (tamperChecksum) {
				checksum = 'deadbeef';
			}
			plain = `${plain}&checksum=${checksum}`;
		}
		return client._encryptAES(plain, credential.KEY);
	}

	beforeEach(() => {
		client = new Pay10NonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns a post_form render with encData, checksum and merchantId when creds are present', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.type).toBe('POST_FORM');
			expect(res.render_data.view_name).toBe('post_form');
			expect(res.render_data.action_url).toBe(credential.URL);
			expect(res.render_data.method).toBe('POST');

			const fields = res.render_data.form_fields;
			expect(fields.merchantId).toBe(credential.MERCHANT_ID);
			expect(fields._id).toBe(order._id);
			expect(typeof fields.encData).toBe('string');
			expect(fields.encData.length).toBeGreaterThan(0);
			expect(typeof fields.checksum).toBe('string');

			// Recompute encryption + checksum independently and assert they match.
			const expectedPlain = client._generateString({
				merchantId: credential.MERCHANT_ID,
				txnId: order.trans_id,
				amount: '499.00',
				currency: order.curr_code,
				returnUrl: `https://merchant.example.com/core/payment/response/${order._id}`,
				custEmail: order.billing_details.email,
				custMobile: order.billing_details.phone,
			});
			const key = crypto.createHash('sha256').update(credential.KEY).digest();
			const cipher = crypto.createCipheriv('aes-256-cbc', key, Buffer.alloc(16, 0));
			let expectedEnc = cipher.update(expectedPlain, 'utf8', 'hex');
			expectedEnc += cipher.final('hex');
			expect(fields.encData).toBe(expectedEnc);

			const expectedChecksum = crypto.createHash('sha256').update(`${expectedPlain}|${credential.SALT}`).digest('hex');
			expect(fields.checksum).toBe(expectedChecksum);

			// Round-trip: the client must be able to decrypt its own payload.
			expect(client._decryptAES(fields.encData, credential.KEY)).toBe(expectedPlain);
		});

		it('fails with configuration error if required creds are missing and persists OUR_END failure_reason', async () => {
			const badCreds = { MERCHANT_ID: '', KEY: '', SALT: '', URL: '' };
			const res = await client.createOrder(reqId, order, null, badCreds);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/Pay10 configuration error/i);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						message: 'Missing required Pay10 credentials',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('fails when encryption returns null and persists OUR_END failure_reason', async () => {
			jest.spyOn(client, '_encryptAES').mockReturnValueOnce(null);

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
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
		it('decrypts encData and returns normalized success while updating acquirer_transaction_id', async () => {
			const plainObj = {
				status: 'SUCCESS',
				txnId: order.trans_id,
				pgTxnId: 'PG-123',
				respCode: '00',
				respMessage: 'Transaction successful',
			};
			const encData = buildEncResponse(plainObj);
			const ord = { ...order, callbackdata: { encData } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'PG-123' });

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'SUCCESS',
					payment_ref: order.trans_id,
					payment_id: 'PG-123',
				})
			);
			expect(res.data.raw_response).toBeDefined();
			// Success must never emit failure classification fields.
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('accepts a success response carrying a valid checksum', async () => {
			const plainObj = {
				status: 'SUCCESS',
				txnId: order.trans_id,
				pgTxnId: 'PG-124',
			};
			const encData = buildEncResponse(plainObj, { withChecksum: true });
			const ord = { ...order, callbackdata: { encData } };

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
		});

		it('rejects a response with a tampered checksum as OUR_END CHECKSUM_MISMATCH', async () => {
			const plainObj = {
				status: 'SUCCESS',
				txnId: order.trans_id,
				pgTxnId: 'PG-125',
			};
			const encData = buildEncResponse(plainObj, { withChecksum: true, tamperChecksum: true });
			const ord = { ...order, callbackdata: { encData } };

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('CHECKSUM_MISMATCH');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('returns FAILED with OUR_END failure fields when no encData present', async () => {
			const ord = { ...order, callbackdata: {} };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.message).toMatch(/No response data received/i);
			expect(res.data.payment_ref).toBe(order.trans_id);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(res.data.failure_message).toMatch(/No response data received/i);
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('catches decryption error and returns ERROR status with OUR_END failure fields', async () => {
			const ord = { ...order, callbackdata: { encData: 'zzzzzz' } };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.message).toBeTruthy();
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('classifies FAILED as ACQUIRER, keeps status_code untouched and backfills ISO 8583 message', async () => {
			const plainObj = {
				status: 'FAILED',
				txnId: order.trans_id,
				pgTxnId: 'PG-456',
				respCode: '51',
				respMessage: '',
			};
			const encData = buildEncResponse(plainObj);
			const ord = { ...order, callbackdata: { encData } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toMatch(/Insufficient funds/i);
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('prefers respMessage over ISO backfill for a FAILED with an acquirer message', async () => {
			const plainObj = {
				status: 'FAILED',
				txnId: order.trans_id,
				pgTxnId: 'PG-457',
				respCode: '05',
				respMessage: 'Transaction declined by issuing bank',
			};
			const encData = buildEncResponse(plainObj);
			const ord = { ...order, callbackdata: { encData } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('05');
			expect(res.data.failure_message).toBe('Transaction declined by issuing bank');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies CANCELLED as USER with a customer-cancellation message', async () => {
			const plainObj = {
				status: 'CANCELLED',
				txnId: order.trans_id,
				pgTxnId: 'PG-458',
			};
			const encData = buildEncResponse(plainObj);
			const ord = { ...order, callbackdata: { encData } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toMatch(/cancelled by customer/i);
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('detects 3DS/authentication failure and sets failure_step 3DS', async () => {
			const plainObj = {
				status: 'FAILED',
				txnId: order.trans_id,
				pgTxnId: 'PG-459',
				respMessage: '3D Secure authentication failed',
			};
			const encData = buildEncResponse(plainObj);
			const ord = { ...order, callbackdata: { encData } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('3D Secure authentication failed');
			expect(res.data.failure_step).toBe('3DS');
		});
	});

	describe('webhook', () => {
		it('verifies and classifies webhook payloads through statusCheck', async () => {
			const plainObj = {
				status: 'SUCCESS',
				txnId: order.trans_id,
				pgTxnId: 'PG-777',
			};
			const encData = buildEncResponse(plainObj);

			const res = await client.webhook(reqId, { _id: order._id, trans_id: order.trans_id, encData }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_id).toBe('PG-777');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'PG-777' });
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
