const { SmartpayNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('SmartpayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-SP-NSL';
	const credential = {
		MERCHANT_ID: 'SPMID-1',
		API_KEY: 'api_key_abc',
		SECRET_KEY: 'secret_key_xyz',
		BASE_URL: 'https://sandbox.smartpay.vn',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'VND',
		amount: 250000,
		desc: 'Order description',
		ord_title: 'Order title',
		temp_order_id: '',
	};

	beforeEach(() => {
		client = new SmartpayNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to payment_url when SmartPay returns code 0', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					code: 0,
					data: { order_id: 'SP-ORD-1', payment_url: 'https://pay.smartpay.vn/o/SP-ORD-1', qr_code: 'QRDATA' },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://pay.smartpay.vn/o/SP-ORD-1');
			expect(res.acquirer_type).toBe('SMARTPAY_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'SP-ORD-1' });

			// VND is zero-decimal — the amount sent must be a whole integer.
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.smartpay.vn/api/v1/orders');
			expect(payload.amount).toBe(250000);
			expect(Number.isInteger(payload.amount)).toBe(true);
			expect(payload.currency).toBe('VND');
			expect(payload.merchant_id).toBe('SPMID-1');
			expect(payload.order_id).toBe('TXN-1');
			expect(payload.redirect_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(payload.callback_url).toBe('https://merchant.example.com/core/acquirer_webhook/smartpay');
			expect(typeof payload.signature).toBe('string');
			expect(payload.signature).toHaveLength(64);
		});

		it('fails with OUR_END failure_reason when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, { MERCHANT_ID: '', API_KEY: '', SECRET_KEY: '' });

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

		it('classifies a non-zero code response as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: { code: 1001, message: 'Order amount below minimum' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: 'Order amount below minimum',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a network exception (no acquirer body) as OUR_END', async () => {
			axios.post.mockRejectedValueOnce(new Error('ECONNRESET'));

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a SUCCESS payment and records the transaction id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { code: 0, data: { order_id: 'SP-ORD-1', status: 'SUCCESS', transaction_id: 'SPTXN-1' } },
			});
			const ord = { ...order, temp_order_id: 'SP-ORD-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_id).toBe('SPTXN-1');
			expect(res.data.payment_ref).toBe('SP-ORD-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'SPTXN-1' });
		});

		it('classifies a FAILED payment as ACQUIRER with the failure reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					code: 0,
					data: {
						order_id: 'SP-ORD-1',
						status: 'FAILED',
						transaction_id: 'SPTXN-2',
						error_code: 'WALLET_DECLINED',
						message: 'Wallet balance insufficient',
					},
				},
			});
			const ord = { ...order, temp_order_id: 'SP-ORD-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('WALLET_DECLINED');
			expect(res.data.failure_message).toBe('Wallet balance insufficient');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a CANCELLED payment as USER', async () => {
			axios.post.mockResolvedValueOnce({
				data: { code: 0, data: { order_id: 'SP-ORD-1', status: 'CANCELLED' } },
			});
			const ord = { ...order, temp_order_id: 'SP-ORD-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
		});

		it('returns OUR_END failure when credentials are missing (no acquirer call)', async () => {
			const res = await client.statusCheck(reqId, order, { MERCHANT_ID: '', API_KEY: '', SECRET_KEY: '' });

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('MISSING_CREDENTIALS');
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies a status-check exception without acquirer body as OUR_END', async () => {
			axios.post.mockRejectedValueOnce(new Error('ETIMEDOUT'));
			const ord = { ...order, temp_order_id: 'SP-ORD-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
		});
	});

	describe('webhook', () => {
		it('maps a SUCCESS webhook to CAPTURED and returns the matched order', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-1', trans_id: 'TXN-1' });

			const res = await client.webhook({ order_id: 'SP-ORD-1', status: 'SUCCESS', transaction_id: 'SPTXN-1' });

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN-1');
			expect(res.pay_id).toBe('SPTXN-1');
			expect(res.acqName).toBe('SMARTPAY_NSL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'SP-ORD-1' },
				expect.objectContaining({ status: 'CAPTURED', acquirer_transaction_id: 'SPTXN-1' }),
				{ new: true }
			);
		});

		it('maps a FAILED webhook to FAIL and writes a classified failure_reason', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-1', trans_id: 'TXN-1' });

			const res = await client.webhook({
				order_id: 'SP-ORD-1',
				status: 'FAILED',
				error_code: 'WALLET_DECLINED',
				message: 'Wallet balance insufficient',
			});

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'SP-ORD-1' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'WALLET_DECLINED',
						message: 'Wallet balance insufficient',
						step: 'WEBHOOK',
					}),
				}),
				{ new: true }
			);
		});

		it('classifies a CANCELLED webhook as USER', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-1', trans_id: 'TXN-1' });

			const res = await client.webhook({ order_id: 'SP-ORD-1', status: 'CANCELLED' });

			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'SP-ORD-1' },
				expect.objectContaining({ failure_reason: expect.objectContaining({ source: 'USER', step: 'WEBHOOK' }) }),
				{ new: true }
			);
		});

		it('verifies a valid signature when a credential is supplied', async () => {
			const crypto = require('crypto');
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-1', trans_id: 'TXN-1' });

			const data = { order_id: 'SP-ORD-1', status: 'SUCCESS', transaction_id: 'SPTXN-1' };
			const signable = Object.keys(data)
				.sort()
				.map((k) => `${k}=${data[k]}`)
				.join('&');
			data.signature = crypto.createHmac('sha256', credential.SECRET_KEY).update(signable).digest('hex');

			const res = await client.webhook(data, credential);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
		});

		it('rejects a tampered signature when a credential is supplied', async () => {
			const res = await client.webhook({ order_id: 'SP-ORD-1', status: 'SUCCESS', signature: 'deadbeef' }, credential);

			expect(res.status).toBe(false);
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});

		it('fails when order_id is missing', async () => {
			const res = await client.webhook({ status: 'SUCCESS' });
			expect(res.status).toBe(false);
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('initiates a refund with an integer VND amount on code 0', async () => {
			axios.post.mockResolvedValueOnce({
				data: { code: 0, data: { refund_id: 'SPREF-1', transaction_id: 'SPTXN-1' } },
			});
			const ord = { ...order, temp_order_id: 'SP-ORD-1', acquirer_transaction_id: 'SPTXN-1' };

			const res = await client.refund(reqId, ord, credential, 250000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_INITIATED');
			expect(res.payment_ref).toBe('SPREF-1');

			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.smartpay.vn/api/v1/refunds');
			expect(payload.amount).toBe(250000);
			expect(Number.isInteger(payload.amount)).toBe(true);
			expect(typeof payload.signature).toBe('string');
		});

		it('returns failure on a non-zero refund code', async () => {
			axios.post.mockResolvedValueOnce({ data: { code: 2001, message: 'Refund window expired' } });
			const ord = { ...order, temp_order_id: 'SP-ORD-1', acquirer_transaction_id: 'SPTXN-1' };

			const res = await client.refund(reqId, ord, credential, 250000);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_FAILED');
			expect(res.message).toBe('Refund window expired');
		});
	});
});
