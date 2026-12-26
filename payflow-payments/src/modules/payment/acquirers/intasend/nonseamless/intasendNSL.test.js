const { IntasendNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount),
}));

describe('IntasendNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-IS-NSL';
	const credential = {
		PUBLISHABLE_KEY: 'ISPubKey_test_abc',
		SECRET_KEY: 'ISSecretKey_test_xyz',
		BASE_URL: 'https://sandbox.intasend.com/api/v1',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'KES',
		amount: 1500.0,
		customer_email: 'jd@example.com',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new IntasendNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the hosted checkout url and saves the checkout id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'CHK-1', url: 'https://sandbox.intasend.com/checkout/CHK-1/express/' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://sandbox.intasend.com/checkout/CHK-1/express/');
			expect(res.acquirer_type).toBe('INTASEND_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'CHK-1' });
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.intasend.com/api/v1/checkout/');
			expect(payload).toMatchObject({
				public_key: credential.PUBLISHABLE_KEY,
				amount: 1500,
				currency: 'KES',
				api_ref: 'TXN-1',
				redirect_url: 'https://merchant.example.com/core/payment/response/OID-1',
			});
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { PUBLISHABLE_KEY: '', SECRET_KEY: '' });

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

		it('classifies an acquirer rejection as ACQUIRER when no checkout url is returned', async () => {
			axios.post.mockResolvedValueOnce({ data: { detail: 'Invalid public key' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: 'Invalid public key',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a COMPLETE invoice and records the invoice id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { paid: true, invoice: { invoice_id: 'INV-1', state: 'COMPLETE', api_ref: 'TXN-1' } },
			});
			const ord = { ...order, temp_order_id: 'CHK-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('COMPLETE');
			expect(res.data.payment_id).toBe('INV-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'INV-1' });
		});

		it('classifies a FAILED invoice as ACQUIRER with the failed reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					paid: false,
					invoice: {
						invoice_id: 'INV-2',
						state: 'FAILED',
						failed_reason: 'Insufficient M-Pesa balance',
						failed_code: 'INSUFFICIENT_BALANCE',
					},
				},
			});
			const ord = { ...order, temp_order_id: 'CHK-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('INSUFFICIENT_BALANCE');
			expect(res.data.failure_message).toBe('Insufficient M-Pesa balance');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('does not emit failure fields for a PENDING invoice', async () => {
			axios.post.mockResolvedValueOnce({
				data: { paid: false, invoice: { invoice_id: 'INV-3', state: 'PENDING' } },
			});
			const ord = { ...order, temp_order_id: 'CHK-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns OUR_END failure when no checkout reference is present', async () => {
			const ord = { ...order, callbackdata: {}, temp_order_id: undefined };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts a chargeback for the invoice and returns the refund reference', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'CBK-1', status: 'PENDING' } });
			const ord = { ...order, acquirer_transaction_id: 'INV-1' };

			const res = await client.refund(reqId, ord, credential, 500);

			expect(res.success).toBe(true);
			expect(res.payment_ref).toBe('CBK-1');
			expect(res.payment_id).toBe('INV-1');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.intasend.com/api/v1/chargebacks/');
			expect(payload).toMatchObject({ invoice: 'INV-1', amount: 500 });
		});

		it('returns failure with the acquirer detail on a rejected refund', async () => {
			axios.post.mockResolvedValueOnce({ data: { detail: 'Invoice not refundable' } });
			const ord = { ...order, acquirer_transaction_id: 'INV-1' };

			const res = await client.refund(reqId, ord, credential, 500);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Invoice not refundable');
		});
	});

	describe('webhook', () => {
		const webhookCredential = { ...credential, WEBHOOK_CHALLENGE: 'my-challenge-token' };

		it('verifies the challenge token and reports a COMPLETE payment', async () => {
			const res = await client.webhook(
				reqId,
				{ invoice_id: 'INV-1', api_ref: 'TXN-1', state: 'COMPLETE', challenge: 'my-challenge-token' },
				webhookCredential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('INV-1');
			expect(res.data.status_code).toBe('COMPLETE');
		});

		it('rejects a webhook with the wrong challenge token', async () => {
			const res = await client.webhook(
				reqId,
				{ invoice_id: 'INV-1', state: 'COMPLETE', challenge: 'wrong' },
				webhookCredential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});

		it('classifies a FAILED webhook as ACQUIRER at the WEBHOOK step', async () => {
			const res = await client.webhook(
				reqId,
				{
					invoice_id: 'INV-2',
					state: 'FAILED',
					failed_reason: 'Request cancelled by user',
					challenge: 'my-challenge-token',
				},
				webhookCredential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
