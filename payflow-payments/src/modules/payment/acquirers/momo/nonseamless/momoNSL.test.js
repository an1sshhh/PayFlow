const crypto = require('crypto');

const { MomoNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount),
}));

describe('MomoNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-MOMO-NSL';
	const credential = {
		PARTNER_CODE: 'MOMO_PARTNER',
		ACCESS_KEY: 'access_abc',
		SECRET_KEY: 'secret_xyz',
		BASE_URL: 'https://test-payment.momo.vn',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'VND',
		amount: 150000,
		desc: 'Order desc',
		ord_title: 'Order title',
		acquirer_transaction_id: '',
	};

	beforeEach(() => {
		client = new MomoNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to payUrl on resultCode 0 and signs the exact alphabetical raw string', async () => {
			axios.post.mockResolvedValueOnce({
				data: { resultCode: 0, payUrl: 'https://test-payment.momo.vn/pay/TXN-1', message: 'Success' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://test-payment.momo.vn/pay/TXN-1');
			expect(res.render_data.method).toBe('GET');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'TXN-1' });

			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://test-payment.momo.vn/v2/gateway/api/create');
			expect(payload).toMatchObject({
				partnerCode: 'MOMO_PARTNER',
				requestId: 'TXN-1',
				amount: 150000, // integer VND — NO ×100
				orderId: 'TXN-1',
				orderInfo: 'Order desc',
				redirectUrl: 'https://merchant.example.com/core/payment/response/OID-1',
				ipnUrl: 'https://merchant.example.com/core/acquirer_webhook/momo',
				requestType: 'captureWallet',
				extraData: '',
				lang: 'vi',
			});

			// Signature must be HMAC-SHA256 over the exact alphabetical raw string.
			const rawSignature =
				'accessKey=access_abc&amount=150000&extraData=' +
				'&ipnUrl=https://merchant.example.com/core/acquirer_webhook/momo' +
				'&orderId=TXN-1&orderInfo=Order desc' +
				'&partnerCode=MOMO_PARTNER' +
				'&redirectUrl=https://merchant.example.com/core/payment/response/OID-1' +
				'&requestId=TXN-1&requestType=captureWallet';
			const expectedSignature = crypto.createHmac('sha256', credential.SECRET_KEY).update(rawSignature).digest('hex');
			expect(payload.signature).toBe(expectedSignature);
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { PARTNER_CODE: '', ACCESS_KEY: '', SECRET_KEY: '' });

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

		it('classifies a non-zero resultCode as ACQUIRER on create rejection', async () => {
			axios.post.mockResolvedValueOnce({ data: { resultCode: 41, message: 'Duplicated orderId' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '41',
						message: 'Duplicated orderId',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success on resultCode 0 and records the MoMo transId', async () => {
			axios.post.mockResolvedValueOnce({
				data: { resultCode: 0, orderId: 'TXN-1', transId: 987654321, message: 'Success' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe(0);
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('987654321');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: '987654321' });

			// Query signature over the exact alphabetical raw string.
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://test-payment.momo.vn/v2/gateway/api/query');
			const rawSignature = 'accessKey=access_abc&orderId=TXN-1&partnerCode=MOMO_PARTNER&requestId=TXN-1';
			const expectedSignature = crypto.createHmac('sha256', credential.SECRET_KEY).update(rawSignature).digest('hex');
			expect(payload.signature).toBe(expectedSignature);
		});

		it('classifies a non-zero resultCode as ACQUIRER with MoMo code and message', async () => {
			axios.post.mockResolvedValueOnce({
				data: { resultCode: 1005, orderId: 'TXN-1', message: 'Transaction expired' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('1005');
			expect(res.data.failure_message).toBe('Transaction expired');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a 1006 user decline as USER', async () => {
			axios.post.mockResolvedValueOnce({
				data: { resultCode: 1006, orderId: 'TXN-1', message: 'Transaction denied by user' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('1006');
		});
	});

	describe('webhook', () => {
		const ipnBody = {
			partnerCode: 'MOMO_PARTNER',
			orderId: 'TXN-1',
			requestId: 'TXN-1',
			amount: 150000,
			orderInfo: 'Order desc',
			orderType: 'momo_wallet',
			transId: 987654321,
			resultCode: 0,
			message: 'Success',
			payType: 'qr',
			responseTime: 1751900000000,
			extraData: '',
		};

		const signIpn = (data) => {
			const rawSignature =
				`accessKey=${credential.ACCESS_KEY}&amount=${data.amount}&extraData=${data.extraData}` +
				`&message=${data.message}&orderId=${data.orderId}&orderInfo=${data.orderInfo}` +
				`&orderType=${data.orderType}&partnerCode=${data.partnerCode}&payType=${data.payType}` +
				`&requestId=${data.requestId}&responseTime=${data.responseTime}` +
				`&resultCode=${data.resultCode}&transId=${data.transId}`;
			return crypto.createHmac('sha256', credential.SECRET_KEY).update(rawSignature).digest('hex');
		};

		it('verifies a valid IPN signature', async () => {
			const data = { ...ipnBody, signature: signIpn(ipnBody) };

			const res = await client.webhook(reqId, data, credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe(0);
			expect(res.data.payment_id).toBe('987654321');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a verified failed IPN acquirer-wise', async () => {
			const failedBody = { ...ipnBody, resultCode: 1006, message: 'Transaction denied by user' };
			const data = { ...failedBody, signature: signIpn(failedBody) };

			const res = await client.webhook(reqId, data, credential);

			expect(res.verified).toBe(true);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('1006');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects a tampered signature as OUR_END', async () => {
			const data = { ...ipnBody, amount: 999999, signature: signIpn(ipnBody) };

			const res = await client.webhook(reqId, data, credential);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('SIGNATURE_MISMATCH');
		});
	});
});
