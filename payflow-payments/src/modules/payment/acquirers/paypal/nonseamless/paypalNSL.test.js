const { PaypalNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../database/models/refundModel.js', () => ({ find: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('PaypalNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PP-NSL';
	const credential = {
		CLIENT_ID: 'client_abc',
		CLIENT_SECRET: 'secret_xyz',
		WEBHOOK_ID: 'WH-1',
		BASE_URL: 'https://api-m.sandbox.paypal.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'usd',
		amount: 499.0,
		merchant_order_token: 'MORD-1',
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new PaypalNonSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({ acknowledged: true });
		Refund.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
	});

	describe('createOrder', () => {
		it('redirects to the PayPal approve link when the order is created', async () => {
			// 1st post = OAuth token, 2nd post = create order
			axios.post.mockResolvedValueOnce({ data: { access_token: 'AT-1' } }).mockResolvedValueOnce({
				data: {
					id: 'PP-ORDER-1',
					status: 'CREATED',
					links: [
						{ rel: 'self', href: 'https://api-m.sandbox.paypal.com/v2/checkout/orders/PP-ORDER-1' },
						{ rel: 'approve', href: 'https://www.sandbox.paypal.com/checkoutnow?token=PP-ORDER-1' },
					],
				},
			});

			const res = await client.createOrder(reqId, order, { name: 'Acme' }, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://www.sandbox.paypal.com/checkoutnow?token=PP-ORDER-1');
			expect(res.render_data.method).toBe('GET');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PP-ORDER-1' });

			// amount must be a MAJOR-units 2dp string and currency upper-cased.
			const createBody = axios.post.mock.calls[1][1];
			expect(createBody.intent).toBe('CAPTURE');
			expect(createBody.purchase_units[0].amount).toEqual({ currency_code: 'USD', value: '499.00' });
		});

		it('fails with OUR_END failure_reason when credentials are missing (no token call)', async () => {
			const res = await client.createOrder(reqId, order, null, { CLIENT_ID: '', CLIENT_SECRET: '' });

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

		it('classifies a missing approve link as an ACQUIRER failure', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } })
				.mockResolvedValueOnce({ data: { id: 'PP-ORDER-1', status: 'CREATED', links: [{ rel: 'self', href: 'x' }] } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', step: 'CREATE_ORDER' }) }
			);
		});
	});

	describe('statusCheck', () => {
		it('captures an APPROVED order and returns success with the capture id', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } }) // token
				.mockResolvedValueOnce({
					// capture
					data: {
						id: 'PP-ORDER-1',
						status: 'COMPLETED',
						purchase_units: [{ reference_id: 'TXN-1', payments: { captures: [{ id: 'CAP-1', status: 'COMPLETED' }] } }],
					},
				});
			axios.get.mockResolvedValueOnce({ data: { id: 'PP-ORDER-1', status: 'APPROVED' } });

			const ord = { ...order, callbackdata: { token: 'PP-ORDER-1', PayerID: 'PAYER-1' } };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('COMPLETED');
			expect(res.data.payment_id).toBe('CAP-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.payment_status).toEqual(
				expect.objectContaining({ status_code: 'COMPLETED', payment_id: 'CAP-1' })
			);
			expect(res.data.refund_status).toBeUndefined();
			expect(Refund.find).toHaveBeenCalledWith({ trans_id: ord.trans_id });
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'CAP-1' });
		});

		it('returns refund_status (refund wins) when a completed refund exists', async () => {
			// 1st post = token for status check; 2nd post = token for refund fetch.
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } })
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } });
			// 1st get = order status; 2nd get = refund details.
			axios.get
				.mockResolvedValueOnce({
					data: {
						id: 'PP-ORDER-1',
						status: 'COMPLETED',
						purchase_units: [{ reference_id: 'TXN-1', payments: { captures: [{ id: 'CAP-1', status: 'COMPLETED' }] } }],
					},
				})
				.mockResolvedValueOnce({
					data: {
						id: 'REF-1',
						status: 'COMPLETED',
						amount: { value: '499.00', currency_code: 'USD' },
						status_details: { reason: 'REFUNDED' },
					},
				});
			Refund.find.mockReturnValue({
				lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: 'REF-1' }]),
			});

			const ord = { ...order, amount: 49900, callbackdata: { token: 'PP-ORDER-1', PayerID: 'PAYER-1' } };
			const res = await client.statusCheck(reqId, ord, credential);

			// Refund wins: status_code is the mapped internal code.
			expect(res.data.payment_status).toBeDefined();
			expect(res.data.refund_status).toEqual(
				expect.objectContaining({
					status_code: 'REFUNDED',
					payment_id: 'REF-1',
					refund_id: 'REF-1',
					payment_type: 'refund',
				})
			);
			expect(res.data.status_code).toBe('REFUNDED');
			expect(res.data.payment_type).toBe('refund');
			// Full refund data in raw_response.
			expect(res.data.refund_status.raw_response).toHaveLength(1);
			// Refund details fetched via GET /v2/payments/refunds/{id}.
			expect(axios.get.mock.calls[1][0]).toBe('https://api-m.sandbox.paypal.com/v2/payments/refunds/REF-1');
		});

		it('maps a partial refund to PARTIAL_REFUNDED', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } })
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } });
			axios.get
				.mockResolvedValueOnce({
					data: {
						id: 'PP-ORDER-1',
						status: 'COMPLETED',
						purchase_units: [{ reference_id: 'TXN-1', payments: { captures: [{ id: 'CAP-1', status: 'COMPLETED' }] } }],
					},
				})
				.mockResolvedValueOnce({
					data: { id: 'REF-1', status: 'COMPLETED', amount: { value: '200.00', currency_code: 'USD' } },
				});
			Refund.find.mockReturnValue({
				lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: 'REF-1' }]),
			});

			const ord = { ...order, amount: 49900, callbackdata: { token: 'PP-ORDER-1' } };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.data.refund_status.status_code).toBe('PARTIAL_REFUNDED');
		});

		it('maps PENDING / FAILED refunds to REFUND_PENDING / REFUND_FAILED', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } })
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } });
			axios.get
				.mockResolvedValueOnce({
					data: {
						id: 'PP-ORDER-1',
						status: 'COMPLETED',
						purchase_units: [{ reference_id: 'TXN-1', payments: { captures: [{ id: 'CAP-1', status: 'COMPLETED' }] } }],
					},
				})
				.mockResolvedValueOnce({
					data: { id: 'REF-1', status: 'PENDING', amount: { value: '499.00', currency_code: 'USD' } },
				});
			Refund.find.mockReturnValue({
				lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: 'REF-1' }]),
			});

			const ord = { ...order, amount: 49900, callbackdata: { token: 'PP-ORDER-1' } };
			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.data.refund_status.status_code).toBe('REFUND_PENDING');

			// FAILED refund.
			jest.clearAllMocks();
			Refund.find.mockReturnValue({
				lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: 'REF-1' }]),
			});
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } })
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } });
			axios.get
				.mockResolvedValueOnce({
					data: {
						id: 'PP-ORDER-1',
						status: 'COMPLETED',
						purchase_units: [{ reference_id: 'TXN-1', payments: { captures: [{ id: 'CAP-1', status: 'COMPLETED' }] } }],
					},
				})
				.mockResolvedValueOnce({
					data: { id: 'REF-1', status: 'FAILED', amount: { value: '499.00', currency_code: 'USD' } },
				});

			const res2 = await client.statusCheck(reqId, ord, credential);
			expect(res2.data.refund_status.status_code).toBe('REFUND_FAILED');
		});

		it('falls back to payment status when the refund API fails', async () => {
			// token for status check + token for refund fetch.
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } })
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'PP-ORDER-1',
					status: 'COMPLETED',
					purchase_units: [{ reference_id: 'TXN-1', payments: { captures: [{ id: 'CAP-1', status: 'COMPLETED' }] } }],
				},
			});
			Refund.find.mockReturnValue({
				lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: 'REF-1' }]),
			});
			// Refund GET rejects -> fetchRefundStatus returns null.
			axios.get.mockRejectedValueOnce(new Error('REFUND_API_DOWN'));

			const ord = { ...order, amount: 49900, callbackdata: { token: 'PP-ORDER-1' } };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.data.status_code).toBe('COMPLETED');
			expect(res.data.refund_status).toBeUndefined();
		});

		it('returns payment status only when refund records have no acq_refund_id', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'AT-1' } }); // status-check token only
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'PP-ORDER-1',
					status: 'COMPLETED',
					purchase_units: [{ reference_id: 'TXN-1', payments: { captures: [{ id: 'CAP-1', status: 'COMPLETED' }] } }],
				},
			});
			Refund.find.mockReturnValue({
				lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: '' }]),
			});

			const ord = { ...order, amount: 49900, callbackdata: { token: 'PP-ORDER-1' } };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.data.status_code).toBe('COMPLETED');
			expect(res.data.refund_status).toBeUndefined();
			expect(axios.get).toHaveBeenCalledTimes(1);
		});

		it('classifies a declined capture (INSTRUMENT_DECLINED) as ACQUIRER', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } }) // token
				.mockRejectedValueOnce({
					// capture rejects with 422
					response: {
						data: {
							name: 'UNPROCESSABLE_ENTITY',
							details: [
								{
									issue: 'INSTRUMENT_DECLINED',
									description: 'The instrument presented was declined by the processor.',
								},
							],
						},
					},
				});
			axios.get.mockResolvedValueOnce({ data: { id: 'PP-ORDER-1', status: 'APPROVED' } });

			const ord = { ...order, callbackdata: { token: 'PP-ORDER-1', PayerID: 'PAYER-1' } };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('INSTRUMENT_DECLINED');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure when no order reference is present (no token call)', async () => {
			const ord = { ...order, callbackdata: {}, temp_order_id: undefined };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.post).not.toHaveBeenCalled();
			expect(axios.get).not.toHaveBeenCalled();
		});

		it('classifies a buyer who never approved (CREATED) as USER', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'AT-1' } }); // token only
			axios.get.mockResolvedValueOnce({ data: { id: 'PP-ORDER-1', status: 'CREATED' } });

			const ord = { ...order, callbackdata: { token: 'PP-ORDER-1' } };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			// capture should not have been attempted
			expect(axios.post).toHaveBeenCalledTimes(1);
		});
	});

	describe('webhook', () => {
		it('marks a verified COMPLETED capture event as success', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } }) // token
				.mockResolvedValueOnce({ data: { verification_status: 'SUCCESS' } }); // verify

			const res = await client.webhook(
				reqId,
				{
					headers: {
						'paypal-transmission-id': 'T-1',
						'paypal-transmission-sig': 'SIG',
						'paypal-transmission-time': '2026-07-08T00:00:00Z',
						'paypal-cert-url': 'https://api.paypal.com/cert',
						'paypal-auth-algo': 'SHA256withRSA',
					},
					body: { event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'CAP-1', status: 'COMPLETED' } },
				},
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('CAP-1');
		});

		it('rejects an event that fails signature verification', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } })
				.mockResolvedValueOnce({ data: { verification_status: 'FAILURE' } });

			const res = await client.webhook(
				reqId,
				{ headers: {}, body: { resource: { id: 'CAP-1', status: 'COMPLETED' } } },
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
