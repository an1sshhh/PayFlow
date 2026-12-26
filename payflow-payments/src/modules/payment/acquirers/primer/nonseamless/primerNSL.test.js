const crypto = require('crypto');

const { PrimerNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount),
}));

describe('PrimerNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PRIMER-NSL';
	const credential = {
		API_KEY: 'sk_primer_abc',
		API_VERSION: '2.4',
		WEBHOOK_SECRET: 'whsec_primer',
		BASE_URL: 'https://api.sandbox.primer.io',
		HOSTED_URL: 'https://checkout.example.com/primer',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'usd',
		amount: 49.99,
		ord_title: 'Order title',
		billing_details: { name: 'John D', email: 'jd@example.com' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new PrimerNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a client session and redirects to the hosted checkout with the clientToken', async () => {
			axios.post.mockResolvedValueOnce({
				data: { clientToken: 'ct_123', clientExpirationDate: '2026-07-09T00:00:00Z' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toContain('https://checkout.example.com/primer?');
			expect(res.render_data.action_url).toContain('clientToken=ct_123');
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('PRIMER_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: order.trans_id });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.sandbox.primer.io/client-session');
			expect(payload.orderId).toBe('TXN-1');
			expect(payload.currencyCode).toBe('USD');
			// Minor units.
			expect(payload.amount).toBe(4999);
			expect(payload.customer).toEqual({ emailAddress: 'jd@example.com' });
			expect(config.headers['X-Api-Key']).toBe('sk_primer_abc');
			expect(config.headers['X-Api-Version']).toBe('2.4');
		});

		it('fails with OUR_END failure_reason when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, {});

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

		it('classifies a client-session rejection as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: { errorId: 'InvalidAmount', message: 'Amount too small' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'InvalidAmount',
						message: 'Amount too small',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a SETTLED payment and records the payment id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { data: [{ id: 'pay_1', status: 'SETTLED', orderId: 'TXN-1' }] },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SETTLED');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('pay_1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'pay_1' });

			const [url, config] = axios.get.mock.calls[0];
			expect(url).toBe('https://api.sandbox.primer.io/payments');
			expect(config.params).toEqual({ order_id: 'TXN-1' });
		});

		it('classifies a DECLINED payment as ACQUIRER with the statusReason detail', async () => {
			const ord = { ...order, callbackdata: { payment_id: 'pay_2' } };
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'pay_2',
					status: 'DECLINED',
					orderId: 'TXN-1',
					statusReason: {
						type: 'ISSUER_DECLINED',
						declineType: 'SOFT_DECLINE',
						code: '51',
						message: 'Insufficient funds',
					},
				},
			});

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('DECLINED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.sandbox.primer.io/payments/pay_2',
				expect.objectContaining({ headers: expect.objectContaining({ 'X-Api-Key': 'sk_primer_abc' }) })
			);
		});

		it('classifies a CANCELLED payment as USER', async () => {
			axios.get.mockResolvedValueOnce({
				data: { data: [{ id: 'pay_3', status: 'CANCELLED', orderId: 'TXN-1' }] },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Payment cancelled by customer');
		});

		it('returns OUR_END failure when no payment is found for the order', async () => {
			axios.get.mockResolvedValueOnce({ data: { data: [] } });

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_PAYMENT_FOUND');
		});
	});

	describe('refund', () => {
		it('posts a minor-unit refund to /payments/{id}/refund', async () => {
			const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
			const ord = { ...order, acquirer_transaction_id: 'pay_1' };
			axios.post.mockResolvedValueOnce({ data: { id: 'ref_1', status: 'PENDING', orderId: 'TXN-1' } });

			const res = await client.refund(reqId, ord, credential, 4999);

			expect(res.success).toBe(true);
			expect(res.payment_id).toBe('ref_1');
			expect(convertRefundAmount).toHaveBeenCalledWith(4999, 'PRIMER', 'NSL');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.sandbox.primer.io/payments/pay_1/refund');
			expect(payload.amount).toBe(4999);
		});

		it('fails when the order has no Primer payment id', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: undefined }, credential, 4999);
			expect(res.success).toBe(false);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('verifies a valid signature and reports a settled payment as success', async () => {
			const rawBody = JSON.stringify({ payment: { id: 'pay_1', status: 'SETTLED', orderId: 'TXN-1' } });
			const signature = crypto.createHmac('sha256', credential.WEBHOOK_SECRET).update(rawBody).digest('hex');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-signature': signature }, rawBody, body: JSON.parse(rawBody) },
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pay_1');
		});

		it('rejects a tampered signature and classifies a verified DECLINED payment', async () => {
			const rawBody = JSON.stringify({ payment: { id: 'pay_1', status: 'SETTLED' } });
			const tampered = await client.webhook(
				reqId,
				{ headers: { 'x-signature': 'deadbeef' }, rawBody, body: JSON.parse(rawBody) },
				credential
			);
			expect(tampered.verified).toBe(false);
			expect(tampered.success).toBe(false);

			const declinedBody = JSON.stringify({
				payment: { id: 'pay_2', status: 'DECLINED', statusReason: { type: 'ISSUER_DECLINED', code: '05' } },
			});
			const signature = crypto.createHmac('sha256', credential.WEBHOOK_SECRET).update(declinedBody).digest('hex');
			const declined = await client.webhook(
				reqId,
				{ headers: { 'x-signature': signature }, rawBody: declinedBody, body: JSON.parse(declinedBody) },
				credential
			);
			expect(declined.verified).toBe(true);
			expect(declined.success).toBe(false);
			expect(declined.data.failure_source).toBe('ACQUIRER');
			expect(declined.data.failure_code).toBe('05');
		});
	});
});
