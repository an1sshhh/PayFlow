// cashfreeSL.test.js
const { CashfreeSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
	create: jest.fn(() => ({ post: jest.fn(), get: jest.fn() })),
}));

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn().mockResolvedValue({}),
}));

jest.mock('../../../../../database/models/refundModel.js', () => ({
	findOne: jest.fn(),
}));

describe('CashfreeSeamlessClient (SL)', () => {
	let client;
	const reqId = 'REQ-CF-1';

	const credential = {
		URL: 'https://cashfree.example.com',
		APP_ID: 'APP123',
		SECRET_KEY: 'SEKRET',
	};

	const baseOrder = {
		_id: 'OID1',
		trans_id: 'TXN001',
		amount: 123.45, // processTransaction multiplies by 100
		curr_code: 'INR',
		merchant_order_token: 'M123',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_email: 'a@b.com',
		customer_mobile: '9999999999',
	};

	beforeEach(() => {
		client = new CashfreeSeamlessClient();
		jest.clearAllMocks();
		// Default: no refund record exists for the order → existing payment flow.
		Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
	});

	// ---------------- createOrder ----------------
	describe('createOrder', () => {
		it('posts to /pg/orders and returns response.data', async () => {
			const ord_data = { any: 'thing' };
			const apiResp = { data: { order_token: 'OTK', cf_order_id: 'CFO-1' } };
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.createOrder(reqId, ord_data, null, credential);

			expect(axios.post).toHaveBeenCalledWith(
				'https://cashfree.example.com/pg/orders',
				ord_data,
				expect.objectContaining({
					headers: {
						'Content-Type': 'application/json',
						'x-api-version': '2025-01-01',
						'x-client-id': credential.APP_ID,
						'x-client-secret': credential.SECRET_KEY,
					},
					metadata: expect.objectContaining({
						reqId,
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.createOrder,
					}),
				})
			);
			expect(res).toEqual({ order_token: 'OTK', cf_order_id: 'CFO-1' });
		});

		it('returns empty string on error', async () => {
			axios.post.mockRejectedValueOnce(new Error('down'));
			const res = await client.createOrder(reqId, {}, null, credential);
			expect(res).toBe('');
			// No _id / order_id on ord_data — nothing to key the failure write on.
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('persists ACQUIRER failure_reason keyed by trans_id when Cashfree returns an error body', async () => {
			const err = new Error('Request failed with status code 400');
			err.response = {
				status: 400,
				data: { code: 'order_already_exists', message: 'Order already exists', type: 'invalid_request_error' },
			};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, { order_id: 'TXN001' }, null, credential);

			expect(res).toBe('');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ trans_id: 'TXN001' },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'order_already_exists',
						message: 'Order already exists',
						step: 'CREATE_ORDER',
						raw: { code: 'order_already_exists', message: 'Order already exists', type: 'invalid_request_error' },
					}),
				}
			);
		});

		it('persists OUR_END failure_reason keyed by _id on network errors', async () => {
			axios.post.mockRejectedValueOnce(new Error('socket hang up'));

			const res = await client.createOrder(reqId, { _id: 'OID1', order_id: 'TXN001' }, null, credential);

			expect(res).toBe('');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID1' },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'socket hang up',
						step: 'CREATE_ORDER',
						raw: null,
					}),
				}
			);
		});
	});

	// ---------------- payOrder ----------------
	describe('payOrder', () => {
		it('posts to /pg/orders/{cf_order_id}/payments and returns response.data', async () => {
			const payData = { foo: 'bar' };
			const orderResponse = { cf_order_id: 'CFO-1' };
			const apiResp = { data: { ok: true } };
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.payOrder(reqId, payData, credential, orderResponse);

			expect(axios.post).toHaveBeenCalledWith(
				'https://cashfree.example.com/pg/orders/CFO-1/payments',
				payData,
				expect.objectContaining({
					headers: expect.objectContaining({
						'Content-Type': 'application/json',
						'x-api-version': '2025-01-01',
						'x-client-id': credential.APP_ID,
						'x-client-secret': credential.SECRET_KEY,
						'x-request-id': reqId,
					}),
					metadata: expect.objectContaining({
						reqId,
						steps: Steps.payOrder,
					}),
				})
			);
			expect(res).toEqual({ ok: true });
		});

		it('returns empty string on error', async () => {
			axios.post.mockRejectedValueOnce(new Error('fail'));
			const res = await client.payOrder(reqId, {}, credential, { cf_order_id: 'X' });
			expect(res).toBe('');
			// No order_id on the Cashfree order response — nothing to key the write on.
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('persists ACQUIRER failure_reason at AUTHORIZATION when Cashfree declines the payment', async () => {
			const err = new Error('Request failed with status code 400');
			err.response = {
				status: 400,
				data: { code: 'payment_declined', message: 'Transaction declined by bank', type: 'payment_error' },
			};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.payOrder(reqId, {}, credential, { cf_order_id: 'CFO-1', order_id: 'TXN001' });

			expect(res).toBe('');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ trans_id: 'TXN001' },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'payment_declined',
						message: 'Transaction declined by bank',
						step: 'AUTHORIZATION',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on network errors', async () => {
			axios.post.mockRejectedValueOnce(new Error('timeout'));

			const res = await client.payOrder(reqId, {}, credential, { cf_order_id: 'CFO-1', order_id: 'TXN001' });

			expect(res).toBe('');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ trans_id: 'TXN001' },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'PAY_ORDER_EXCEPTION',
						message: 'timeout',
						step: 'AUTHORIZATION',
						raw: null,
					}),
				}
			);
		});
	});

	// ---------------- statusCheck ----------------
	describe('statusCheck', () => {
		it('returns success mapping fields from API', async () => {
			const apiResp = {
				data: {
					payment_status: 'SUCCESS',
					cf_payment_id: 'CFP-1',
					payment_group: 'card',
					order_id: 'TXN001',
					payment_message: 'Approved',
				},
			};
			// payments API (always) then refunds API (optional).
			axios.get.mockResolvedValueOnce(apiResp);
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://cashfree.example.com/pg/orders/TXN001/payments',
				expect.objectContaining({
					headers: expect.objectContaining({
						'x-api-version': '2025-01-01',
						'x-client-id': credential.APP_ID,
						'x-client-secret': credential.SECRET_KEY,
						'x-request-id': reqId,
					}),
					metadata: expect.objectContaining({
						reqId,
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(res).toEqual({
				success: true,
				data: {
					status_code: 'SUCCESS',
					payment_ref: 'CFP-1',
					payment_type: 'card',
					payment_id: 'TXN001',
					message: 'Approved',
					raw_response: apiResp.data,
					payment_status: expect.objectContaining({
						status_code: 'SUCCESS',
						payment_ref: 'CFP-1',
						payment_type: 'card',
						payment_id: 'TXN001',
						message: 'Approved',
					}),
				},
			});
		});

		it('returns error shape on failure', async () => {
			const err = new Error('timeout');
			err.response = { data: { message: 'Bad' } };
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.message).toBe('Bad');
			expect(res.data.raw_response).toEqual({ message: 'Bad' });
		});

		it('does not emit failure_* fields on SUCCESS', async () => {
			axios.get.mockResolvedValueOnce({
				data: { payment_status: 'SUCCESS', cf_payment_id: 'CFP-1', order_id: 'TXN001' },
			});
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);
			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
			expect(res.data.refund_status).toBeUndefined();
		});

		it('spreads ACQUIRER failure fields on FAILED status', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					payment_status: 'FAILED',
					cf_payment_id: 'CFP-2',
					payment_group: 'card',
					order_id: 'TXN001',
					payment_message: 'Insufficient balance in the account',
					error_details: {
						error_code: 'TRANSACTION_DECLINED',
						error_code_raw: '51',
						error_description: 'Insufficient balance in the account',
						error_source: 'bank',
					},
				},
			});
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('FAILED'); // mapping untouched
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('TRANSACTION_DECLINED');
			expect(res.data.failure_message).toBe('Insufficient balance in the account');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps USER_DROPPED to USER source', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					payment_status: 'USER_DROPPED',
					cf_payment_id: 'CFP-3',
					order_id: 'TXN001',
					payment_message: 'Customer dropped out of the payment flow',
				},
			});
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Customer dropped out of the payment flow');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps customer error_source to USER source', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					payment_status: 'FAILED',
					cf_payment_id: 'CFP-4',
					order_id: 'TXN001',
					error_details: {
						error_code: 'PAYMENT_CANCELLED',
						error_description: 'Payment cancelled by the customer',
						error_source: 'customer',
					},
				},
			});
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('PAYMENT_CANCELLED');
		});

		it('sets failure_step 3DS on authentication failures', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					payment_status: 'FAILED',
					cf_payment_id: 'CFP-5',
					order_id: 'TXN001',
					error_details: {
						error_code: 'AUTHENTICATION_FAILED',
						error_description: 'OTP authentication failed',
						error_source: 'bank',
					},
				},
			});
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('backfills the message from the raw ISO 8583 code when Cashfree sends no text', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					payment_status: 'FAILED',
					cf_payment_id: 'CFP-6',
					order_id: 'TXN001',
					error_details: { error_code_raw: '51' },
				},
			});
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toMatch(/Insufficient funds/i);
		});
	}); // ---------------- statusCheck: refund-table-first flow ----------------
	describe('statusCheck with existing refund record', () => {
		const refundRecord = { trans_id: 'TXN001', acq_refund_id: 'cfrf_1', status: 'REFUND_PENDING' };
		const payment = {
			payment_status: 'SUCCESS',
			cf_payment_id: 'CFP-1',
			payment_group: 'card',
			order_id: 'TXN001',
			payment_message: 'Approved',
		};

		it('calls both APIs and returns refund status when a refund exists', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			// payments API (always) then refunds API (optional).
			axios.get.mockResolvedValueOnce({ data: payment });
			axios.get.mockResolvedValueOnce({
				data: [
					{
						cf_refund_id: 'cfrf_1',
						refund_id: 'REQ-CF-1',
						refund_amount: 123.45,
						refund_status: 'SUCCESS',
						status_description: 'Refunded',
					},
				],
			});

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);

			expect(Refund.findOne).toHaveBeenCalledWith({ trans_id: 'TXN001' });
			expect(axios.get).toHaveBeenCalledWith(
				`${credential.URL}/pg/orders/TXN001/refunds`,
				expect.objectContaining({
					headers: expect.objectContaining({
						'x-api-version': '2025-01-01',
						'x-client-id': credential.APP_ID,
						'x-client-secret': credential.SECRET_KEY,
						'x-request-id': reqId,
					}),
					metadata: expect.objectContaining({
						reqId,
						steps: Steps.fetchRefunds,
					}),
				})
			);

			expect(res.success).toBe(true);
			// Refund status wins when available; payment_status is still present.
			expect(res.data.status_code).toBe('REFUNDED');
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'SUCCESS' }));
			expect(res.data.refund_status).toEqual(
				expect.objectContaining({ status_code: 'REFUNDED', payment_ref: 'cfrf_1', refund_id: 'cfrf_1' })
			);
			// Complete Cashfree refund data is returned in raw_response of refund_status.
			expect(res.data.refund_status.raw_response).toEqual([
				expect.objectContaining({ cf_refund_id: 'cfrf_1', refund_status: 'SUCCESS' }),
			]);
			// Both APIs are always called.
			expect(axios.get).toHaveBeenCalledTimes(2);
		});

		it('prefers the refund matching the persisted acq_refund_id when multiple refunds exist', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValueOnce({ data: payment });
			axios.get.mockResolvedValueOnce({
				data: [
					{ cf_refund_id: 'cfrf_1', refund_amount: 100, refund_status: 'PENDING' },
					{ cf_refund_id: 'cfrf_2', refund_amount: 50, refund_status: 'SUCCESS' },
				],
			});

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);
			expect(res.success).toBe(true);
			// Matched by acq_refund_id (cfrf_1) — not the most recent one.
			expect(res.data.status_code).toBe('REFUND_PENDING');
			expect(res.data.refund_status.payment_ref).toBe('cfrf_1');
		});

		it('returns the mapped refund_status for each Cashfree terminal status', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });

			const statusMap = {
				SUCCESS: 'REFUNDED',
				PENDING: 'REFUND_PENDING',
				ONHOLD: 'REFUND_PENDING',
				CANCELLED: 'REFUND_FAILED',
				FAILED: 'REFUND_FAILED',
			};
			for (const [nativeStatus, mappedStatus] of Object.entries(statusMap)) {
				axios.get.mockResolvedValueOnce({ data: payment });
				axios.get.mockResolvedValueOnce({
					data: [{ cf_refund_id: 'cfrf_1', refund_status: nativeStatus, refund_amount: 123.45 }],
				});
				const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);
				expect(res.data.status_code).toBe(mappedStatus);
				expect(res.data.refund_status.status_code).toBe(mappedStatus);
			}
		});

		it('falls back to payment status when the refunds API errors', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			const err = new Error('refunds api down');
			err.isAxiosError = true;
			axios.get.mockResolvedValueOnce({ data: payment });
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.refund_status).toBeUndefined();
			expect(axios.get).toHaveBeenCalledTimes(2);
		});

		it('falls back to payment status when the refunds API returns no refunds', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValueOnce({ data: payment });
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.refund_status).toBeUndefined();
			expect(axios.get).toHaveBeenCalledTimes(2);
		});
	});

	describe('statusCheck without refund record', () => {
		it('uses the payment status flow when trans_id is not in the refund table', async () => {
			axios.get.mockResolvedValueOnce({
				data: { payment_status: 'SUCCESS', cf_payment_id: 'CFP-1', payment_group: 'card', order_id: 'TXN001' },
			});
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, { trans_id: 'TXN001' }, credential);

			expect(Refund.findOne).toHaveBeenCalledWith({ trans_id: 'TXN001' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'SUCCESS' }));
			expect(res.data.refund_status).toBeUndefined();
			// Both the payments and refunds endpoints are hit.
			expect(axios.get).toHaveBeenCalledTimes(2);
			expect(axios.get).toHaveBeenCalledWith(`${credential.URL}/pg/orders/TXN001/payments`, expect.anything());
		});
	});

	// ---------------- processTransaction (UPI) ----------------
	describe('processTransaction - UPI', () => {
		it('builds payloads, calls createOrder & payOrder, returns REDIRECT with UPI link', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'UPI', upi: { vpa: 'user@upi' } },
			};

			const createSpy = jest
				.spyOn(client, 'createOrder')
				.mockResolvedValue({ order_token: 'OTK', cf_order_id: 'CFO-1' });

			const paySpy = jest.spyOn(client, 'payOrder').mockResolvedValue({
				payment_method: 'upi',
				data: { 'payload.default': 'upi://pay?pa=user@upi&am=123.45' },
			});

			const res = await client.processTransaction(reqId, order, {}, credential);

			// createOrder called with ord_data containing UPI fields (order_meta with placeholders)
			expect(createSpy).toHaveBeenCalledWith(
				reqId,
				expect.objectContaining({
					order_id: 'TXN001',
					order_amount: 12345, // 123.45 * 100
					order_currency: 'INR',
					order_meta: expect.objectContaining({
						return_url: expect.stringContaining('/core/payment/response/OID1'),
						notify_url: expect.stringContaining('/core/payment/response/OID1/webhook.php'),
					}),
				}),
				credential
			);

			// payOrder receives token populated and UPI payment_method
			const payArgs = paySpy.mock.calls[0];
			expect(payArgs[0]).toBe(reqId);
			expect(payArgs[1]).toEqual({
				order_token: 'OTK',
				payment_method: { upi: { channel: 'link', upi_id: 'user@upi' } },
			});
			expect(payArgs[2]).toBe(credential);
			expect(payArgs[3]).toEqual({ order_token: 'OTK', cf_order_id: 'CFO-1' });

			expect(res).toEqual({
				status: true,
				type: viewTypes.REDIRECT,
				action_url: 'upi://pay?pa=user@upi&am=123.45',
			});
		});
	});

	// ---------------- processTransaction (NETBANKING) ----------------
	describe('processTransaction - NETBANKING', () => {
		it('returns REDIRECT URL from pay response (non-UPI path uses "url")', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'NETBANKING', bank_code: 'HDFC' },
			};

			const merchantInfo = {
				services: {
					banks: {
						methods: {
							HDFC: { mopcode: '3021' }, // Number(...) in code
						},
					},
				},
			};

			jest.spyOn(client, 'createOrder').mockResolvedValue({ order_token: 'OTK', cf_order_id: 'CFO-2' });
			jest
				.spyOn(client, 'payOrder')
				.mockResolvedValue({ payment_method: 'netbanking', data: { url: 'https://nb.link/redirect' } });

			const res = await client.processTransaction(reqId, order, merchantInfo, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.REDIRECT,
				action_url: 'https://nb.link/redirect',
			});
		});
	});

	// ---------------- processTransaction (Wallet / WL) ----------------
	describe('processTransaction - WL (Wallet)', () => {
		it('returns REDIRECT URL from pay response', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'WL', provider: 'PAYTM' },
			};

			jest.spyOn(client, 'createOrder').mockResolvedValue({ order_token: 'OTK', cf_order_id: 'CFO-3' });
			jest
				.spyOn(client, 'payOrder')
				.mockResolvedValue({ payment_method: 'app', data: { url: 'https://wallet.link/redirect' } });

			const res = await client.processTransaction(reqId, order, {}, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.REDIRECT,
				action_url: 'https://wallet.link/redirect',
			});
		});
	});

	// ---------------- processTransaction (Card / default) ----------------
	describe('processTransaction - Card (default)', () => {
		it('extracts card fields and returns REDIRECT URL', async () => {
			const order = {
				...baseOrder,
				payment_method_details: {
					type: 'CARD',
					card_details: {
						card_number: '4111111111111111',
						exp_date: '08/29',
						card_cvv: '123',
						card_holder_name: 'JOHN DOE',
					},
				},
			};

			const createSpy = jest
				.spyOn(client, 'createOrder')
				.mockResolvedValue({ order_token: 'OTK', cf_order_id: 'CFO-4' });
			const paySpy = jest
				.spyOn(client, 'payOrder')
				.mockResolvedValue({ payment_method: 'card', data: { url: 'https://card.link/redirect' } });

			const res = await client.processTransaction(reqId, order, {}, credential);

			// ensure card details mapped to payData
			const payArgs = paySpy.mock.calls[0][1];
			expect(payArgs).toEqual({
				order_token: 'OTK',
				payment_method: {
					card: {
						channel: 'link',
						card_number: '4111111111111111',
						card_holder_name: 'JOHN DOE',
						card_expiry_mm: '08',
						card_expiry_yy: '29',
						card_cvv: '123',
					},
				},
			});

			expect(res).toEqual({
				status: true,
				type: viewTypes.REDIRECT,
				action_url: 'https://card.link/redirect',
			});

			// sanity: createOrder was called with card payload that includes card data
			expect(createSpy).toHaveBeenCalledWith(
				reqId,
				expect.objectContaining({
					payment_option: 'card',
					card: expect.objectContaining({
						number: '4111111111111111',
						expiry_month: '08',
						expiry_year: '2029',
						cvv: '123',
						name: 'JOHN DOE',
					}),
				}),
				credential
			);
		});
	});

	// ---------------- processTransaction errors ----------------
	describe('processTransaction - error handling', () => {
		it('returns RENDER error when payOrder returns falsy', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'UPI', upi: { vpa: 'user@upi' } },
			};
			jest.spyOn(client, 'createOrder').mockResolvedValue({ order_token: 'OTK', cf_order_id: 'CFO-X' });
			jest.spyOn(client, 'payOrder').mockResolvedValue('');

			const res = await client.processTransaction(reqId, order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.message).toMatch(/Payment processing failed/i);
			// payOrder failed (createOrder succeeded) → flat OUR_END fields at AUTHORIZATION.
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('PAY_ORDER_FAILED');
			expect(res.failure_step).toBe('AUTHORIZATION');
			// The helpers persist the specific failure themselves — no generic write here.
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('returns CREATE_ORDER flat failure fields when createOrder returns falsy', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'UPI', upi: { vpa: 'user@upi' } },
			};
			jest.spyOn(client, 'createOrder').mockResolvedValue('');
			jest.spyOn(client, 'payOrder').mockResolvedValue('');

			const res = await client.processTransaction(reqId, order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_FAILED');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('catches thrown error and returns RENDER error with message', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'UPI', upi: { vpa: 'user@upi' } },
			};
			const e = { response: { data: { message: 'Boom' } } };
			jest.spyOn(client, 'createOrder').mockRejectedValue(e);

			const res = await client.processTransaction(reqId, order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.message).toBe('Boom');
			// Acquirer error body → ACQUIRER classification, persisted and returned flat.
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_message).toBe('Boom');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID1' },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: 'Boom',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies orchestration exceptions without an acquirer body as OUR_END', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'UPI', upi: { vpa: 'user@upi' } },
			};
			jest.spyOn(client, 'createOrder').mockRejectedValue(new Error('unexpected'));

			const res = await client.processTransaction(reqId, order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('PROCESS_TRANSACTION_EXCEPTION');
			expect(res.failure_message).toBe('unexpected');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID1' },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'PROCESS_TRANSACTION_EXCEPTION',
						raw: null,
					}),
				}
			);
		});
	});
});
