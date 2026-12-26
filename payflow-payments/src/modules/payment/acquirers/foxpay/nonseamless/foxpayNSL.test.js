const crypto = require('crypto');

const { FoxpayNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amt) => amt) }));

// Recomputes the client's assumed HMAC-SHA256 signature (sorted key=value&...
// excluding `signature`, keyed by SECRET_KEY) so tests verify against the same
// canonicalisation the client uses.
function signPayload(data, secretKey) {
	const signString = Object.keys(data)
		.filter((key) => key !== 'signature' && data[key] !== undefined && data[key] !== null)
		.sort()
		.map((key) => `${key}=${data[key]}`)
		.join('&');
	return crypto.createHmac('sha256', secretKey).update(signString).digest('hex');
}

describe('FoxpayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-FOX-NSL';
	const credential = {
		MERCHANT_ID: 'FOX-MID-1',
		SECRET_KEY: 'fox_secret_key',
		BASE_URL: 'https://sandbox.foxpay.vn',
	};
	const order = {
		_id: 'OID-FOX-1',
		trans_id: 'TXN-FOX-1',
		curr_code: 'VND',
		amount: 150000,
		merchant_order_token: 'MORD-FOX-1',
		ord_title: 'Order title',
		desc: 'FoxPay order',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new FoxpayNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('signs the request and redirects to payment_url on code 0', async () => {
			axios.post.mockResolvedValueOnce({
				data: { code: 0, payment_url: 'https://sandbox.foxpay.vn/pay/abc123' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://sandbox.foxpay.vn/pay/abc123');
			expect(res.acquirer_type).toBe('FOXPAY_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: order.trans_id });

			// The posted payload carries integer VND and a recomputable signature.
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.foxpay.vn/api/payment/create');
			expect(payload.amount).toBe(150000);
			expect(Number.isInteger(payload.amount)).toBe(true);
			expect(payload.currency).toBe('VND');
			expect(payload.return_url).toBe(`https://merchant.example.com/core/payment/response/${order._id}`);
			expect(payload.notify_url).toBe('https://merchant.example.com/core/acquirer_webhook/foxpay');
			expect(payload.signature).toBe(signPayload(payload, credential.SECRET_KEY));
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { MERCHANT_ID: '', SECRET_KEY: '' });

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
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies an acquirer rejection as ACQUIRER on a non-zero code', async () => {
			axios.post.mockResolvedValueOnce({ data: { code: 1001, message: 'Invalid merchant' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', step: 'CREATE_ORDER' }) }
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a signed success callback and records the transaction id', async () => {
			const callback = {
				order_id: order.trans_id,
				transaction_id: 'FOX-PAY-1',
				code: '0',
				status: 'success',
			};
			callback.signature = signPayload(callback, credential.SECRET_KEY);
			const ord = { ...order, callbackdata: callback };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('0');
			expect(res.data.payment_id).toBe('FOX-PAY-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'FOX-PAY-1' });
		});

		it('classifies a signature mismatch as OUR_END', async () => {
			const callback = {
				order_id: order.trans_id,
				transaction_id: 'FOX-PAY-2',
				code: '0',
				status: 'success',
				signature: 'deadbeef',
			};
			const ord = { ...order, callbackdata: callback };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('SIGNATURE_MISMATCH');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('classifies a signed failed callback as ACQUIRER', async () => {
			const callback = {
				order_id: order.trans_id,
				transaction_id: 'FOX-PAY-3',
				code: '1005',
				status: 'failed',
				message: 'Insufficient balance',
			};
			callback.signature = signPayload(callback, credential.SECRET_KEY);
			const ord = { ...order, callbackdata: callback };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('1005');
			expect(res.data.failure_message).toBe('Insufficient balance');
		});

		it('classifies a signed cancelled callback as USER', async () => {
			const callback = {
				order_id: order.trans_id,
				code: '1006',
				status: 'cancelled',
			};
			callback.signature = signPayload(callback, credential.SECRET_KEY);
			const ord = { ...order, callbackdata: callback };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
		});

		it('returns OUR_END failure when no callback data is present', async () => {
			const ord = { ...order, callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
		});
	});

	describe('webhook', () => {
		it('verifies a valid signature, maps success, and updates the order by temp_order_id', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: order.trans_id });
			const data = { order_id: order.trans_id, transaction_id: 'FOX-PAY-9', code: '0', status: 'success' };
			data.signature = signPayload(data, credential.SECRET_KEY);

			const res = await client.webhook(data, credential);

			expect(res.status).toBe(true);
			expect(res.verified).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe(order.trans_id);
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: order.trans_id },
				expect.objectContaining({ status: 'CAPTURED', acquirer_transaction_id: 'FOX-PAY-9' }),
				{ new: true }
			);
		});

		it('rejects a tampered signature without touching the order', async () => {
			const data = { order_id: order.trans_id, code: '0', status: 'success', signature: 'deadbeef' };

			const res = await client.webhook(data, credential);

			expect(res.status).toBe(false);
			expect(res.verified).toBe(false);
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});

		it('persists a classified failure_reason on a failed notification', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: order.trans_id });
			const data = { order_id: order.trans_id, code: '1005', status: 'failed', message: 'Card declined' };
			data.signature = signPayload(data, credential.SECRET_KEY);

			const res = await client.webhook(data, credential);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: order.trans_id },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: '1005', step: 'WEBHOOK' }),
				}),
				{ new: true }
			);
		});
	});
});
