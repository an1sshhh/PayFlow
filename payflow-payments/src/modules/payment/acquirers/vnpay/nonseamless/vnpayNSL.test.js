const crypto = require('crypto');

const { VnpayNonSeamlessClient } = require('./index.js');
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

/** Mirrors the client's VNPay encoder (encodeURIComponent, spaces as '+'). */
function vnpEncode(value) {
	return encodeURIComponent(String(value)).replace(/%20/g, '+');
}

/** Builds the ASC-sorted signed querystring exactly like VNPay's reference. */
function signParams(params, secret) {
	const query = Object.keys(params)
		.filter((key) => params[key] !== undefined && params[key] !== null && params[key] !== '')
		.sort()
		.map((key) => `${vnpEncode(key)}=${vnpEncode(params[key])}`)
		.join('&');
	return { query, hash: crypto.createHmac('sha512', secret).update(Buffer.from(query, 'utf-8')).digest('hex') };
}

/** Builds a signed VNPay return/IPN payload for the given vnp_* params. */
function signedCallback(params, secret) {
	const { hash } = signParams(params, secret);
	return { ...params, vnp_SecureHash: hash };
}

describe('VnpayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-VNP-NSL';
	const credential = {
		TMN_CODE: 'TMN123',
		HASH_SECRET: 'secret_abc',
		BASE_URL: 'https://sandbox.vnpayment.vn',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'VND',
		amount: 150000,
		desc: 'Order desc',
		customer_ip: '10.0.0.1',
		created_at: new Date('2026-07-01T05:00:00Z'),
		callbackdata: {},
	};

	beforeEach(() => {
		client = new VnpayNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to vpcpay.html with a valid recomputed vnp_SecureHash', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.method).toBe('GET');
			expect(res.render_data.action_url).toContain('https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: order.trans_id });

			// Recompute the hash from the redirect URL and verify it matches.
			const url = new URL(res.render_data.action_url);
			const sentHash = url.searchParams.get('vnp_SecureHash');
			const params = {};
			url.searchParams.forEach((value, key) => {
				if (key !== 'vnp_SecureHash') {
					params[key] = value;
				}
			});
			const { hash: expectedHash } = signParams(params, credential.HASH_SECRET);
			expect(sentHash).toBe(expectedHash);

			// Core VNPay params: VND x100 integer amount, txn ref, return URL.
			expect(params.vnp_Version).toBe('2.1.0');
			expect(params.vnp_Command).toBe('pay');
			expect(params.vnp_TmnCode).toBe('TMN123');
			expect(params.vnp_Amount).toBe(String(order.amount * 100));
			expect(params.vnp_CurrCode).toBe('VND');
			expect(params.vnp_TxnRef).toBe(order.trans_id);
			expect(params.vnp_ReturnUrl).toBe(`https://merchant.example.com/core/payment/response/${order._id}`);
			expect(params.vnp_IpAddr).toBe('10.0.0.1');
			expect(params.vnp_CreateDate).toMatch(/^\d{14}$/);
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { TMN_CODE: '', HASH_SECRET: '' });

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
		it('returns success for a verified 00/00 callback and records the transaction no', async () => {
			const callbackdata = signedCallback(
				{
					vnp_Amount: '15000000',
					vnp_ResponseCode: '00',
					vnp_TmnCode: 'TMN123',
					vnp_TransactionNo: 'VNP-777',
					vnp_TransactionStatus: '00',
					vnp_TxnRef: 'TXN-1',
				},
				credential.HASH_SECRET
			);
			const ord = { ...order, callbackdata };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('00');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('VNP-777');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'VNP-777' });
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies a hash mismatch as OUR_END and does not trust the payload', async () => {
			const callbackdata = signedCallback(
				{
					vnp_ResponseCode: '00',
					vnp_TransactionStatus: '00',
					vnp_TxnRef: 'TXN-1',
				},
				credential.HASH_SECRET
			);
			// Tamper after signing.
			callbackdata.vnp_ResponseCode = '24';
			const ord = { ...order, callbackdata };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('HASH_MISMATCH');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('HASH_MISMATCH');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('classifies vnp_ResponseCode 24 as a USER cancellation', async () => {
			const callbackdata = signedCallback(
				{
					vnp_ResponseCode: '24',
					vnp_TmnCode: 'TMN123',
					vnp_TransactionStatus: '02',
					vnp_TxnRef: 'TXN-1',
				},
				credential.HASH_SECRET
			);
			const ord = { ...order, callbackdata };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('24');
			expect(res.data.failure_message).toBe('Transaction cancelled by customer');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies other failure codes as ACQUIRER with the code as failure_code', async () => {
			const callbackdata = signedCallback(
				{
					vnp_ResponseCode: '51',
					vnp_TransactionStatus: '02',
					vnp_TxnRef: 'TXN-1',
				},
				credential.HASH_SECRET
			);
			const ord = { ...order, callbackdata };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
		});

		it('falls back to the querydr API when no signed callback is present', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					vnp_ResponseCode: '00',
					vnp_TransactionStatus: '00',
					vnp_TransactionNo: 'VNP-888',
					vnp_TxnRef: 'TXN-1',
				},
			});
			const ord = { ...order, callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('VNP-888');
			expect(axios.post).toHaveBeenCalledWith(
				'https://sandbox.vnpayment.vn/merchant_webapi/api/transaction',
				expect.objectContaining({ vnp_Command: 'querydr', vnp_TxnRef: 'TXN-1', vnp_SecureHash: expect.any(String) }),
				expect.any(Object)
			);
		});
	});

	describe('webhook', () => {
		it('verifies a valid IPN and maps 00/00 to CAPTURED', async () => {
			const data = signedCallback(
				{
					vnp_ResponseCode: '00',
					vnp_TransactionNo: 'VNP-999',
					vnp_TransactionStatus: '00',
					vnp_TxnRef: 'TXN-1',
				},
				credential.HASH_SECRET
			);
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-1', trans_id: 'TXN-1' });

			const res = await client.webhook(reqId, data, credential);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN-1');
			expect(res.ipn_response).toEqual({ RspCode: '00', Message: 'Confirm Success' });
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'TXN-1' },
				expect.objectContaining({ status: 'CAPTURED', acquirer_transaction_id: 'VNP-999' }),
				{ new: true }
			);
		});

		it('rejects a tampered IPN with RspCode 97 and never touches the order', async () => {
			const res = await client.webhook(
				reqId,
				{ vnp_ResponseCode: '00', vnp_TransactionStatus: '00', vnp_TxnRef: 'TXN-1', vnp_SecureHash: 'deadbeef' },
				credential
			);

			expect(res.status).toBe(false);
			expect(res.ipn_response).toEqual({ RspCode: '97', Message: 'Invalid Checksum' });
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});

		it('persists a classified failure_reason on a failed IPN', async () => {
			const data = signedCallback(
				{
					vnp_ResponseCode: '13',
					vnp_TransactionStatus: '02',
					vnp_TxnRef: 'TXN-1',
				},
				credential.HASH_SECRET
			);
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-1', trans_id: 'TXN-1' });

			const res = await client.webhook(reqId, data, credential);

			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'TXN-1' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: '13', step: '3DS' }),
				}),
				{ new: true }
			);
		});
	});
});
