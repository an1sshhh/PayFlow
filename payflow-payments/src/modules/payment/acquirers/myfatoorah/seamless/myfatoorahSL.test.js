const { MyfatoorahSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('MyfatoorahSeamlessClient (Seamless)', () => {
	let client;
	const reqId = 'REQ-MF-1';
	const credential = {
		API_URL: 'https://api.myfatoorah.com/',
		API_KEY: 'key-xyz',
		PAYMENT_METHOD_ID: 10,
	};
	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TX-1',
		amount: 12.34,
		curr_code: 'kwd',
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		payment_method_details: {
			card_details: {
				card_number: '5123450000000008',
				exp_date: '12/29',
				card_cvv: '100',
				card_holder_name: 'ADA L',
			},
		},
	};

	beforeEach(() => {
		client = new MyfatoorahSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates payment and returns REDIRECT with PaymentId & PaymentURL (auto-capture=true)', async () => {
			// 1) InitiatePayment
			axios.post
				.mockResolvedValueOnce({
					data: {
						Data: {
							PaymentMethods: [
								{ CurrencyIso: 'KWD', TotalAmount: '12.34' },
								{ CurrencyIso: 'USD', TotalAmount: '40.00' },
							],
						},
					},
				})
				// 2) ExecutePayment
				.mockResolvedValueOnce({
					data: { Data: { PaymentURL: 'https://mf.pay/exec-123' } },
				})
				// 3) Card charge (PaymentURL)
				.mockResolvedValueOnce({
					data: { Data: { PaymentId: 'PID_123', PaymentURL: 'https://mf.pay/charge-123' } },
				});

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			// Call 1: InitiatePayment
			expect(axios.post).toHaveBeenNthCalledWith(
				1,
				`${credential.API_URL}v2/InitiatePayment`,
				{ InvoiceAmount: baseOrder.amount, CurrencyIso: 'KWD' },
				expect.objectContaining({
					headers: expect.objectContaining({
						'content-type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					}),
					metadata: expect.objectContaining({
						reqId,
						order: baseOrder,
						name: AcqName.myfatoorah,
						type: Type.seamless,
						steps: Steps.createOrder,
					}),
				})
			);

			// Call 2: ExecutePayment
			expect(axios.post).toHaveBeenNthCalledWith(
				2,
				`${credential.API_URL}/v2/ExecutePayment`,
				expect.objectContaining({
					PaymentMethodId: credential.PAYMENT_METHOD_ID,
					CustomerReference: baseOrder.trans_id,
					CustomerName: `${baseOrder.customer_first_name} ${baseOrder.customer_last_name}`,
					InvoiceValue: expect.any(Number),
					Language: 'EN',
					ProcessingDetails: expect.objectContaining({ AutoCapture: true }),
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						'content-type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					}),
					metadata: expect.objectContaining({
						steps: Steps.createOrder,
					}),
				})
			);

			// Call 3: PaymentURL (card details)
			expect(axios.post).toHaveBeenNthCalledWith(
				3,
				'https://mf.pay/exec-123',
				expect.objectContaining({
					PaymentType: 'card',
					SaveToken: false,
					Card: expect.objectContaining({
						Number: baseOrder.payment_method_details.card_details.card_number,
						ExpiryMonth: '12',
						ExpiryYear: '29',
						SecurityCode: baseOrder.payment_method_details.card_details.card_cvv,
						HolderName: baseOrder.payment_method_details.card_details.card_holder_name,
					}),
					Bypass3DS: false,
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						'content-type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					}),
					metadata: expect.objectContaining({
						steps: Steps.createOrder,
					}),
				})
			);

			// Result
			expect(res).toEqual({
				status: true,
				type: viewTypes.REDIRECT,
				acquirer_transaction_id: 'PID_123',
				action_url: 'https://mf.pay/charge-123',
				form: { _id: baseOrder._id },
			});
		});

		it('sends AutoCapture=false when order.payment_method="manual"', async () => {
			const order = { ...baseOrder, payment_method: 'manual' };

			axios.post
				.mockResolvedValueOnce({
					data: { Data: { PaymentMethods: [{ CurrencyIso: 'KWD', TotalAmount: '12.34' }] } },
				})
				.mockResolvedValueOnce({
					data: { Data: { PaymentURL: 'https://mf.pay/exec-abc' } },
				})
				.mockResolvedValueOnce({
					data: { Data: { PaymentId: 'PID_MAN', PaymentURL: 'https://mf.pay/charge-man' } },
				});

			const res = await client.createOrder(reqId, order, null, credential);

			// ExecutePayment body assertion (AutoCapture false)
			const execCall = axios.post.mock.calls[1];
			expect(execCall[0]).toBe(`${credential.API_URL}/v2/ExecutePayment`);
			expect(execCall[1].ProcessingDetails.AutoCapture).toBe(false);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.REDIRECT);
			expect(res.acquirer_transaction_id).toBe('PID_MAN');
			expect(res.action_url).toBe('https://mf.pay/charge-man');
		});

		it('returns RENDER error on any failure', async () => {
			const err = new Error('Boom');
			err.response = { data: { message: 'MyF error' } };
			axios.post.mockRejectedValue(err);

			const res = await client.createOrder(reqId, baseOrder, null, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.message).toBe('MyF error');
		});
	});

	describe('createOrder failure classification', () => {
		it('network error persists an OUR_END failure_reason with step CREATE_ORDER', async () => {
			const err = new Error('ECONNRESET');
			axios.post.mockRejectedValue(err);

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'ECONNRESET',
						step: 'CREATE_ORDER',
						raw: null,
					}),
				}
			);
			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_message).toBe('ECONNRESET');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('HTTP error carrying a gateway Error/ErrorCode persists an ACQUIRER failure_reason', async () => {
			const err = new Error('Request failed');
			err.response = {
				status: 400,
				data: {
					IsSuccess: false,
					Message: 'Payment failed',
					Data: { Error: 'Insufficient funds', ErrorCode: 'MF005' },
				},
			};
			axios.post.mockRejectedValue(err);

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'MF005',
						message: 'Insufficient funds',
						step: 'CREATE_ORDER',
						raw: expect.objectContaining({
							ErrorCode: 'MF005',
							Error: 'Insufficient funds',
							Message: 'Payment failed',
						}),
					}),
				}
			);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('MF005');
			expect(res.failure_message).toBe('Insufficient funds');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('3DS authentication error is classified with step 3DS', async () => {
			const err = new Error('Request failed');
			err.response = {
				status: 400,
				data: {
					IsSuccess: false,
					Data: { Error: '3-D Secure authentication failed', ErrorCode: 'MF3DS' },
				},
			};
			axios.post.mockRejectedValue(err);

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_step).toBe('3DS');
			expect(res.failure_message).toBe('3-D Secure authentication failed');
		});

		it('success path does not write a failure_reason', async () => {
			axios.post
				.mockResolvedValueOnce({
					data: { Data: { PaymentMethods: [{ CurrencyIso: 'KWD', TotalAmount: '12.34' }] } },
				})
				.mockResolvedValueOnce({
					data: { Data: { PaymentURL: 'https://mf.pay/exec-ok' } },
				})
				.mockResolvedValueOnce({
					data: { Data: { PaymentId: 'PID_OK', PaymentURL: 'https://mf.pay/charge-ok' } },
				});

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res.status).toBe(true);
			expect(Order.updateOne).not.toHaveBeenCalled();
			expect(res.failure_source).toBeUndefined();
		});
	});

	describe('statusCheck', () => {
		it('returns last transaction details on success', async () => {
			const order = { ...baseOrder, acquirer_transaction_id: 'PID_777' };

			axios.post.mockResolvedValueOnce({
				data: {
					Data: {
						InvoiceTransactions: [
							{ PaymentId: 'PID_1', TransactionStatus: 'INIT' },
							{ PaymentId: 'PID_777', TransactionStatus: 'CAPTURED' },
						],
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(axios.post).toHaveBeenCalledWith(
				`${credential.API_URL}v2/GetPaymentStatus`,
				{ Key: order.acquirer_transaction_id, KeyType: 'PaymentId' },
				expect.objectContaining({
					headers: expect.objectContaining({
						'content-type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					}),
					metadata: expect.objectContaining({
						reqId,
						order,
						name: AcqName.myfatoorah,
						type: Type.seamless,
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'CAPTURED',
					payment_ref: order._id,
					payment_type: order.payment_method_details,
					payment_id: 'PID_777',
					acquirer_transaction_id: order.acquirer_transaction_id,
					raw_response: expect.any(Object),
				})
			);
		});

		it('handles API error path', async () => {
			const order = { ...baseOrder, acquirer_transaction_id: 'PID_ERR' };
			const err = new Error('Status fail');
			err.response = { data: { message: 'Bad status' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.message).toBe('Bad status');
			expect(res.data.acquirer_transaction_id).toBe('PID_ERR');
			expect(res.data.payment_ref).toBe(order._id);
			expect(res.data.payment_type).toEqual(order.payment_method_details);
			expect(res.data.payment_id).toBe(order.trans_id);
			expect(res.data.raw_response).toEqual({ message: 'Bad status' });
		});
	});

	describe('refund', () => {
		it('posts MakeRefund and returns normalized REFUND_PENDING success', async () => {
			const order = { ...baseOrder, acquirer_transaction_id: 'PID_123' };
			const resp = { Data: { RefundId: 'RF_1' }, order_id: 'ORD_X', completed: '2024-01-01T00:00:00Z' };
			axios.post.mockResolvedValueOnce({ data: resp });

			const res = await client.refund(reqId, order, credential, 50.5);

			expect(axios.post).toHaveBeenCalledWith(
				`${credential.API_URL}v2/MakeRefund`,
				{ Key: order.acquirer_transaction_id, KeyType: 'PaymentId', Amount: 50.5, Comment: 'Refund' },
				expect.objectContaining({
					headers: expect.objectContaining({
						'content-type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					}),
					metadata: expect.objectContaining({ steps: Steps.refundOrder, order }),
				})
			);

			expect(res).toEqual({
				success: true,
				status: true,
				status_code: 'REFUND_PENDING',
				payment_ref: 'RF_1',
				payment_id: order.trans_id,
				raw_response: resp,
				payment_gateway_response: {
					supplier_id: resp.order_id || '',
					sub_supplier_id: '',
					created: resp.completed || '',
				},
			});
		});

		it('handles API error with message', async () => {
			const order = { ...baseOrder, acquirer_transaction_id: 'PID_BAD' };
			const err = new Error('Refund fail');
			err.response = { data: { message: 'Refund not allowed' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, order, credential, 10);
			expect(res).toEqual({ status: false, message: 'Refund not allowed' });
		});

		it('handles API error without response gracefully', async () => {
			const order = { ...baseOrder, acquirer_transaction_id: 'PID_NET' };
			const err = new Error('Network down');
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, order, credential, 10);
			expect(res).toEqual({ status: false });
		});
	});
});
