const crypto = require('crypto');

const { PaystackNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../database/models/refundModel.js', () => ({
	find: jest.fn().mockReturnValue({ lean: jest.fn() }),
}));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('PaystackNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PS-NSL';
	const credential = {
		SECRET_KEY: 'sk_test_abc123',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'KES',
		amount: 499.0,
		customer_email: 'jd@example.com',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_mobile: '254700000000',
	};

	beforeEach(() => {
		client = new PaystackNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to authorization_url and sends the amount in minor units (KES*100)', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: true,
					message: 'Authorization URL created',
					data: {
						authorization_url: 'https://checkout.paystack.com/abc123',
						access_code: 'abc123',
						reference: 'TXN-1',
					},
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://checkout.paystack.com/abc123');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.paystack.co/transaction/initialize',
				expect.objectContaining({
					email: 'jd@example.com',
					amount: 49900,
					reference: 'TXN-1',
					currency: 'KES',
					callback_url: 'https://merchant.example.com/core/payment/response/OID-1',
				}),
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer sk_test_abc123' }),
				})
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'TXN-1' });
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, {});

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(res.failure_source).toBe('OUR_END');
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

		it('classifies an acquirer rejection as ACQUIRER on a non-success response', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: false, message: 'Invalid currency' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: 'Invalid currency',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a successful transaction and records the payment id', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					status: true,
					data: { id: 12345, reference: 'TXN-1', status: 'success', gateway_response: 'Successful', amount: 49900 },
				},
			});
			const ord = { ...order, temp_order_id: 'TXN-1' };
			Refund.find.mockReturnValueOnce({ lean: jest.fn().mockResolvedValueOnce([]) });

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('success');
			expect(res.data.payment_id).toBe('12345');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.paystack.co/transaction/verify/TXN-1',
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer sk_test_abc123' }),
				})
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: '12345' });
		});

		it('classifies a failed transaction as ACQUIRER with the gateway response', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					status: true,
					data: { id: 12346, reference: 'TXN-1', status: 'failed', gateway_response: 'Declined' },
				},
			});
			const ord = { ...order, temp_order_id: 'TXN-1' };
			Refund.find.mockReturnValueOnce({ lean: jest.fn().mockResolvedValueOnce([]) });

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('Declined');
			expect(res.data.failure_message).toBe('Declined');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies an abandoned transaction as USER', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					status: true,
					data: {
						id: 12347,
						reference: 'TXN-1',
						status: 'abandoned',
						gateway_response: 'The transaction was not completed',
					},
				},
			});
			const ord = { ...order, temp_order_id: 'TXN-1' };
			Refund.find.mockReturnValueOnce({ lean: jest.fn().mockResolvedValueOnce([]) });

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
		});

		it('includes refund status when refunds exist', async () => {
			axios.get
				.mockResolvedValueOnce({
					data: {
						status: true,
						data: { id: 12345, reference: 'TXN-1', status: 'success' },
					},
				})
				.mockResolvedValueOnce({
					data: { id: 'REF_001', status: 'completed', amount: 49900 },
				});
			const ord = { ...order, temp_order_id: 'TXN-1', amount: 49900 };
			Refund.find.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValueOnce([
					{ trans_id: 'TXN-1', acq_refund_id: 'REF_001', status: 'pending' },
				]),
			});

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.data.refund_status).toBeDefined();
			expect(res.data.refund_status.status_code).toBe('REFUNDED');
			expect(res.data.status_code).toBe('REFUNDED');
			expect(res.data.payment_type).toBe('refund');
		});
	});

	describe('fetchRefundStatus', () => {
		it('returns null when no refund records exist', async () => {
			const ord = { ...order, trans_id: 'TXN-1' };
			Refund.find.mockReturnValueOnce({ lean: jest.fn().mockResolvedValueOnce([]) });

			const res = await client.fetchRefundStatus(reqId, ord, credential);

			expect(res).toBeNull();
		});

		it('returns null when no refunds have acq_refund_id', async () => {
			const ord = { ...order, trans_id: 'TXN-1' };
			Refund.find.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValueOnce([{ trans_id: 'TXN-1', status: 'pending' }]),
			});

			const res = await client.fetchRefundStatus(reqId, ord, credential);

			expect(res).toBeNull();
		});

		it('maps a completed full refund to REFUNDED', async () => {
			const ord = { ...order, trans_id: 'TXN-1', amount: 49900 };
			Refund.find.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValueOnce([
					{ trans_id: 'TXN-1', acq_refund_id: 'REF_001', status: 'pending' },
				]),
			});
			axios.get.mockResolvedValueOnce({
				data: { id: 'REF_001', status: 'completed', amount: 49900, reason: 'Customer request' },
			});

			const res = await client.fetchRefundStatus(reqId, ord, credential);

			expect(res.status_code).toBe('REFUNDED');
			expect(res.refund_id).toBe('REF_001');
			expect(res.message).toBe('Customer request');
		});

		it('maps a completed partial refund to PARTIAL_REFUNDED', async () => {
			const ord = { ...order, trans_id: 'TXN-1', amount: 49900 };
			Refund.find.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValueOnce([
					{ trans_id: 'TXN-1', acq_refund_id: 'REF_001', status: 'pending' },
				]),
			});
			axios.get.mockResolvedValueOnce({
				data: { id: 'REF_001', status: 'completed', amount: 24950, reason: 'Partial refund' },
			});

			const res = await client.fetchRefundStatus(reqId, ord, credential);

			expect(res.status_code).toBe('PARTIAL_REFUNDED');
		});

		it('maps a pending refund to REFUND_PENDING', async () => {
			const ord = { ...order, trans_id: 'TXN-1', amount: 49900 };
			Refund.find.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValueOnce([
					{ trans_id: 'TXN-1', acq_refund_id: 'REF_001', status: 'pending' },
				]),
			});
			axios.get.mockResolvedValueOnce({
				data: { id: 'REF_001', status: 'pending', amount: 49900 },
			});

			const res = await client.fetchRefundStatus(reqId, ord, credential);

			expect(res.status_code).toBe('REFUND_PENDING');
		});

		it('maps a failed refund to REFUND_FAILED', async () => {
			const ord = { ...order, trans_id: 'TXN-1', amount: 49900 };
			Refund.find.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValueOnce([
					{ trans_id: 'TXN-1', acq_refund_id: 'REF_001', status: 'pending' },
				]),
			});
			axios.get.mockResolvedValueOnce({
				data: { id: 'REF_001', status: 'failed', amount: 49900, reason: 'Bank rejected' },
			});

			const res = await client.fetchRefundStatus(reqId, ord, credential);

			expect(res.status_code).toBe('REFUND_FAILED');
		});

		it('handles processing status as REFUND_PENDING', async () => {
			const ord = { ...order, trans_id: 'TXN-1', amount: 49900 };
			Refund.find.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValueOnce([
					{ trans_id: 'TXN-1', acq_refund_id: 'REF_001', status: 'pending' },
				]),
			});
			axios.get.mockResolvedValueOnce({
				data: { id: 'REF_001', status: 'processing', amount: 49900 },
			});

			const res = await client.fetchRefundStatus(reqId, ord, credential);

			expect(res.status_code).toBe('REFUND_PENDING');
		});

		it('returns null when refund API calls fail', async () => {
			const ord = { ...order, trans_id: 'TXN-1' };
			Refund.find.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValueOnce([
					{ trans_id: 'TXN-1', acq_refund_id: 'REF_001', status: 'pending' },
				]),
			});
			axios.get.mockRejectedValueOnce(new Error('API Error'));

			const res = await client.fetchRefundStatus(reqId, ord, credential);

			expect(res).toBeNull();
		});
	});

	describe('webhook', () => {
		const buildSigned = (body) => {
			const rawBody = JSON.stringify(body);
			const signature = crypto.createHmac('sha512', credential.SECRET_KEY).update(rawBody).digest('hex');
			return { headers: { 'x-paystack-signature': signature }, rawBody, body };
		};

		it('verifies a valid signature and marks charge.success as success', async () => {
			const body = {
				event: 'charge.success',
				data: { id: 12345, reference: 'TXN-1', status: 'success', gateway_response: 'Successful' },
			};

			const res = await client.webhook(reqId, buildSigned(body), credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('12345');
		});

		it('rejects a tampered signature', async () => {
			const body = { event: 'charge.success', data: { id: 12345, reference: 'TXN-1', status: 'success' } };
			const webhookData = {
				headers: { 'x-paystack-signature': 'deadbeef' },
				rawBody: JSON.stringify(body),
				body,
			};

			const res = await client.webhook(reqId, webhookData, credential);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
