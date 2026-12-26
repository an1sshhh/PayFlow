const { StripeNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => Math.round(amt * 100)),
}));

describe('StripeNonSeamlessClient', () => {
	let client;

	const credential = {
		SECRET_KEY: 'sk_test_123',
		CHECKOUT_URL: 'https://api.stripe.com/v1/checkout/sessions',
		STATUS_URL: 'https://api.stripe.com/v1/checkout/sessions',
		REFUND_URL: 'https://api.stripe.com/v1/refunds',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 200,
		curr_code: 'INR',
		customer_email: 'a@example.com',
		desc: 'Test Pay',
		payment_method_details: { type: 'CARD' },
	};

	beforeEach(() => {
		client = new StripeNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a checkout session and redirects to its url', async () => {
			jest
				.spyOn(client, 'createCheckoutSession')
				.mockResolvedValueOnce({ id: 'cs_1', url: 'https://checkout.stripe/pay/cs_1' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'cs_1' });
			expect(res).toEqual({
				success: true,
				render_type: viewTypes.REDIRECT,
				render_data: { action_url: 'https://checkout.stripe/pay/cs_1' },
				action_url: 'https://checkout.stripe/pay/cs_1',
			});
		});

		it('builds line_items with minor-unit amount', async () => {
			const sp = jest.spyOn(client, 'createCheckoutSession').mockResolvedValueOnce({ id: 'cs_2', url: 'https://go' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const sessionArg = sp.mock.calls[0][0];
			expect(sessionArg.mode).toBe('payment');
			expect(sessionArg.line_items[0].price_data.unit_amount).toBe(Math.round(baseOrder.amount * 100));
			expect(sessionArg.line_items[0].price_data.currency).toBe('inr');
		});

		it('returns error render when session has no url', async () => {
			jest.spyOn(client, 'createCheckoutSession').mockResolvedValueOnce({ id: 'cs_3' });
			const res = await client.createOrder('REQ3', baseOrder, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
		});

		it('persists OUR_END failure_reason when the session has no url', async () => {
			jest.spyOn(client, 'createCheckoutSession').mockResolvedValueOnce({ id: 'cs_4' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ10', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_FAILED',
						message: 'Stripe checkout session creation failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on an invalid_request_error exception', async () => {
			const err = new Error('Bad request');
			err.response = {
				status: 400,
				data: {
					error: {
						type: 'invalid_request_error',
						code: 'parameter_invalid_empty',
						message: 'You must provide a currency.',
					},
				},
			};
			jest.spyOn(client, 'createCheckoutSession').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ11', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'parameter_invalid_empty',
						message: 'You must provide a currency.',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason when createCheckoutSession throws without a Stripe error body', async () => {
			jest.spyOn(client, 'createCheckoutSession').mockRejectedValueOnce(new Error('Network Error'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ12', baseOrder, {}, credential);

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

	describe('createCheckoutSession', () => {
		it('posts form-encoded body with bearer auth', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'cs_x', url: 'https://u' } });

			const order = { _id: 'OID_LOG', trans_id: 'TXN_LOG' };
			const res = await client.createCheckoutSession({ mode: 'payment' }, credential, 'idem_1', 'REQ_LOG', order);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.CHECKOUT_URL);
			expect(new URLSearchParams(body).toString()).toContain('mode=payment');
			expect(cfg.headers).toEqual(
				expect.objectContaining({
					Authorization: 'Bearer sk_test_123',
					'Idempotency-Key': 'idem_1',
				})
			);
			// reqId + order let the axios logger emit ACQ_STRIPE_NSL_Create_Req/Res.
			expect(cfg.metadata).toEqual(expect.objectContaining({ reqId: 'REQ_LOG', order, steps: Steps.createOrder }));
			expect(res).toEqual({ id: 'cs_x', url: 'https://u' });
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload from a session', async () => {
			const order = { ...baseOrder, temp_order_id: 'cs_100' };
			const s = { id: 'cs_100', payment_status: 'paid', payment_intent: 'pi_9', metadata: { trans_id: 'TXN_001' } };
			axios.get.mockResolvedValueOnce({ data: s });

			const res = await client.statusCheck('REQ4', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.STATUS_URL}/cs_100`,
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('paid');
			expect(res.data.payment_id).toBe('pi_9');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('returns USER failure_* fields on an expired session', async () => {
			const order = { ...baseOrder, temp_order_id: 'cs_101' };
			axios.get.mockResolvedValueOnce({
				data: { id: 'cs_101', status: 'expired', payment_status: 'unpaid' },
			});

			const res = await client.statusCheck('REQ13', order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('unpaid');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_code: 'session_expired',
					failure_message: 'Stripe checkout session expired before the customer completed payment',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields on an open (pending) session', async () => {
			const order = { ...baseOrder, temp_order_id: 'cs_102' };
			axios.get.mockResolvedValueOnce({
				data: { id: 'cs_102', status: 'open', payment_status: 'unpaid' },
			});

			const res = await client.statusCheck('REQ14', order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});
	});

	describe('refund', () => {
		it('resolves the payment intent then posts a refund', async () => {
			const order = { ...baseOrder, temp_order_id: 'cs_200' };
			axios.get.mockResolvedValueOnce({ data: { id: 'cs_200', payment_intent: 'pi_200' } });
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { id: 'rf_1', status: 'pending' } });

			const res = await client.refund('REQ5', order, credential, 200);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe(credential.REFUND_URL);
			expect(new URLSearchParams(body).toString()).toContain('payment_intent=pi_200');
			expect(new URLSearchParams(body).toString()).toContain('amount=20000');
			expect(res).toEqual({
				success: true,
				status_code: 'REFUND_PENDING',
				refundid: 'rf_1',
				raw_response: { id: 'rf_1', status: 'pending' },
			});
		});

		it('maps Stripe refund statuses onto generic refund codes', async () => {
			const order = { ...baseOrder, temp_order_id: 'cs_201' };
			for (const [stripeStatus, expected] of [
				['succeeded', 'REFUND_SUCCESS'],
				['requires_action', 'REFUND_PENDING'],
				['failed', 'REFUND_FAILED'],
				['canceled', 'REFUND_FAILED'],
			]) {
				axios.get.mockResolvedValueOnce({ data: { id: 'cs_201', payment_intent: 'pi_201' } });
				convertRefundAmount.mockReturnValueOnce(100);
				axios.post.mockResolvedValueOnce({ data: { id: 'rf_2', status: stripeStatus } });
				const res = await client.refund('REQ_MAP', order, credential, 100);
				expect(res.status_code).toBe(expected);
			}
		});

		it('returns error when payment intent cannot be resolved', async () => {
			const order = { ...baseOrder, temp_order_id: 'cs_300' };
			axios.get.mockResolvedValueOnce({ data: { id: 'cs_300' } });

			const res = await client.refund('REQ6', order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/resolve PaymentIntent/);
		});
	});

	describe('webhook', () => {
		it('normalizes a checkout.session.completed event', async () => {
			const event = {
				type: 'checkout.session.completed',
				data: {
					object: {
						id: 'cs_400',
						payment_status: 'paid',
						payment_intent: 'pi_400',
						metadata: { trans_id: 'TXN_001' },
					},
				},
			};
			const res = await client.webhook({ body: event });
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pi_400');
			expect(res.data.status_code).toBe('paid');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds USER failure_* fields on checkout.session.expired events', async () => {
			const event = {
				type: 'checkout.session.expired',
				data: {
					object: { id: 'cs_500', status: 'expired', payment_status: 'unpaid', metadata: { trans_id: 'TXN_001' } },
				},
			};

			const res = await client.webhook({ body: event });

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_code: 'session_expired',
					failure_step: 'WEBHOOK',
				})
			);
		});

		it('adds ACQUIRER failure_* fields on checkout.session.async_payment_failed events', async () => {
			const event = {
				type: 'checkout.session.async_payment_failed',
				data: {
					object: { id: 'cs_501', status: 'complete', payment_status: 'unpaid', metadata: { trans_id: 'TXN_001' } },
				},
			};

			const res = await client.webhook({ body: event });

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'async_payment_failed',
					failure_step: 'WEBHOOK',
				})
			);
		});

		it('adds ACQUIRER failure_* fields on payment_intent.payment_failed events', async () => {
			const event = {
				type: 'payment_intent.payment_failed',
				data: {
					object: {
						id: 'pi_502',
						status: 'requires_payment_method',
						metadata: { trans_id: 'TXN_001' },
						last_payment_error: {
							type: 'card_error',
							code: 'card_declined',
							decline_code: 'do_not_honor',
							message: 'Your card was declined.',
						},
					},
				},
			};

			const res = await client.webhook({ body: event });

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'do_not_honor',
					failure_message: 'Your card was declined.',
					failure_step: 'WEBHOOK',
				})
			);
		});
	});
});
