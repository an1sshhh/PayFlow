const { Gr4vySeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn(() => 1000) }));

describe('Gr4vySeamlessClient', () => {
	let client;
	const reqId = 'REQ-G4-SL';
	const credential = {
		GR4VY_ID: 'payflow',
		API_TOKEN: 'tok_test_123',
	};
	const order = {
		_id: 'OID-G4-SL-1',
		trans_id: 'TXN-G4-SL-1',
		curr_code: 'USD',
		amount: 49.99,
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_email: 'jd@example.com',
		customer_mobile: '9999999999',
		temp_order_id: 'tr_1',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/28',
				card_cvv: '123',
				card_holder_name: 'John Doe',
			},
		},
	};

	beforeEach(() => {
		client = new Gr4vySeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment methods without calling Gr4vy', async () => {
			const ord = { ...order, payment_method_details: { type: 'UPI' } };

			const res = await client.createOrder(reqId, ord, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toContain('CARD only');
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns success and hands back to the response handler on capture_succeeded', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'tr_1', status: 'capture_succeeded' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID-G4-SL-1');
			// Raw card sent S2S with amount in MINOR units, expiry 'MM/YY'.
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.payflow.gr4vy.app/transactions',
				expect.objectContaining({
					amount: 4999,
					currency: 'USD',
					intent: 'capture',
					payment_method: expect.objectContaining({
						method: 'card',
						number: '4111111111111111',
						expiration_date: '12/28',
						security_code: '123',
					}),
				}),
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer tok_test_123' }) })
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'tr_1' });
		});

		it('redirects to the approval_url when buyer approval (3DS) is pending', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'tr_2',
					status: 'buyer_approval_pending',
					payment_method: { approval_url: 'https://api.payflow.gr4vy.app/redirect/3ds/tr_2' },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://api.payflow.gr4vy.app/redirect/3ds/tr_2');
		});

		it('persists an ACQUIRER failure_reason on a synchronous decline', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'tr_3',
					status: 'authorization_declined',
					error_code: 'card_declined',
					raw_response_description: 'Insufficient funds',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'card_declined',
						message: 'Insufficient funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a buyer cancellation as USER', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'tr_4', status: 'cancelled' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'USER', step: 'CREATE_ORDER' }) }
			);
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, {});

			expect(res.status).toBe(false);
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
	});

	describe('statusCheck', () => {
		it('returns success for an authorised transaction', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'tr_1', status: 'authorization_succeeded', external_identifier: 'TXN-G4-SL-1' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('authorization_succeeded');
			expect(res.data.payment_id).toBe('tr_1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a 3DS-related failure with step 3DS', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'tr_5',
					status: 'authorization_failed',
					error_code: 'three_ds_failed',
					raw_response_description: '3DS authentication failed',
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('three_ds_failed');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('returns a classified failure when temp_order_id is missing', async () => {
			const res = await client.statusCheck(reqId, { ...order, temp_order_id: undefined }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts a refund with the converted (minor-unit) amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'rf_1', status: 'succeeded' } });

			const res = await client.refund(reqId, order, credential, 4999);

			expect(res.success).toBe(true);
			expect(res.refundid).toBe('rf_1');
			expect(res.status_code).toBe('succeeded');
			expect(convertRefundAmount).toHaveBeenCalledWith(4999, 'GR4VY', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.payflow.gr4vy.app/transactions/tr_1/refunds',
				{ amount: 1000 },
				expect.any(Object)
			);
		});

		it('returns a failure envelope when the refund call fails', async () => {
			axios.post.mockRejectedValueOnce({
				response: { status: 400, data: { message: 'Refund not allowed' } },
			});

			const res = await client.refund(reqId, order, credential, 4999);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Refund not allowed');
			expect(res.error_code).toBe(400);
		});
	});

	describe('webhook', () => {
		const crypto = require('crypto');

		it('verifies the signature and reports a captured transaction as success', async () => {
			const body = { target: { id: 'tr_1', status: 'capture_succeeded', external_identifier: 'TXN-G4-SL-1' } };
			const rawBody = JSON.stringify(body);
			const signature = crypto.createHmac('sha256', 'whsec_123').update(rawBody).digest('hex');

			const res = await client.webhook({
				headers: { 'x-gr4vy-signature': signature },
				rawBody,
				body,
				credential: { WEBHOOK_SECRET: 'whsec_123' },
			});

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_ref).toBe('TXN-G4-SL-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('does not verify without a matching signature', async () => {
			const body = { target: { id: 'tr_1', status: 'capture_succeeded' } };

			const res = await client.webhook({
				headers: { 'x-gr4vy-signature': 'bad' },
				rawBody: JSON.stringify(body),
				body,
				credential: { WEBHOOK_SECRET: 'whsec_123' },
			});

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
