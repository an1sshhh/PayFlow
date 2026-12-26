const crypto = require('crypto');

const { VtcpayNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOneAndUpdate: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

// Reference implementation of the assumed VTC Pay signature: HMAC-SHA256 (hex)
// over the sorted `key=value` pairs joined with '&', excluding `signature`.
function signVtcpay(params, secretKey) {
	const signString = Object.keys(params)
		.filter((key) => key !== 'signature')
		.sort()
		.map((key) => `${key}=${params[key]}`)
		.join('&');
	return crypto.createHmac('sha256', secretKey).update(signString).digest('hex');
}

describe('VtcpayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-VTC-NSL';
	const credential = {
		WEBSITE_ID: 'WID-1',
		RECEIVER_ACCOUNT: 'merchant@vtcpay.vn',
		SECRET_KEY: 'secret_123',
		BASE_URL: 'https://sandbox.vtcpay.vn',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'VND',
		amount: 150000,
		merchant_order_token: 'MORD-1',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new VtcpayNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the signed VTC Pay hosted-page URL', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.method).toBe('GET');
			expect(res.render_data.action_url.startsWith('https://sandbox.vtcpay.vn/pay?')).toBe(true);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: order.trans_id });

			// Recompute the signature from the redirect URL params and verify it.
			const url = new URL(res.render_data.action_url);
			const params = Object.fromEntries(url.searchParams.entries());
			const signature = params.signature;
			delete params.signature;
			expect(signature).toBe(signVtcpay(params, credential.SECRET_KEY));
			expect(params.website_id).toBe(credential.WEBSITE_ID);
			expect(params.receiver_account).toBe(credential.RECEIVER_ACCOUNT);
			expect(params.reference_number).toBe(order.trans_id);
			expect(params.amount).toBe('150000');
			expect(params.currency).toBe('VND');
			expect(params.url_return).toBe(`https://merchant.example.com/core/payment/response/${order._id}`);
			expect(params.url_notify).toBe('https://merchant.example.com/core/acquirer_webhook/vtcpay');
		});

		it('rounds the amount to an integer VND value', async () => {
			const res = await client.createOrder(reqId, { ...order, amount: 150000.4 }, null, credential);

			const url = new URL(res.render_data.action_url);
			expect(url.searchParams.get('amount')).toBe('150000');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { WEBSITE_ID: '', SECRET_KEY: '' });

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
		it('returns success for a correctly signed success callback', async () => {
			const callback = {
				reference_number: 'TXN-1',
				status: '1',
				trans_ref_no: 'VTC-999',
				amount: '150000',
			};
			callback.signature = signVtcpay(callback, credential.SECRET_KEY);
			const ord = { ...order, callbackdata: callback };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('VTC-999');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'VTC-999' });
		});

		it('classifies a signature mismatch as OUR_END', async () => {
			const callback = { reference_number: 'TXN-1', status: '1', signature: 'deadbeef' };
			const ord = { ...order, callbackdata: callback };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('SIGNATURE_MISMATCH');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('classifies a signed failure callback as ACQUIRER', async () => {
			const callback = { reference_number: 'TXN-1', status: '-2', message: 'Insufficient balance' };
			callback.signature = signVtcpay(callback, credential.SECRET_KEY);
			const ord = { ...order, callbackdata: callback };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('-2');
			expect(res.data.failure_message).toBe('Insufficient balance');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a customer cancellation as USER', async () => {
			const callback = { reference_number: 'TXN-1', status: 'cancel' };
			callback.signature = signVtcpay(callback, credential.SECRET_KEY);
			const ord = { ...order, callbackdata: callback };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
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
		it('updates the order to CAPTURED on a correctly signed success notification', async () => {
			const data = { reference_number: 'TXN-1', status: '1', trans_ref_no: 'VTC-999' };
			data.signature = signVtcpay(data, credential.SECRET_KEY);
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-1', trans_id: 'TXN-1' });

			const res = await client.webhook(reqId, data, credential);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.pay_id).toBe('VTC-999');
			expect(res.acqName).toBe('VTCPAY_NSL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'TXN-1' },
				{ status: 'CAPTURED', acquirer_transaction_id: 'VTC-999' },
				{ new: true }
			);
		});

		it('classifies and persists failure_reason on a signed failure notification', async () => {
			const data = { reference_number: 'TXN-1', status: '-2', message: 'Declined' };
			data.signature = signVtcpay(data, credential.SECRET_KEY);
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-1', trans_id: 'TXN-1' });

			const res = await client.webhook(reqId, data, credential);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'TXN-1' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: '-2', step: 'WEBHOOK' }),
				}),
				{ new: true }
			);
		});

		it('rejects a tampered signature without touching the order', async () => {
			const data = { reference_number: 'TXN-1', status: '1', signature: 'deadbeef' };

			const res = await client.webhook(reqId, data, credential);

			expect(res.status).toBe(false);
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('reports refunds as not supported', async () => {
			const res = await client.refund(reqId, order, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NOT_SUPPORTED');
		});
	});
});
