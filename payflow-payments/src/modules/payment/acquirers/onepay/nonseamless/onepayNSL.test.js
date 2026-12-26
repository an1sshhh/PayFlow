const crypto = require('crypto');

const { OnepayNonSeamlessClient } = require('./index.js');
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

const HASH_SECRET = '6D0870CDE5F24F34F3915FB0045120DB';

/**
 * Recomputes the OnePay vpc_SecureHash the same way the gateway does: sorted
 * non-empty vpc_-/user_-prefixed fields (excluding the hash fields),
 * HMAC-SHA256 keyed by the hex-decoded secret, uppercase hex.
 */
function computeHash(params, secret = HASH_SECRET) {
	const signable = Object.keys(params)
		.filter(
			(key) =>
				(key.startsWith('vpc_') || key.startsWith('user_')) &&
				key !== 'vpc_SecureHash' &&
				key !== 'vpc_SecureHashType' &&
				params[key] != null &&
				String(params[key]).length > 0
		)
		.sort()
		.map((key) => `${key}=${params[key]}`)
		.join('&');
	return crypto.createHmac('sha256', Buffer.from(secret, 'hex')).update(signable).digest('hex').toUpperCase();
}

describe('OnepayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-OP-NSL';
	const credential = {
		ACCESS_CODE: 'ACC123',
		MERCHANT_ID: 'ONEPAY_MID',
		HASH_SECRET,
		BASE_URL: 'https://mtf.onepay.vn',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'VND',
		amount: 100000,
		desc: 'Order desc',
		customer_ip: '203.0.113.7',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new OnepayNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the OnePay hosted page with a valid recomputed vpc_SecureHash', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.method).toBe('GET');
			expect(res.render_data.action_url).toContain('https://mtf.onepay.vn/onecomm-pay/vpc.op?');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: order.trans_id });

			// Recompute the hash from the redirect URL's own query params.
			const url = new URL(res.render_data.action_url);
			const params = Object.fromEntries(url.searchParams.entries());
			expect(params.vpc_Command).toBe('pay');
			expect(params.vpc_Merchant).toBe('ONEPAY_MID');
			expect(params.vpc_MerchTxnRef).toBe('TXN-1');
			expect(params.vpc_Currency).toBe('VND');
			expect(params.vpc_Amount).toBe(String(100000 * 100)); // VND ×100
			expect(params.vpc_ReturnURL).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(params.vpc_TicketNo).toBe('203.0.113.7');
			expect(params.vpc_SecureHash).toBe(computeHash(params));
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { ACCESS_CODE: '', MERCHANT_ID: '' });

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
		});
	});

	describe('statusCheck', () => {
		function signedCallback(fields) {
			const data = { ...fields };
			data.vpc_SecureHash = computeHash(data);
			return data;
		}

		it('returns success for vpc_TxnResponseCode 0 with a valid hash', async () => {
			const callbackdata = signedCallback({
				vpc_TxnResponseCode: '0',
				vpc_MerchTxnRef: 'TXN-1',
				vpc_TransactionNo: 'OP-999',
				vpc_Message: 'Approved',
			});
			const ord = { ...order, callbackdata };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('0');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('OP-999');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'OP-999' });
		});

		it('classifies a hash mismatch as OUR_END', async () => {
			const callbackdata = signedCallback({
				vpc_TxnResponseCode: '0',
				vpc_MerchTxnRef: 'TXN-1',
				vpc_TransactionNo: 'OP-999',
			});
			callbackdata.vpc_SecureHash = 'DEADBEEF';
			const ord = { ...order, callbackdata };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('HASH_MISMATCH');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('classifies vpc_TxnResponseCode 99 as a USER cancellation', async () => {
			const callbackdata = signedCallback({
				vpc_TxnResponseCode: '99',
				vpc_MerchTxnRef: 'TXN-1',
			});
			const ord = { ...order, callbackdata };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('99');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure when no callback data is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
		});
	});

	describe('webhook', () => {
		it('rejects a tampered vpc_SecureHash without touching the order', async () => {
			const res = await client.webhook(
				reqId,
				{ vpc_MerchTxnRef: 'TXN-1', vpc_TxnResponseCode: '0', vpc_SecureHash: 'DEADBEEF' },
				credential
			);

			expect(res.status).toBe(false);
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});

		it('captures the order on a verified success webhook', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });
			const data = { vpc_MerchTxnRef: 'TXN-1', vpc_TxnResponseCode: '0', vpc_TransactionNo: 'OP-999' };
			data.vpc_SecureHash = computeHash(data);

			const res = await client.webhook(reqId, data, credential);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'TXN-1' },
				{ status: 'CAPTURED', acquirer_transaction_id: 'OP-999' },
				{ new: true }
			);
		});
	});

	describe('refund', () => {
		it('sends a signed refund and succeeds on vpc_TxnResponseCode 0', async () => {
			axios.post.mockResolvedValueOnce({
				data: 'vpc_TxnResponseCode=0&vpc_TransactionNo=OP-1000&vpc_MerchTxnRef=TXN-1-R1234',
			});
			const ord = { ...order, acquirer_transaction_id: 'OP-999' };

			const res = await client.refund(reqId, ord, credential, 100000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('0');
			const [refundUrl, body, options] = axios.post.mock.calls[0];
			expect(refundUrl).toBe('https://mtf.onepay.vn/onecomm-pay/vpc.op');
			const sent = Object.fromEntries(new URLSearchParams(body).entries());
			expect(sent.vpc_Command).toBe('refund');
			expect(sent.vpc_TransNo).toBe('OP-999');
			expect(sent.vpc_SecureHash).toBe(computeHash(sent));
			expect(options.metadata.name).toBe('ONEPAY');
		});

		it('fails when the captured transaction number is missing', async () => {
			const res = await client.refund(reqId, order, credential, 100000);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NO_PAYMENT_ID');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
