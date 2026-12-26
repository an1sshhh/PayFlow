const { AlepayNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('AlepayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-ALE-NSL';
	const credential = {
		TOKEN_KEY: 'token_key_abc',
		CHECKSUM_KEY: 'checksum_key_xyz',
		BASE_URL: 'https://sandbox.alepay.vn',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'VND',
		amount: 150000,
		merchant_order_token: 'MORD-1',
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'Nguyen Van A', email: 'nva@example.com', phone: '0900000000' },
	};

	beforeEach(() => {
		client = new AlepayNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to checkoutUrl on code 000 and saves temp_order_id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { code: '000', data: { checkoutUrl: 'https://sandbox.alepay.vn/checkout/abc' } },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://sandbox.alepay.vn/checkout/abc');
			expect(res.acquirer_type).toBe('ALEPAY_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: order.trans_id });

			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.alepay.vn/request-payment');
			expect(payload.tokenKey).toBe(credential.TOKEN_KEY);
			expect(payload.orderCode).toBe(order.trans_id);
			expect(payload.amount).toBe(150000);
			expect(payload.currency).toBe('VND');
			expect(payload.returnUrl).toBe(`https://merchant.example.com/core/payment/response/${order._id}`);
			expect(payload.checksum).toMatch(/^[a-f0-9]{64}$/);
		});

		it('fails with OUR_END failure_reason when credentials are missing and does not call axios', async () => {
			const res = await client.createOrder(reqId, order, null, { TOKEN_KEY: '', CHECKSUM_KEY: '' });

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

		it('classifies an acquirer rejection as ACQUIRER on a non-000 response', async () => {
			axios.post.mockResolvedValueOnce({ data: { code: '107', message: 'Order amount invalid' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '107',
						message: 'Order amount invalid',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a checksum rejection as OUR_END', async () => {
			axios.post.mockResolvedValueOnce({ data: { code: '104', message: 'Invalid checksum' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'OUR_END', code: '104', step: 'CREATE_ORDER' }) }
			);
		});

		it('classifies a network exception as OUR_END', async () => {
			axios.post.mockRejectedValueOnce(new Error('socket hang up'));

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
		it('returns success for a SUCCESS transaction and records the transaction code', async () => {
			axios.post.mockResolvedValueOnce({
				data: { code: '000', data: { status: 'SUCCESS', transactionCode: 'ALE-1' } },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_id).toBe('ALE-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'ALE-1' });

			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.alepay.vn/get-transaction-info');
			expect(payload.orderCode).toBe(order.trans_id);
			expect(payload.checksum).toMatch(/^[a-f0-9]{64}$/);
		});

		it('classifies a cancelled transaction as USER', async () => {
			axios.post.mockResolvedValueOnce({
				data: { code: '000', data: { status: 'CANCELED', transactionCode: 'ALE-2' } },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a declined transaction as ACQUIRER with the error detail', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					code: '000',
					data: { status: 'FAILED', transactionCode: 'ALE-3', errorCode: '124', errorDescription: 'Card declined' },
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('124');
			expect(res.data.failure_message).toBe('Card declined');
		});

		it('does not emit failure fields for a pending transaction', async () => {
			axios.post.mockResolvedValueOnce({
				data: { code: '000', data: { status: 'PENDING', transactionCode: 'ALE-4' } },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a rejected lookup via the response code', async () => {
			axios.post.mockResolvedValueOnce({ data: { code: '113', message: 'Order not found' } });

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('113');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('STATUS_CHECK');
		});

		it('returns OUR_END failure when credentials are missing and does not call axios', async () => {
			const res = await client.statusCheck(reqId, order, {});

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('MISSING_CREDENTIALS');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('initiates a refund on code 000 using the converted amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { code: '000', data: { refundCode: 'RF-1' } } });
			const ord = { ...order, acquirer_transaction_id: 'ALE-1' };

			const res = await client.refund(reqId, ord, credential, 150000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_INITIATED');
			expect(res.payment_ref).toBe('RF-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(150000, 'ALEPAY', 'NSL');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.alepay.vn/refund');
			expect(payload.transactionCode).toBe('ALE-1');
			expect(payload.amount).toBe(150000);
		});

		it('fails without an acquirer transaction id', async () => {
			const res = await client.refund(reqId, order, credential, 150000);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NO_PAYMENT_ID');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		const buildSignedWebhook = (data) => {
			const crypto = require('crypto');
			const signable = Object.keys(data)
				.sort()
				.map((key) => `${key}=${data[key]}`)
				.join('&');
			return { ...data, checksum: crypto.createHmac('sha256', credential.CHECKSUM_KEY).update(signable).digest('hex') };
		};

		it('verifies a valid checksum and maps success', async () => {
			const data = buildSignedWebhook({ orderCode: 'TXN-1', transactionCode: 'ALE-1', status: 'SUCCESS' });

			const res = await client.webhook(reqId, data, credential);

			expect(res.verified).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_id).toBe('ALE-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a cancelled webhook as USER', async () => {
			const data = buildSignedWebhook({ orderCode: 'TXN-1', transactionCode: 'ALE-1', status: 'CANCEL' });

			const res = await client.webhook(reqId, data, credential);

			expect(res.verified).toBe(true);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects a tampered checksum', async () => {
			const res = await client.webhook(
				reqId,
				{ orderCode: 'TXN-1', transactionCode: 'ALE-1', status: 'SUCCESS', checksum: 'deadbeef' },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.verified).toBe(false);
		});
	});
});
