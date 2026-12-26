const { HyperswitchNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../database/models/refundModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn(() => 4999) }));

describe('HyperswitchNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-HS-NSL';
	const credential = {
		API_KEY: 'snd_hs_key',
		PROFILE_ID: 'pro_abcdef123456',
		BASE_URL: 'https://sandbox.hyperswitch.io',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'usd',
		amount: 49.99,
		customer_email: 'jd@example.com',
		desc: 'Test order',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new HyperswitchNonSeamlessClient();
		jest.clearAllMocks();
		// Default: no refund record exists for the order → existing payment flow.
		Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
	});

	describe('createOrder', () => {
		it('redirects to the hosted checkout when the payment is created', async () => {
			axios.post.mockResolvedValueOnce({
				data: { payment_id: 'pay_1', client_secret: 'pay_1_secret_x', status: 'requires_payment_method' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.method).toBe('GET');
			expect(res.render_data.action_url).toContain('payment_id=pay_1');
			expect(res.render_data.action_url).toContain('client_secret=pay_1_secret_x');
			expect(res.acquirer_type).toBe('HYPERSWITCH_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'pay_1' });

			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.hyperswitch.io/payments');
			expect(payload.amount).toBe(4999); // minor units
			expect(payload.currency).toBe('USD');
			expect(payload.confirm).toBe(false);
			expect(payload.profile_id).toBe('pro_abcdef123456');
			expect(payload.return_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(axios.post.mock.calls[0][2].headers['api-key']).toBe('snd_hs_key');
		});

		it('prefers the returned next_action redirect over the built hosted URL', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					payment_id: 'pay_2',
					client_secret: 'pay_2_secret_x',
					status: 'requires_customer_action',
					next_action: { type: 'redirect_to_url', redirect_to_url: 'https://hs.example.com/redirect/pay_2' },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_data.action_url).toBe('https://hs.example.com/redirect/pay_2');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, {});

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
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

		it('classifies a HyperSwitch API error body as ACQUIRER on a processing error', async () => {
			axios.post.mockRejectedValueOnce({
				response: {
					status: 400,
					data: { error: { type: 'connector_error', code: 'CE_00', message: 'Connector declined the payment' } },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'CE_00',
						message: 'Connector declined the payment',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a succeeded payment without failure fields', async () => {
			axios.get.mockResolvedValueOnce({
				data: { payment_id: 'pay_1', status: 'succeeded', connector_transaction_id: 'ctx_1' },
			});
			axios.post.mockResolvedValueOnce({ data: { count: 0, total_count: 0, data: [] } });
			const ord = { ...order, temp_order_id: 'pay_1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('succeeded');
			expect(res.data.payment_id).toBe('ctx_1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'ctx_1' });
			expect(axios.get).toHaveBeenCalledWith('https://sandbox.hyperswitch.io/payments/pay_1', expect.any(Object));
			// payment_status is always returned; refund_status stays optional.
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'succeeded' }));
			expect(res.data.refund_status).toBeUndefined();
		});

		it('classifies a failed payment as ACQUIRER with the connector error', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					payment_id: 'pay_2',
					status: 'failed',
					error_code: 'card_declined',
					error_message: 'Card declined by issuer',
				},
			});
			const ord = { ...order, temp_order_id: 'pay_2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('card_declined');
			expect(res.data.failure_message).toBe('Card declined by issuer');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a cancelled payment as USER', async () => {
			axios.get.mockResolvedValueOnce({ data: { payment_id: 'pay_3', status: 'cancelled' } });
			const ord = { ...order, temp_order_id: 'pay_3' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Payment cancelled by customer');
		});

		it('returns OUR_END failure when no payment reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, temp_order_id: null }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('statusCheck with existing refund record', () => {
		const refundRecord = { trans_id: order.trans_id, acq_refund_id: 'ref_1', status: 'REFUND_PENDING' };
		const payment = {
			payment_id: 'pay_1',
			status: 'succeeded',
			connector_transaction_id: 'ctx_1',
		};

		it('calls both APIs and returns refund status when a refund exists', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValueOnce({ data: payment });
			axios.post.mockResolvedValueOnce({
				data: {
					count: 1,
					total_count: 1,
					data: [{ id: 'ref_1', payment_id: 'pay_1', amount: 1000, status: 'succeeded' }],
				},
			});

			const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'pay_1' }, credential);

			expect(res.success).toBe(true);
			// Refund status wins for status_code / payment_type / message.
			expect(res.data.status_code).toBe('REFUNDED');
			expect(res.data.payment_type).toBe('refund');
			expect(res.data.refund_status).toEqual(expect.objectContaining({ status_code: 'REFUNDED', refund_id: 'ref_1' }));
			// payment_status always present with the payment data.
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'succeeded' }));
			// List refunds API called with payment_id + start_time.
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.hyperswitch.io/refunds/list');
			expect(payload.payment_id).toBe('pay_1');
			expect(payload.start_time).toBeDefined();
		});

		it('prefers the refund matching the persisted acq_refund_id when multiple refunds exist', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValueOnce({ data: payment });
			axios.post.mockResolvedValueOnce({
				data: {
					count: 2,
					total_count: 2,
					data: [
						{ id: 'ref_0', payment_id: 'pay_1', amount: 500, status: 'succeeded' },
						{ id: 'ref_1', payment_id: 'pay_1', amount: 500, status: 'pending' },
					],
				},
			});

			const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'pay_1' }, credential);

			// Persisted acq_refund_id (ref_1) is pending → REFUND_PENDING wins.
			expect(res.data.status_code).toBe('REFUND_PENDING');
			expect(res.data.refund_status.refund_id).toBe('ref_1');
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
					data: { count: 1, total_count: 1, data: [{ id: 'ref_1', amount: 1000, status: native }] },
				});
				const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'pay_1' }, credential);
				expect(res.data.status_code).toBe(internal);
			}
		});

		it('maps a full refund to REFUNDED and a partial refund to PARTIAL_REFUNDED', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValue({ data: payment });
			// order.amount and refund amounts are both in MINOR units (DB stores
			// minor; buildStatusResponse divides by 100 for the API response).
			const ord = { ...order, amount: 4999, temp_order_id: 'pay_1' };

			// Full refund (4999 of 4999).
			axios.post.mockResolvedValueOnce({
				data: { count: 1, total_count: 1, data: [{ id: 'ref_1', amount: 4999, status: 'succeeded' }] },
			});
			let res = await client.statusCheck(reqId, ord, credential);
			expect(res.data.status_code).toBe('REFUNDED');

			// Partial refund (2000 of 4999).
			axios.post.mockResolvedValueOnce({
				data: { count: 1, total_count: 1, data: [{ id: 'ref_1', amount: 2000, status: 'succeeded' }] },
			});
			res = await client.statusCheck(reqId, ord, credential);
			expect(res.data.status_code).toBe('PARTIAL_REFUNDED');
		});

		it('falls back to payment status when the list refunds API errors', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValueOnce({ data: payment });
			axios.post.mockRejectedValueOnce(new Error('refunds list api down'));

			const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'pay_1' }, credential);

			expect(res.data.status_code).toBe('succeeded');
			expect(res.data.refund_status).toBeUndefined();
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'succeeded' }));
		});

		it('falls back to payment status when the list refunds API returns no refunds', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValueOnce({ data: payment });
			axios.post.mockResolvedValueOnce({ data: { count: 0, total_count: 0, data: [] } });

			const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'pay_1' }, credential);

			expect(res.data.status_code).toBe('succeeded');
			expect(res.data.refund_status).toBeUndefined();
		});
	});

	describe('refund', () => {
		it('posts the converted amount against the payment id', async () => {
			axios.post.mockResolvedValueOnce({ data: { refund_id: 'ref_1', status: 'pending' } });
			const ord = { ...order, temp_order_id: 'pay_1' };

			const res = await client.refund(reqId, ord, credential, 49.99);

			expect(res.success).toBe(true);
			expect(res.refundid).toBe('ref_1');
			expect(res.status_code).toBe('pending');
			expect(convertRefundAmount).toHaveBeenCalledWith(49.99, 'HYPERSWITCH', 'NSL');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.hyperswitch.io/refunds');
			expect(payload).toEqual({ payment_id: 'pay_1', amount: 4999 });
		});

		it('returns the API error on a failed refund', async () => {
			axios.post.mockRejectedValueOnce({
				response: { status: 400, data: { error: { code: 'RE_01', message: 'Refund amount exceeds payment' } } },
			});

			const res = await client.refund(reqId, { ...order, temp_order_id: 'pay_1' }, credential, 49.99);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Refund amount exceeds payment');
			expect(res.error_code).toBe(400);
		});
	});

	describe('webhook', () => {
		const crypto = require('crypto');

		it('verifies a valid HMAC-SHA512 signature and maps a succeeded payment', async () => {
			const body = { content: { object: { payment_id: 'pay_1', status: 'succeeded' } } };
			const rawBody = JSON.stringify(body);
			const signature = crypto.createHmac('sha512', 'whsec_1').update(rawBody).digest('hex');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-webhook-signature-512': signature }, rawBody, body },
				{ WEBHOOK_SECRET: 'whsec_1' }
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('succeeded');
			expect(res.data.payment_ref).toBe('pay_1');
		});

		it('rejects a tampered signature', async () => {
			const body = { content: { object: { payment_id: 'pay_1', status: 'succeeded' } } };

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-webhook-signature-512': 'deadbeef' }, rawBody: JSON.stringify(body), body },
				{ WEBHOOK_SECRET: 'whsec_1' }
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});

		it('classifies a verified failed payment as ACQUIRER', async () => {
			const body = {
				content: {
					object: {
						payment_id: 'pay_2',
						status: 'failed',
						error_code: 'card_declined',
						error_message: 'Do not honour',
					},
				},
			};
			const rawBody = JSON.stringify(body);
			const signature = crypto.createHmac('sha512', 'whsec_1').update(rawBody).digest('hex');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-webhook-signature-512': signature }, rawBody, body },
				{ WEBHOOK_SECRET: 'whsec_1' }
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('card_declined');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
