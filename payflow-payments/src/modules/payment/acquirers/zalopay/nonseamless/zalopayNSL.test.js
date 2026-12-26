const crypto = require('crypto');

const { ZalopayNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

const FIXED_NOW = new Date(2026, 6, 8, 10, 30, 0).getTime(); // local 2026-07-08 → yyMMdd 260708

function hmac(input, key) {
	return crypto.createHmac('sha256', key).update(input).digest('hex');
}

describe('ZalopayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-ZP-NSL';
	const credential = {
		APP_ID: '2554',
		KEY1: 'sdngKKJmqEMzvh5QQcdD2A9XBSKUNaYn',
		KEY2: 'trMrHtvjo6myautxDUiAcYsVtaeQ8nhf',
		BASE_URL: 'https://sb-openapi.zalopay.vn',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'VND',
		amount: 50000,
		customer_email: 'jd@example.com',
		desc: 'Order desc',
		merchant_order_token: 'MORD-1',
	};
	const expectedAppTransId = '260708_TXN-1';

	beforeEach(() => {
		client = new ZalopayNonSeamlessClient();
		jest.clearAllMocks();
		jest.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
	});

	afterEach(() => {
		Date.now.mockRestore();
	});

	describe('createOrder', () => {
		it('redirects to order_url on return_code 1 and signs the exact pipe string with KEY1', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					return_code: 1,
					return_message: 'success',
					order_url: 'https://sb-openapi.zalopay.vn/pay/ZP-1',
					zp_trans_token: 'tok_1',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://sb-openapi.zalopay.vn/pay/ZP-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: expectedAppTransId });

			const [url, bodyStr] = axios.post.mock.calls[0];
			expect(url).toBe('https://sb-openapi.zalopay.vn/v2/create');
			const params = new URLSearchParams(bodyStr);
			expect(params.get('app_id')).toBe(credential.APP_ID);
			expect(params.get('app_trans_id')).toBe(expectedAppTransId);
			expect(params.get('app_user')).toBe('jd@example.com');
			expect(params.get('amount')).toBe('50000');
			expect(params.get('app_time')).toBe(String(FIXED_NOW));
			expect(params.get('item')).toBe('[]');
			expect(JSON.parse(params.get('embed_data'))).toEqual({
				redirecturl: `https://merchant.example.com/core/payment/response/${order._id}`,
			});
			expect(params.get('callback_url')).toBe('https://merchant.example.com/core/acquirer_webhook/zalopay');

			// mac must be HMAC-SHA256(KEY1) over the exact pipe-joined 7 fields.
			const macInput = [
				params.get('app_id'),
				params.get('app_trans_id'),
				params.get('app_user'),
				params.get('amount'),
				params.get('app_time'),
				params.get('embed_data'),
				params.get('item'),
			].join('|');
			expect(params.get('mac')).toBe(hmac(macInput, credential.KEY1));
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { APP_ID: '', KEY1: '' });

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

		it('classifies an acquirer rejection as ACQUIRER on a non-1 return_code', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					return_code: 2,
					return_message: 'Giao dịch thất bại',
					sub_return_code: -68,
					sub_return_message: 'Invalid amount',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '-68',
						message: 'Invalid amount',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		const ord = { ...order, temp_order_id: expectedAppTransId };

		it('returns success on return_code 1 and signs the query mac with KEY1', async () => {
			axios.post.mockResolvedValueOnce({
				data: { return_code: 1, return_message: 'success', zp_trans_id: 240101000000123 },
			});

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_ref).toBe(expectedAppTransId);
			expect(res.data.payment_id).toBe('240101000000123');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: '240101000000123' });

			const [url, bodyStr] = axios.post.mock.calls[0];
			expect(url).toBe('https://sb-openapi.zalopay.vn/v2/query');
			const params = new URLSearchParams(bodyStr);
			expect(params.get('mac')).toBe(
				hmac(`${credential.APP_ID}|${expectedAppTransId}|${credential.KEY1}`, credential.KEY1)
			);
		});

		it('classifies return_code 2 as an ACQUIRER failure', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					return_code: 2,
					return_message: 'Giao dịch thất bại',
					sub_return_code: -54,
					sub_return_message: 'Insufficient balance',
				},
			});

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('-54');
			expect(res.data.failure_message).toBe('Insufficient balance');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a cancellation message as USER', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					return_code: 2,
					return_message: 'failed',
					sub_return_code: -49,
					sub_return_message: 'User cancelled the payment',
				},
			});

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('-49');
		});

		it('returns OUR_END failure when no app_trans_id is recorded', async () => {
			const res = await client.statusCheck(reqId, { ...order, temp_order_id: '' }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		const callbackData = {
			app_trans_id: expectedAppTransId,
			zp_trans_id: 240101000000123,
			amount: 50000,
			app_id: 2554,
		};

		it('verifies a valid mac (KEY2 over the raw data string) and captures the order', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });
			const dataStr = JSON.stringify(callbackData);
			const body = { data: dataStr, mac: hmac(dataStr, credential.KEY2), type: 1 };

			const res = await client.webhook(reqId, body, credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN-1');
			expect(res.pay_id).toBe('240101000000123');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: expectedAppTransId },
				{ status: 'CAPTURED', acquirer_transaction_id: '240101000000123' },
				{ new: true }
			);
		});

		it('rejects a tampered mac without touching the order', async () => {
			const body = { data: JSON.stringify(callbackData), mac: 'deadbeef' };

			const res = await client.webhook(reqId, body, credential);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('MAC_MISMATCH');
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});
	});
});
