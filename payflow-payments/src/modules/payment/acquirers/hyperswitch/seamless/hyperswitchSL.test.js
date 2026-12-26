const { HyperswitchSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));
jest.mock('../../../../../database/models/refundModel.js', () => ({
	findOne: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));

describe('HyperswitchSeamlessClient', () => {
	let client;

	const credential = {
		API_KEY: 'snd_test_key',
		PROFILE_ID: 'pro_123',
		BASE_URL: 'https://sandbox.hyperswitch.io',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 1000, // 1000 = 100000 minor units
		curr_code: 'usd',
		customer_email: 'a@example.com',
		desc: 'deposit',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/29',
				card_cvv: '123',
				card_holder_name: 'Test',
			},
		},
	};

	beforeEach(() => {
		client = new HyperswitchSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({ acknowledged: true });
		// Default: no refund record exists for the order → existing payment flow.
		Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
	});

	describe('createOrder', () => {
		it('returns success:true and hands back to the response handler when Hyperswitch confirms status=succeeded', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					payment_id: 'pay_ABC123',
					status: 'succeeded',
					amount: 100000,
					amount_received: 100000,
					connector: 'stripe_test',
				},
			});

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			// Regression guard: the caller (order/service.js, payment/util.js) checks
			// `acquirerResponse.success`, not `.status`. A successful Hyperswitch
			// payment must be reported as success:true or it gets redirected to fail_url.
			expect(res.success).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe(`https://merchant.example.com/core/payment/response/${baseOrder._id}`);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'pay_ABC123' });
		});

		it('returns success:true with a redirect action_url when 3DS customer action is required', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					payment_id: 'pay_3DS1',
					status: 'requires_customer_action',
					next_action: { redirect_to_url: 'https://sandbox.hyperswitch.io/3ds/challenge' },
				},
			});

			const res = await client.createOrder('REQ2', baseOrder, {}, credential);

			expect(res.success).toBe(true);
			expect(res.type).toBe(viewTypes.REDIRECT);
			expect(res.action_url).toBe('https://sandbox.hyperswitch.io/3ds/challenge');
		});

		it('returns success:false when Hyperswitch declines the payment', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					payment_id: 'pay_FAIL1',
					status: 'failed',
					error_code: 'card_declined',
					error_message: 'Your card was declined.',
				},
			});

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.success).toBe(false);
		});

		it('returns success:false for non-CARD payment methods', async () => {
			const upiOrder = { ...baseOrder, payment_method_details: { type: 'UPI' } };

			const res = await client.createOrder('REQ4', upiOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns success:false when the Hyperswitch API call throws', async () => {
			axios.post.mockRejectedValueOnce({
				response: { data: { error: { type: 'invalid_request', code: 'IR_01', message: 'Invalid api key' } } },
			});

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(res.success).toBe(false);
		});
	});

	describe('statusCheck', () => {
		it('returns success:true for a succeeded payment', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'succeeded', connector_transaction_id: 'ctid_1', payment_id: 'pay_ABC123' },
			});
			axios.post.mockResolvedValueOnce({ data: { count: 0, total_count: 0, data: [] } });

			const res = await client.statusCheck('REQ6', { ...baseOrder, temp_order_id: 'pay_ABC123' }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('succeeded');
			// payment_status always returned; refund_status optional.
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'succeeded' }));
			expect(res.data.refund_status).toBeUndefined();
		});

		it('returns success:false for a failed payment', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'failed', payment_id: 'pay_ABC123' },
			});
			axios.post.mockResolvedValueOnce({ data: { count: 0, total_count: 0, data: [] } });

			const res = await client.statusCheck('REQ7', { ...baseOrder, temp_order_id: 'pay_ABC123' }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failed');
		});
	});

	describe('statusCheck with existing refund record', () => {
		const refundRecord = { trans_id: baseOrder.trans_id, acq_refund_id: 'ref_1', status: 'REFUND_PENDING' };
		const payment = { status: 'succeeded', connector_transaction_id: 'ctid_1', payment_id: 'pay_ABC123' };

		it('calls both APIs and returns refund status when a refund exists', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValueOnce({ data: payment });
			axios.post.mockResolvedValueOnce({
				data: {
					count: 1,
					total_count: 1,
					data: [{ id: 'ref_1', payment_id: 'pay_ABC123', amount: 100000, status: 'succeeded' }],
				},
			});

			const res = await client.statusCheck('REQ8', { ...baseOrder, temp_order_id: 'pay_ABC123' }, credential);

			expect(res.success).toBe(true);
			// Refund status wins for status_code / payment_type / message.
			expect(res.data.status_code).toBe('REFUNDED');
			expect(res.data.payment_type).toBe('refund');
			expect(res.data.refund_status).toEqual(expect.objectContaining({ status_code: 'REFUNDED', refund_id: 'ref_1' }));
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'succeeded' }));
			// List refunds API called with payment_id + start_time.
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.hyperswitch.io/refunds/list');
			expect(payload.payment_id).toBe('pay_ABC123');
			expect(payload.start_time).toBeDefined();
		});

		it('returns the mapped refund_status for each Hyperswitch native status', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValue({ data: payment });

			const statusMap = {
				succeeded: 'REFUNDED',
				pending: 'REFUND_PENDING',
				review: 'REFUND_PENDING',
				failed: 'REFUND_FAILED',
			};
			for (const [native, internal] of Object.entries(statusMap)) {
				axios.post.mockResolvedValueOnce({
					data: { count: 1, total_count: 1, data: [{ id: 'ref_1', amount: 100000, status: native }] },
				});
				const res = await client.statusCheck('REQ9', { ...baseOrder, temp_order_id: 'pay_ABC123' }, credential);
				expect(res.data.status_code).toBe(internal);
			}
		});

		it('maps a full refund to REFUNDED and a partial refund to PARTIAL_REFUNDED', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValue({ data: payment });
			// baseOrder.amount = 1000 major → 100000 minor; refund amounts are minor too.
			const ord = { ...baseOrder, amount: 100000, temp_order_id: 'pay_ABC123' };

			// Full refund (100000 of 100000).
			axios.post.mockResolvedValueOnce({
				data: { count: 1, total_count: 1, data: [{ id: 'ref_1', amount: 100000, status: 'succeeded' }] },
			});
			let res = await client.statusCheck('REQ10', ord, credential);
			expect(res.data.status_code).toBe('REFUNDED');

			// Partial refund (40000 of 100000).
			axios.post.mockResolvedValueOnce({
				data: { count: 1, total_count: 1, data: [{ id: 'ref_1', amount: 40000, status: 'succeeded' }] },
			});
			res = await client.statusCheck('REQ11', ord, credential);
			expect(res.data.status_code).toBe('PARTIAL_REFUNDED');
		});

		it('falls back to payment status when the list refunds API errors', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValueOnce({ data: payment });
			axios.post.mockRejectedValueOnce(new Error('refunds list api down'));

			const res = await client.statusCheck('REQ12', { ...baseOrder, temp_order_id: 'pay_ABC123' }, credential);

			expect(res.data.status_code).toBe('succeeded');
			expect(res.data.refund_status).toBeUndefined();
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'succeeded' }));
		});

		it('falls back to payment status when the list refunds API returns no refunds', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValueOnce({ data: payment });
			axios.post.mockResolvedValueOnce({ data: { count: 0, total_count: 0, data: [] } });

			const res = await client.statusCheck('REQ13', { ...baseOrder, temp_order_id: 'pay_ABC123' }, credential);

			expect(res.data.status_code).toBe('succeeded');
			expect(res.data.refund_status).toBeUndefined();
		});
	});
});
