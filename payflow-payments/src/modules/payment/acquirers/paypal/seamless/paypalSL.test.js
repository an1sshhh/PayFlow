const { PaypalSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../database/models/refundModel.js', () => ({ find: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => amt / 100),
}));

describe('PaypalSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PP-SL';
	const credential = {
		CLIENT_ID: 'client_abc',
		CLIENT_SECRET: 'secret_xyz',
		WEBHOOK_ID: 'WH-1',
		BASE_URL: 'https://api-m.sandbox.paypal.com',
	};
	const baseOrder = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'usd',
		amount: 499.0,
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_country: 'us',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'John Doe',
			},
		},
		callbackdata: {},
	};

	beforeEach(() => {
		client = new PaypalSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({ acknowledged: true });
		Refund.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render (no network calls)', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };
			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('COMPLETED -> success redirect to our response handler and saves capture id', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } }) // OAuth token
				.mockResolvedValueOnce({
					// create order returns already-captured order
					data: {
						id: 'PP-ORDER-1',
						status: 'COMPLETED',
						purchase_units: [{ payments: { captures: [{ id: 'CAP-1', status: 'COMPLETED' }] } }],
					},
				});

			const res = await client.createOrder(reqId, baseOrder, { name: 'Acme' }, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://merchant.example.com/core/payment/response/OID-1',
			});
			// temp_order_id saved, then acquirer_transaction_id saved.
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'PP-ORDER-1' });
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { acquirer_transaction_id: 'CAP-1' });

			// amount is a MAJOR-units 2dp string, currency upper-cased, expiry YYYY-MM,
			// SCA verification requested, PayPal-Request-Id header = trans_id.
			const createBody = axios.post.mock.calls[1][1];
			expect(createBody.intent).toBe('CAPTURE');
			expect(createBody.purchase_units[0].amount).toEqual({ currency_code: 'USD', value: '499.00' });
			expect(createBody.payment_source.card.expiry).toBe('2030-12');
			expect(createBody.payment_source.card.attributes.verification.method).toBe('SCA_WHEN_REQUIRED');
			expect(axios.post.mock.calls[1][2].headers['PayPal-Request-Id']).toBe('TXN-1');
		});

		it('PAYER_ACTION_REQUIRED -> 3DS redirect to the payer-action link', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'AT-1' } }).mockResolvedValueOnce({
				data: {
					id: 'PP-ORDER-2',
					status: 'PAYER_ACTION_REQUIRED',
					links: [
						{ rel: 'self', href: 'https://api-m.sandbox.paypal.com/v2/checkout/orders/PP-ORDER-2' },
						{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/webapps/helios?token=PP-ORDER-2' },
					],
				},
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://www.sandbox.paypal.com/webapps/helios?token=PP-ORDER-2',
			});
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'PP-ORDER-2' });
			// No failure_reason persisted for a 3DS redirect.
			expect(Order.updateOne).not.toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({ failure_reason: expect.anything() })
			);
		});

		it('capture DECLINED (INSTRUMENT_DECLINED) -> persists ACQUIRER failure_reason', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } }) // token
				.mockResolvedValueOnce({ data: { id: 'PP-ORDER-3', status: 'CREATED' } }) // create -> not yet captured
				.mockRejectedValueOnce({
					// capture rejects with a processor decline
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

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INSTRUMENT_DECLINED',
						step: 'AUTHORIZATION',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('captures an APPROVED order and returns success with the capture id', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'PP-ORDER-1', status: 'APPROVED' } });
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

			const ord = { ...baseOrder, temp_order_id: 'PP-ORDER-1' };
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

			const ord = { ...baseOrder, amount: 49900, temp_order_id: 'PP-ORDER-1' };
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

			const ord = { ...baseOrder, amount: 49900, temp_order_id: 'PP-ORDER-1' };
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

			const ord = { ...baseOrder, amount: 49900, temp_order_id: 'PP-ORDER-1' };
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

			const ord = { ...baseOrder, amount: 49900, temp_order_id: 'PP-ORDER-1' };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.data.status_code).toBe('COMPLETED');
			expect(res.data.refund_status).toBeUndefined();
		});
	});

	describe('refund', () => {
		it('refunds a captured payment via the stored capture id', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'AT-1' } }) // token
				.mockResolvedValueOnce({ data: { id: 'REF-1', status: 'COMPLETED' } }); // refund

			const ord = { ...baseOrder, acquirer_transaction_id: 'CAP-1' };
			const res = await client.refund(reqId, ord, credential, 49900);

			expect(res.success).toBe(true);
			expect(res.refundid).toBe('REF-1');
			expect(res.status_code).toBe('COMPLETED');
			expect(convertRefundAmount).toHaveBeenCalledWith(49900, 'PAYPAL', 'SL');

			// refund hits the capture-refund endpoint with a major-units string value.
			const refundUrl = axios.post.mock.calls[1][0];
			const refundBody = axios.post.mock.calls[1][1];
			expect(refundUrl).toBe('https://api-m.sandbox.paypal.com/v2/payments/captures/CAP-1/refund');
			expect(refundBody.amount).toEqual({ value: '499.00', currency_code: 'USD' });
		});

		it('fails fast when no capture id is stored on the order (no network calls)', async () => {
			const res = await client.refund(reqId, { ...baseOrder, acquirer_transaction_id: undefined }, credential, 49900);

			expect(res.success).toBe(false);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
