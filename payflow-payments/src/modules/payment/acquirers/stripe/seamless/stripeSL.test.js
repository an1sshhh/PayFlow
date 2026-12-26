const { StripeSeamlessClient } = require('./index.js');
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

describe('StripeSeamlessClient', () => {
	let client;

	const credential = {
		SECRET_KEY: 'sk_test_123',
		ORDER_URL: 'https://api.stripe.com/v1/payment_intents',
		STATUS_URL: 'https://api.stripe.com/v1/payment_intents',
		REFUND_URL: 'https://api.stripe.com/v1/refunds',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 12345, // minor units, as createSeamlessPayment passes it
		curr_code: 'INR',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		desc: 'Test Pay',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4242424242424242',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	// Re-requires the client with config.environment set to `env` (the client
	// reads it at require time), restoring the default registry afterwards.
	const loadClientForEnv = (env) => {
		jest.resetModules();
		jest.doMock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com', environment: env }));
		const { StripeSeamlessClient: EnvClient } = require('./index.js');
		jest.dontMock('../../../../../config.js');
		return EnvClient;
	};

	beforeEach(() => {
		client = new StripeSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('CARD requires_action -> redirects to the 3DS url and saves temp_order_id', async () => {
			jest.spyOn(client, 'createPaymentIntent').mockResolvedValueOnce({
				id: 'pi_1',
				status: 'requires_action',
				next_action: { redirect_to_url: { url: 'https://3ds.stripe/redirect' } },
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'pi_1' });
			expect(res).toEqual({
				success: true,
				render_type: viewTypes.REDIRECT,
				render_data: { action_url: 'https://3ds.stripe/redirect' },
				action_url: 'https://3ds.stripe/redirect',
			});
		});

		it('CARD succeeded -> redirects to our response handler', async () => {
			jest.spyOn(client, 'createPaymentIntent').mockResolvedValueOnce({ id: 'pi_2', status: 'succeeded' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ2', baseOrder, {}, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
		});

		it('sends amount in minor units and confirm=true', async () => {
			const sp = jest.spyOn(client, 'createPaymentIntent').mockResolvedValueOnce({ id: 'pi_3', status: 'succeeded' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			await client.createOrder('REQ3', baseOrder, {}, credential);

			// reqId + order are forwarded so the create call is logged.
			expect(sp.mock.calls[0].slice(3)).toEqual(['REQ3', baseOrder]);
			const intentArg = sp.mock.calls[0][0];
			// Minor units passed through unchanged (12345 = 123.45), never multiplied.
			expect(intentArg.amount).toBe(12345);
			expect(intentArg.confirm).toBe(true);
			expect(intentArg.payment_method_data.card.number).toBe('4242424242424242');
			expect(intentArg.payment_method_data.card.exp_month).toBe(12);
			expect(intentArg.payment_method_data.card.exp_year).toBe(2030);
			expect(intentArg.payment_method_data.card.cvc).toBe('123');
			expect(intentArg.payment_method_data.billing_details.name).toBe('A B');
		});

		it('maps test cards to Stripe test PaymentMethods in SIT/UAT and never sends the raw card', async () => {
			for (const env of ['SIT', 'UAT']) {
				const sitClient = new (loadClientForEnv(env))();
				const sp = jest
					.spyOn(sitClient, 'createPaymentIntent')
					.mockResolvedValueOnce({ id: 'pi_sit', status: 'succeeded' });

				await sitClient.createOrder('REQ_SIT', baseOrder, {}, credential);

				const intentArg = sp.mock.calls[0][0];
				expect(intentArg.payment_method).toBe('pm_card_visa');
				expect(intentArg.payment_method_data).toBeUndefined();
			}
		});

		it('rejects an unmapped card in SIT with a test-card error, without calling Stripe', async () => {
			const sitClient = new (loadClientForEnv('SIT'))();
			const sp = jest.spyOn(sitClient, 'createPaymentIntent');
			const order = {
				...baseOrder,
				payment_method_details: {
					...baseOrder.payment_method_details,
					card_details: { ...baseOrder.payment_method_details.card_details, card_number: '4111111111111111' },
				},
			};

			const res = await sitClient.createOrder('REQ_SIT2', order, {}, credential);

			expect(sp).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.render_data.message).toMatch(/supported Stripe test card/);
		});

		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };
			const res = await client.createOrder('REQ4', order, {}, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
		});

		it('returns error render on a non-actionable status', async () => {
			jest.spyOn(client, 'createPaymentIntent').mockResolvedValueOnce({
				id: 'pi_5',
				status: 'requires_payment_method',
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
		});

		it('persists ACQUIRER failure_reason on a synchronous card decline', async () => {
			jest.spyOn(client, 'createPaymentIntent').mockResolvedValueOnce({
				id: 'pi_6',
				status: 'requires_payment_method',
				last_payment_error: {
					type: 'card_error',
					code: 'card_declined',
					decline_code: 'insufficient_funds',
					message: 'Your card has insufficient funds.',
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ10', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			// First updateOne saves temp_order_id, second persists failure_reason.
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'insufficient_funds',
						message: 'Your card has insufficient funds.',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists USER failure_reason when the intent was cancelled by the customer', async () => {
			jest.spyOn(client, 'createPaymentIntent').mockResolvedValueOnce({
				id: 'pi_7',
				status: 'canceled',
				cancellation_reason: 'requested_by_customer',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ11', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'USER',
						code: 'requested_by_customer',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists ACQUIRER failure_reason with 3DS step on an authentication card_error exception', async () => {
			const err = new Error('Auth failed');
			err.response = {
				status: 402,
				data: {
					error: {
						type: 'card_error',
						code: 'payment_intent_authentication_failure',
						message: 'The provided PaymentMethod has failed authentication.',
					},
				},
			};
			jest.spyOn(client, 'createPaymentIntent').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ12', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'payment_intent_authentication_failure',
						message: 'The provided PaymentMethod has failed authentication.',
						step: '3DS',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason when createPaymentIntent throws without a Stripe error body', async () => {
			jest.spyOn(client, 'createPaymentIntent').mockRejectedValueOnce(new Error('Network Error'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ13', baseOrder, {}, credential);

			expect(res.status).toBe(false);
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

	describe('createPaymentIntent', () => {
		it('posts form-encoded body with bearer auth and idempotency key', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'pi_x', status: 'succeeded' } });

			const res = await client.createPaymentIntent({ amount: 100, currency: 'inr' }, credential, 'idem_1');

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.ORDER_URL);
			expect(new URLSearchParams(body).toString()).toContain('amount=100');
			expect(cfg.headers).toEqual(
				expect.objectContaining({
					Authorization: 'Bearer sk_test_123',
					'Content-Type': 'application/x-www-form-urlencoded',
					'Idempotency-Key': 'idem_1',
				})
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ id: 'pi_x', status: 'succeeded' });
		});

		it('passes reqId + order to the axios logger (ACQ_STRIPE_SL_Create_Req/Res) with a maskable body', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'pi_y', status: 'succeeded' } });
			const card = { number: '4242424242424242', cvc: '123' };

			await client.createPaymentIntent(
				{ amount: 100, payment_method_data: { card } },
				credential,
				'idem_2',
				'REQ_LOG',
				baseOrder
			);

			const [, body, cfg] = axios.post.mock.calls[0];
			// The axios logger skips any call without metadata.order.
			expect(cfg.metadata).toEqual(
				expect.objectContaining({ reqId: 'REQ_LOG', order: baseOrder, steps: Steps.createOrder })
			);
			// Flat object (not URLSearchParams / string) so maskSensitiveData can mask PAN + CVV.
			expect(body).toEqual(
				expect.objectContaining({
					'payment_method_data[card][number]': card.number,
					'payment_method_data[card][cvc]': '123',
				})
			);
			const { maskSensitiveData } = jest.requireActual('../../../../../shared/utils/maskSensitiveData.js');
			const masked = maskSensitiveData(body);
			expect(masked['payment_method_data[card][number]']).not.toBe(card.number);
			expect(masked['payment_method_data[card][cvc]']).not.toBe('123');
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload', async () => {
			const order = { ...baseOrder, temp_order_id: 'pi_100' };
			const s = { id: 'pi_100', status: 'succeeded', metadata: { trans_id: 'TXN_001' } };
			axios.get.mockResolvedValueOnce({ data: s });

			const res = await client.statusCheck('REQ6', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://api.stripe.com/v1/payment_intents/pi_100',
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer sk_test_123' }),
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.data).toEqual({
				status_code: 'succeeded',
				payment_ref: 'TXN_001',
				payment_id: 'pi_100',
				raw_response: s,
			});
		});

		it('fails when temp_order_id is missing', async () => {
			const res = await client.statusCheck('REQ7', { ...baseOrder }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
		});

		it('returns flat failure_* fields on a declined confirm (ACQUIRER, AUTHORIZATION step)', async () => {
			const order = { ...baseOrder, temp_order_id: 'pi_101' };
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'pi_101',
					status: 'requires_payment_method',
					last_payment_error: {
						type: 'card_error',
						code: 'card_declined',
						decline_code: 'do_not_honor',
						message: 'Your card was declined.',
					},
				},
			});

			const res = await client.statusCheck('REQ14', order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('requires_payment_method');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'do_not_honor',
					failure_message: 'Your card was declined.',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('returns 3DS failure_step on an authentication failure', async () => {
			const order = { ...baseOrder, temp_order_id: 'pi_102' };
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'pi_102',
					status: 'requires_payment_method',
					last_payment_error: {
						type: 'invalid_request_error',
						code: 'payment_intent_authentication_failure',
						message: 'The provided PaymentMethod has failed authentication.',
					},
				},
			});

			const res = await client.statusCheck('REQ15', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_code: 'payment_intent_authentication_failure',
					failure_step: '3DS',
				})
			);
		});

		it('returns USER failure_* fields on a customer-cancelled intent', async () => {
			const order = { ...baseOrder, temp_order_id: 'pi_103' };
			axios.get.mockResolvedValueOnce({
				data: { id: 'pi_103', status: 'canceled', cancellation_reason: 'requested_by_customer' },
			});

			const res = await client.statusCheck('REQ16', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_code: 'requested_by_customer',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields on a pending requires_action intent', async () => {
			const order = { ...baseOrder, temp_order_id: 'pi_104' };
			axios.get.mockResolvedValueOnce({
				data: { id: 'pi_104', status: 'requires_action' },
			});

			const res = await client.statusCheck('REQ17', order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('does not add failure_* fields on an unconfirmed requires_payment_method intent', async () => {
			const order = { ...baseOrder, temp_order_id: 'pi_105' };
			axios.get.mockResolvedValueOnce({
				data: { id: 'pi_105', status: 'requires_payment_method' },
			});

			const res = await client.statusCheck('REQ18', order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});
	});

	describe('refund', () => {
		it('posts a refund with converted (minor-unit) amount', async () => {
			const order = { ...baseOrder, temp_order_id: 'pi_200' };
			convertRefundAmount.mockReturnValueOnce(5555);
			axios.post.mockResolvedValueOnce({ data: { id: 'rf_1', status: 'pending' } });

			const res = await client.refund('REQ8', order, credential, 55.55);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.REFUND_URL);
			expect(new URLSearchParams(body).toString()).toContain('payment_intent=pi_200');
			expect(new URLSearchParams(body).toString()).toContain('amount=5555');
			expect(cfg.headers).toEqual(expect.objectContaining({ 'Idempotency-Key': expect.any(String) }));
			expect(res).toEqual({
				success: true,
				status_code: 'REFUND_PENDING',
				refundid: 'rf_1',
				raw_response: { id: 'rf_1', status: 'pending' },
			});
		});

		it('maps Stripe refund statuses onto generic refund codes', async () => {
			const order = { ...baseOrder, temp_order_id: 'pi_201' };
			for (const [stripeStatus, expected] of [
				['succeeded', 'REFUND_SUCCESS'],
				['requires_action', 'REFUND_PENDING'],
				['failed', 'REFUND_FAILED'],
				['canceled', 'REFUND_FAILED'],
			]) {
				convertRefundAmount.mockReturnValueOnce(100);
				axios.post.mockResolvedValueOnce({ data: { id: 'rf_2', status: stripeStatus } });
				const res = await client.refund('REQ_MAP', order, credential, 100);
				expect(res.status_code).toBe(expected);
			}
		});

		it('returns normalized error on failure', async () => {
			const order = { ...baseOrder, temp_order_id: 'pi_300' };
			const err = new Error('Bad');
			err.response = { status: 400, data: { error: { message: 'Bad' } } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund('REQ9', order, credential, 10);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Bad');
			expect(res.error_code).toBe(400);
		});
	});

	describe('webhook', () => {
		it('normalizes a payment_intent event', async () => {
			const event = {
				type: 'payment_intent.succeeded',
				data: { object: { id: 'pi_400', status: 'succeeded', metadata: { trans_id: 'TXN_001' } } },
			};
			const res = await client.webhook({ body: event });
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('pi_400');
			expect(res.data.status_code).toBe('succeeded');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on payment_intent.payment_failed events', async () => {
			const event = {
				type: 'payment_intent.payment_failed',
				data: {
					object: {
						id: 'pi_401',
						status: 'requires_payment_method',
						metadata: { trans_id: 'TXN_001' },
						last_payment_error: {
							type: 'card_error',
							code: 'card_declined',
							decline_code: 'insufficient_funds',
							message: 'Your card has insufficient funds.',
						},
					},
				},
			};

			const res = await client.webhook({ body: event });

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'insufficient_funds',
					failure_message: 'Your card has insufficient funds.',
					failure_step: 'WEBHOOK',
				})
			);
		});

		it('adds USER failure_* fields on payment_intent.canceled events', async () => {
			const event = {
				type: 'payment_intent.canceled',
				data: {
					object: {
						id: 'pi_402',
						status: 'canceled',
						cancellation_reason: 'abandoned',
						metadata: { trans_id: 'TXN_001' },
					},
				},
			};

			const res = await client.webhook({ body: event });

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_code: 'abandoned',
					failure_step: 'WEBHOOK',
				})
			);
		});
	});
});
