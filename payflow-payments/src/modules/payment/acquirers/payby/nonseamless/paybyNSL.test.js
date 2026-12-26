const crypto = require('crypto');

const { PaybyNonSeamlessClient } = require('./index.js');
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
	convertRefundAmount: jest.fn((refundAmount) => refundAmount),
}));

// Real RSA keypair so _sign / _verify run end-to-end.
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
	modulusLength: 2048,
	publicKeyEncoding: { type: 'spki', format: 'pem' },
	privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

describe('PaybyNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PAYBY-NSL';
	const credential = {
		PARTNER_ID: 'partner_123',
		PRIVATE_KEY_PEM: privateKey,
		PAYBY_PUBLIC_KEY_PEM: publicKey,
		BASE_URL: 'https://uat.test.payby.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'AED',
		amount: 100.5,
		desc: 'Test order',
		temp_order_id: undefined,
	};

	beforeEach(() => {
		client = new PaybyNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a signed order and redirects to the hosted cashier', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					head: { applyStatus: 'SUCCESS', code: '0' },
					body: { orderNo: 'PB-1', cashierUrl: 'https://cashier.payby.com/pay?token=abc' },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://cashier.payby.com/pay?token=abc');
			expect(res.acquirer_type).toBe('PAYBY_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PB-1' });

			// Assert the request was RSA-signed with the expected headers.
			const [url, payload, opts] = axios.post.mock.calls[0];
			expect(url).toBe('https://uat.test.payby.com/inside/pay/inagencyPay');
			expect(payload.merchantOrderNo).toBe('TXN-1');
			expect(payload.totalAmount).toEqual({ currency: 'AED', amount: '100.50' });
			expect(payload.paySceneCode).toBe('PbBankCardPayGate');
			expect(payload.notifyUrl).toBe('https://merchant.example.com/core/acquirer_webhook/payby');
			expect(opts.headers.partnerId).toBe('partner_123');
			expect(opts.headers.signType).toBe('RSA');
			expect(opts.headers.nonceStr).toBeTruthy();
			expect(opts.headers.timestamp).toBeTruthy();

			const canonical = `${JSON.stringify(payload)}&nonceStr=${opts.headers.nonceStr}&timestamp=${opts.headers.timestamp}`;
			const verifier = crypto.createVerify('RSA-SHA256');
			verifier.update(canonical, 'utf8');
			expect(verifier.verify(publicKey, opts.headers.sign, 'base64')).toBe(true);
		});

		it('fails with OUR_END failure_reason when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, { PARTNER_ID: '', PRIVATE_KEY_PEM: '' });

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

		it('classifies a create-order rejection (no cashierUrl) as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({
				data: { head: { applyStatus: 'FAILED', code: 'MERCHANT_NOT_EXIST', msg: 'Merchant does not exist' }, body: {} },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'MERCHANT_NOT_EXIST',
						message: 'Merchant does not exist',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a PAID order and records the PayBy order number', async () => {
			axios.post.mockResolvedValueOnce({
				data: { body: { status: 'PAID', orderNo: 'PB-1', merchantOrderNo: 'TXN-1' } },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PAID');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('PB-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'PB-1' });
		});

		it('classifies a FAIL order as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({
				data: { body: { status: 'FAIL', orderNo: 'PB-2', failCode: '51', failDesc: 'Insufficient funds' } },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAIL');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('does not emit failure fields for a PENDING order', async () => {
			axios.post.mockResolvedValueOnce({ data: { body: { status: 'PENDING', orderNo: 'PB-3' } } });

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns OUR_END failure when credentials are missing', async () => {
			const res = await client.statusCheck(reqId, order, {});

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('MISSING_CREDENTIALS');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('sends a signed refund and returns the acquirer reference', async () => {
			axios.post.mockResolvedValueOnce({
				data: { head: { applyStatus: 'SUCCESS', code: '0' }, body: { orderNo: 'PB-1', refundStatus: 'ACCEPTED' } },
			});

			const res = await client.refund(reqId, order, credential, 100.5);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('ACCEPTED');
			expect(res.payment_id).toBe('PB-1');
			const [url, payload, opts] = axios.post.mock.calls[0];
			expect(url).toBe('https://uat.test.payby.com/inside/pay/refund');
			expect(payload.originMerchantOrderNo).toBe('TXN-1');
			expect(payload.amount).toEqual({ currency: 'AED', amount: '100.50' });
			expect(opts.headers.sign).toBeTruthy();
		});
	});

	describe('webhook', () => {
		it('verifies a valid RSA signature and marks the order CAPTURED', async () => {
			const content = { status: 'PAID', merchantOrderNo: 'TXN-1', orderNo: 'PB-1' };
			const rawBody = JSON.stringify(content);
			const signer = crypto.createSign('RSA-SHA256');
			signer.update(rawBody, 'utf8');
			const sign = signer.sign(privateKey, 'base64');
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });

			const res = await client.webhook({ headers: { sign }, rawBody, body: content }, credential);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN-1');
			expect(res.pay_id).toBe('PB-1');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-1' },
				{ status: 'CAPTURED', acquirer_transaction_id: 'PB-1' },
				{ new: true }
			);
		});

		it('rejects a tampered signature', async () => {
			const content = { status: 'PAID', merchantOrderNo: 'TXN-1', orderNo: 'PB-1' };
			const rawBody = JSON.stringify(content);

			const res = await client.webhook({ headers: { sign: 'ZGVhZGJlZWY=' }, rawBody, body: content }, credential);

			expect(res.status).toBe(false);
			expect(res.message).toBe('Invalid PayBy webhook signature');
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});

		it('classifies a FAIL notification and persists failure_reason', async () => {
			const content = {
				status: 'FAIL',
				merchantOrderNo: 'TXN-1',
				orderNo: 'PB-1',
				failCode: '05',
				failDesc: 'Do not honour',
			};
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });

			// No signature/credential — verification is skipped (see go-live TODO).
			const res = await client.webhook({ body: content });

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-1' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '05',
						message: 'Do not honour',
						step: 'WEBHOOK',
					}),
				}),
				{ new: true }
			);
		});
	});
});
