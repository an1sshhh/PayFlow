const crypto = require('crypto');

const { PaystackSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Steps, Type } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));
jest.mock('../../../../../database/models/refundModel.js', () => ({
	find: jest.fn().mockReturnValue({ lean: jest.fn() }),
}));
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => Math.round(amt * 100)),
}));

describe('PaystackSeamlessClient', () => {
	let client;

	const credential = {
		SECRET_KEY: 'sk_test_123',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 123.45,
		curr_code: 'KES',
		customer_email: 'a@example.com',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4084084084084081',
				exp_date: '12/30',
				card_cvv: '408',
				card_holder_name: 'A B',
			},
		},
	};

	beforeEach(() => {
		client = new PaystackSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };
			const res = await client.createOrder('REQ1', order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('persists OUR_END failure_reason when SECRET_KEY is missing', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ2', baseOrder, {}, {});

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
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

		it('charges with minor-unit amount, bearer auth and card fields, success -> our response handler', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: true, data: { status: 'success', reference: 'PS_REF_1' } },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			const [url, payload, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.paystack.co/charge');
			expect(payload.amount).toBe(Math.round(baseOrder.amount * 100));
			expect(payload.currency).toBe('KES');
			expect(payload.reference).toBe('TXN_001');
			expect(payload.email).toBe('a@example.com');
			expect(payload.card).toEqual({
				number: '4084084084084081',
				cvv: '408',
				expiry_month: '12',
				expiry_year: '2030',
			});
			expect(cfg.headers).toEqual(
				expect.objectContaining({
					Authorization: 'Bearer sk_test_123',
					'Content-Type': 'application/json',
				})
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.charge }));
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'PS_REF_1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://merchant.example.com/core/payment/response/OID_1',
			});
		});

		it('open_url -> redirects the customer to the 3DS / bank page', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: true,
					data: { status: 'open_url', reference: 'PS_REF_2', url: 'https://3ds.paystack/redirect' },
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://3ds.paystack/redirect',
			});
		});

		it('send_otp -> hands back to our response handler as pending', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: true, data: { status: 'send_otp', reference: 'PS_REF_3' } },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
		});

		it('failed -> error render and persists ACQUIRER failure_reason (CREATE_ORDER step)', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: true,
					data: {
						id: 12345,
						status: 'failed',
						reference: 'PS_REF_4',
						gateway_response: 'Insufficient Funds',
					},
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ6', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			// First updateOne saves temp_order_id, second persists failure_reason.
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'Insufficient Funds',
						message: 'Insufficient Funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists ACQUIRER failure_reason with 3DS step on an authentication-related decline', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: true,
					data: {
						status: 'failed',
						reference: 'PS_REF_5',
						gateway_response: 'OTP authentication failed',
					},
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ7', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						step: '3DS',
					}),
				}
			);
		});

		it('persists ACQUIRER failure_reason when the charge API rejects with a failed transaction body', async () => {
			const err = new Error('Request failed with status code 400');
			err.response = {
				status: 400,
				data: {
					status: false,
					message: 'Charge attempted',
					data: { status: 'failed', gateway_response: 'Declined by bank' },
				},
			};
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ8', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'Declined by bank',
						message: 'Declined by bank',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason when the charge call throws without a Paystack body', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network Error'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ9', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'Network Error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('verifies by reference and returns normalized success payload', async () => {
			const order = { ...baseOrder, temp_order_id: 'PS_REF_10' };
			const txn = { id: 999, status: 'success', reference: 'PS_REF_10' };
			axios.get.mockResolvedValueOnce({ data: { status: true, data: txn } });
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			Refund.find.mockResolvedValueOnce([]);

			const res = await client.statusCheck('REQ10', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://api.paystack.co/transaction/verify/PS_REF_10',
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer sk_test_123' }),
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { acquirer_transaction_id: '999' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('success');
			expect(res.data.payment_id).toBe('999');
			expect(res.data.payment_ref).toBe('PS_REF_10');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns flat failure_* fields on a failed transaction (ACQUIRER, AUTHORIZATION step)', async () => {
			const order = { ...baseOrder, temp_order_id: 'PS_REF_11' };
			axios.get.mockResolvedValueOnce({
				data: {
					status: true,
					data: { id: 1000, status: 'failed', reference: 'PS_REF_11', gateway_response: 'Do Not Honor' },
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			Refund.find.mockResolvedValueOnce([]);

			const res = await client.statusCheck('REQ11', order, credential);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'Do Not Honor',
					failure_message: 'Do Not Honor',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('returns USER failure_* fields on an abandoned transaction', async () => {
			const order = { ...baseOrder, temp_order_id: 'PS_REF_12' };
			axios.get.mockResolvedValueOnce({
				data: { status: true, data: { id: 1001, status: 'abandoned', reference: 'PS_REF_12' } },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			Refund.find.mockResolvedValueOnce([]);

			const res = await client.statusCheck('REQ12', order, credential);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields on an ongoing/pending transaction', async () => {
			const order = { ...baseOrder, temp_order_id: 'PS_REF_13' };
			axios.get.mockResolvedValueOnce({
				data: { status: true, data: { id: 1002, status: 'ongoing', reference: 'PS_REF_13' } },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			Refund.find.mockResolvedValueOnce([]);

			const res = await client.statusCheck('REQ13', order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('fails with OUR_END failure_* fields when the reference is missing', async () => {
			const res = await client.statusCheck('REQ14', { ...baseOrder, trans_id: null }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
		});
	});

	describe('fetchRefundStatus', () => {
		it('returns null when no refund records exist', async () => {
			const order = { ...baseOrder, trans_id: 'TXN_001' };
			Refund.find.mockReturnValueOnce({ lean: jest.fn().mockResolvedValueOnce([]) });

			const res = await client.fetchRefundStatus('REQ50', order, credential);

			expect(res).toBeNull();
		});

		it('returns null when no refund records have acq_refund_id', async () => {
			const order = { ...baseOrder, trans_id: 'TXN_001' };
			Refund.find.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValueOnce([{ trans_id: 'TXN_001', status: 'pending' }]),
			});

			const res = await client.fetchRefundStatus('REQ51', order, credential);

			expect(res).toBeNull();
		});

		it('returns null when no successful refund API calls return valid refund data', async () => {
			const order = { ...baseOrder, trans_id: 'TXN_001' };
			Refund.find.mockReturnValueOnce({
				lean: jest
					.fn()
					.mockResolvedValueOnce([{ trans_id: 'TXN_001', acq_refund_id: 'REF_001', status: 'pending' }]),
			});
			axios.get.mockResolvedValueOnce({ data: { id: null } });

			const res = await client.fetchRefundStatus('REQ52', order, credential);

			expect(res).toBeNull();
		});

		it('maps a completed full refund to REFUNDED status', async () => {
			const order = { ...baseOrder, trans_id: 'TXN_001', amount: 10000 };
			Refund.find.mockReturnValueOnce({
				lean: jest
					.fn()
					.mockResolvedValueOnce([{ trans_id: 'TXN_001', acq_refund_id: 'REF_001', status: 'pending' }]),
			});
			axios.get.mockResolvedValueOnce({
				data: { id: 'REF_001', status: 'completed', amount: 10000, reason: 'Customer request' },
			});

			const res = await client.fetchRefundStatus('REQ53', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://api.paystack.co/refund/REF_001',
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer sk_test_123' }),
					metadata: expect.objectContaining({ steps: Steps.fetchRefunds }),
				})
			);
			expect(res).toEqual({
				status_code: 'REFUNDED',
				payment_ref: 'REF_001',
				payment_id: 'REF_001',
				refund_id: 'REF_001',
				payment_type: 'refund',
				message: 'Customer request',
				raw_response: [{ id: 'REF_001', status: 'completed', amount: 10000, reason: 'Customer request' }],
			});
		});

		it('maps a completed partial refund to PARTIAL_REFUNDED status', async () => {
			const order = { ...baseOrder, trans_id: 'TXN_001', amount: 10000 };
			Refund.find.mockReturnValueOnce({
				lean: jest
					.fn()
					.mockResolvedValueOnce([{ trans_id: 'TXN_001', acq_refund_id: 'REF_001', status: 'pending' }]),
			});
			axios.get.mockResolvedValueOnce({
				data: { id: 'REF_001', status: 'completed', amount: 5000, reason: 'Partial refund' },
			});

			const res = await client.fetchRefundStatus('REQ54', order, credential);

			expect(res.status_code).toBe('PARTIAL_REFUNDED');
			expect(res.message).toBe('Partial refund');
		});

		it('maps a pending refund to REFUND_PENDING status', async () => {
			const order = { ...baseOrder, trans_id: 'TXN_001', amount: 10000 };
			Refund.find.mockReturnValueOnce({
				lean: jest
					.fn()
					.mockResolvedValueOnce([{ trans_id: 'TXN_001', acq_refund_id: 'REF_001', status: 'pending' }]),
			});
			axios.get.mockResolvedValueOnce({
				data: { id: 'REF_001', status: 'pending', amount: 10000, reason: 'Processing' },
			});

			const res = await client.fetchRefundStatus('REQ55', order, credential);

			expect(res.status_code).toBe('REFUND_PENDING');
		});

		it('maps a failed refund to REFUND_FAILED status', async () => {
			const order = { ...baseOrder, trans_id: 'TXN_001', amount: 10000 };
			Refund.find.mockReturnValueOnce({
				lean: jest
					.fn()
					.mockResolvedValueOnce([{ trans_id: 'TXN_001', acq_refund_id: 'REF_001', status: 'pending' }]),
			});
			axios.get.mockResolvedValueOnce({
				data: { id: 'REF_001', status: 'failed', amount: 10000, reason: 'Bank rejected' },
			});

			const res = await client.fetchRefundStatus('REQ56', order, credential);

			expect(res.status_code).toBe('REFUND_FAILED');
		});

		it('aggregates multiple refunds and uses the latest status', async () => {
			const order = { ...baseOrder, trans_id: 'TXN_001', amount: 10000 };
			Refund.find.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValueOnce([
					{ trans_id: 'TXN_001', acq_refund_id: 'REF_001', status: 'completed' },
					{ trans_id: 'TXN_001', acq_refund_id: 'REF_002', status: 'pending' },
				]),
			});
			axios.get
				.mockResolvedValueOnce({
					data: { id: 'REF_001', status: 'completed', amount: 5000 },
				})
				.mockResolvedValueOnce({
					data: { id: 'REF_002', status: 'pending', amount: 5000 },
				});

			const res = await client.fetchRefundStatus('REQ57', order, credential);

			expect(res.status_code).toBe('REFUND_PENDING');
			expect(res.refund_id).toBe('REF_002');
			expect(res.raw_response).toHaveLength(2);
		});

		it('returns null when all refund API calls fail', async () => {
			const order = { ...baseOrder, trans_id: 'TXN_001' };
			Refund.find.mockReturnValueOnce({
				lean: jest
					.fn()
					.mockResolvedValueOnce([{ trans_id: 'TXN_001', acq_refund_id: 'REF_001', status: 'pending' }]),
			});
			axios.get.mockRejectedValueOnce(new Error('API Error'));

			const res = await client.fetchRefundStatus('REQ58', order, credential);

			expect(res).toBeNull();
		});
	});

	describe('refund', () => {
		it('posts a refund with the converted (minor-unit) amount by reference', async () => {
			const order = { ...baseOrder, temp_order_id: 'PS_REF_20' };
			convertRefundAmount.mockReturnValueOnce(5555);
			axios.post.mockResolvedValueOnce({
				data: { status: true, data: { id: 777, status: 'pending' } },
			});

			const res = await client.refund('REQ20', order, credential, 55.55);

			expect(convertRefundAmount).toHaveBeenCalledWith(55.55, AcqName.paystack, Type.seamless);
			const [url, payload, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.paystack.co/refund');
			expect(payload).toEqual({ transaction: 'PS_REF_20', amount: 5555 });
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));
			expect(res).toEqual({
				success: true,
				status_code: 'pending',
				refundid: 777,
				raw_response: { status: true, data: { id: 777, status: 'pending' } },
			});
		});

		it('returns normalized error on failure', async () => {
			const order = { ...baseOrder, temp_order_id: 'PS_REF_21' };
			const err = new Error('Bad');
			err.response = { status: 400, data: { status: false, message: 'Transaction cannot be refunded' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund('REQ21', order, credential, 10);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Transaction cannot be refunded');
			expect(res.error_code).toBe(400);
		});
	});

	describe('webhook', () => {
		const sign = (rawBody) => crypto.createHmac('sha512', credential.SECRET_KEY).update(rawBody).digest('hex');

		it('verifies the HMAC-SHA512 signature and normalizes charge.success', async () => {
			const body = { event: 'charge.success', data: { id: 888, status: 'success', reference: 'TXN_001' } };
			const rawBody = JSON.stringify(body);

			const res = await client.webhook({
				headers: { 'x-paystack-signature': sign(rawBody) },
				rawBody,
				body,
				credential,
			});

			expect(res.success).toBe(true);
			expect(res.verified).toBe(true);
			expect(res.data.status_code).toBe('success');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.payment_id).toBe('888');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('rejects a tampered signature', async () => {
			const body = { event: 'charge.success', data: { id: 889, status: 'success', reference: 'TXN_001' } };
			const rawBody = JSON.stringify(body);

			const res = await client.webhook({
				headers: { 'x-paystack-signature': sign(rawBody + 'tamper') },
				rawBody,
				body,
				credential,
			});

			expect(res.success).toBe(false);
			expect(res.verified).toBe(false);
		});

		it('adds ACQUIRER failure_* fields (WEBHOOK step) on a failed charge event', async () => {
			const body = {
				event: 'charge.failed',
				data: { id: 890, status: 'failed', reference: 'TXN_001', gateway_response: 'Declined' },
			};
			const rawBody = JSON.stringify(body);

			const res = await client.webhook({
				headers: { 'x-paystack-signature': sign(rawBody) },
				rawBody,
				body,
				credential,
			});

			expect(res.success).toBe(false);
			expect(res.verified).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'Declined',
					failure_message: 'Declined',
					failure_step: 'WEBHOOK',
				})
			);
		});
	});
});
