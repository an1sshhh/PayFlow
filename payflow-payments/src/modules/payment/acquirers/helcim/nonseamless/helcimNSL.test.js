const crypto = require('crypto');

const { HelcimNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('HelcimNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-HC-NSL';
	const verifierToken = Buffer.from('helcim-verifier-secret').toString('base64');
	const credential = {
		API_TOKEN: 'helcim_api_token_abc',
		BASE_URL: 'https://api.helcim.com/v2',
		WEBHOOK_VERIFIER_TOKEN: verifierToken,
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'usd',
		amount: 49.9,
		temp_order_id: '',
		ipaddress: '203.0.113.7',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new HelcimNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('initializes HelcimPay and redirects to the hosted pay page', async () => {
			axios.post.mockResolvedValueOnce({ data: { checkoutToken: 'chk_123', secretToken: 'sec_456' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://secure.helcim.app/helcim-pay/chk_123');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'chk_123' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.helcim.com/v2/helcim-pay/initialize');
			expect(payload).toEqual({ paymentType: 'purchase', amount: 49.9, currency: 'USD' });
			expect(config.headers['api-token']).toBe(credential.API_TOKEN);
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { API_TOKEN: '' });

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

		it('classifies a tokenless response as an ACQUIRER create-order failure', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'ERROR' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', step: 'CREATE_ORDER' }) }
			);
		});

		it('classifies a network exception (no acquirer body) as OUR_END', async () => {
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
		it('returns success for an APPROVED transaction and records the transaction id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { transactionId: 25764674, status: 'APPROVED', invoiceNumber: 'INV-1' },
			});
			const ord = { ...order, acquirer_transaction_id: '25764674' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('APPROVED');
			expect(res.data.payment_id).toBe('25764674');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.helcim.com/v2/card-transactions/25764674',
				expect.any(Object)
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: '25764674' });
		});

		it('classifies a DECLINED transaction as ACQUIRER at AUTHORIZATION', async () => {
			axios.get.mockResolvedValueOnce({ data: { transactionId: 25764675, status: 'DECLINED' } });
			const ord = { ...order, acquirer_transaction_id: '25764675' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('DECLINED');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure when no transaction reference is present', async () => {
			const ord = { ...order, acquirer_transaction_id: '', temp_order_id: '', callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts a refund against the original transaction', async () => {
			axios.post.mockResolvedValueOnce({ data: { transactionId: 998877, status: 'APPROVED' } });
			const ord = { ...order, acquirer_transaction_id: '25764674' };

			const res = await client.refund(reqId, ord, credential, 10.5);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('APPROVED');
			expect(res.refundid).toBe('998877');

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.helcim.com/v2/payment/refund');
			expect(payload).toEqual({
				amount: 10.5,
				currency: 'USD',
				originalTransactionId: '25764674',
				ipAddress: '203.0.113.7',
			});
			expect(config.headers['idempotency-key']).toHaveLength(25);
		});

		it('returns the acquirer error on a failed refund', async () => {
			axios.post.mockRejectedValueOnce({
				response: { status: 400, data: { errors: { amount: 'exceeds refundable amount' } } },
			});

			const res = await client.refund(reqId, order, credential, 10.5);

			expect(res.success).toBe(false);
			expect(res.message).toBe('amount: exceeds refundable amount');
			expect(res.error_code).toBe(400);
		});
	});

	describe('webhook', () => {
		it('verifies a valid standard-webhooks signature', async () => {
			const body = { id: '25764674', type: 'cardTransaction' };
			const rawBody = JSON.stringify(body);
			const webhookId = 'msg_1';
			const timestamp = '1700000000';
			const signature = crypto
				.createHmac('sha256', Buffer.from(verifierToken, 'base64'))
				.update(`${webhookId}.${timestamp}.${rawBody}`)
				.digest('base64');

			const res = await client.webhook(
				reqId,
				{
					headers: {
						'webhook-id': webhookId,
						'webhook-timestamp': timestamp,
						'webhook-signature': `v1,${signature}`,
					},
					rawBody,
					body,
				},
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.data.payment_id).toBe('25764674');
			expect(res.data.status_code).toBe('cardTransaction');
		});

		it('rejects a tampered signature', async () => {
			const body = { id: '25764674', type: 'cardTransaction' };
			const res = await client.webhook(
				reqId,
				{
					headers: {
						'webhook-id': 'msg_1',
						'webhook-timestamp': '1700000000',
						'webhook-signature': 'v1,deadbeef',
					},
					rawBody: JSON.stringify(body),
					body,
				},
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
