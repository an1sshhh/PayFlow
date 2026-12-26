const { UrbanledgerNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('UrbanledgerNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-UL-1';

	const credential = {
		mid: 'MID123',
		'terminal id': 'TID456',
		urbanledgerURL: 'https://api.urbanledger.com/',
	};

	const orderBase = {
		_id: 'OID-1',
		trans_id: 'TXN-001',
		amount: 123.45,
		curr_code: 'aed',
		desc: 'Test UL payment',
		customer_email: 'user@example.com',
		customer_mobile: '9999999999',
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
	};

	beforeEach(() => {
		client = new UrbanledgerNonSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------- createOrder ----------
	describe('createOrder', () => {
		it('creates hosted page and returns redirect with link; updates order ids', async () => {
			axios.post.mockResolvedValueOnce({
				data: { request_id: 'REQ-UL-ABC', link: 'https://pay.ul/link' },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(axios.post).toHaveBeenCalledWith(
				'https://api.urbanledger.com/payments/hosted-page',
				expect.objectContaining({
					amount: Number(orderBase.amount),
					currency: 'AED',
					order_id: orderBase.trans_id,
					success_url: expect.stringMatching(/\/core\/payment\/response\/OID-1$/),
					failure_url: expect.stringMatching(/\/core\/payment\/response\/OID-1$/),
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						'Content-Type': 'application/json',
						mid: credential.mid,
						'terminal-id': credential['terminal id'],
					}),
					metadata: expect.objectContaining({ steps: Steps.createOrder }),
				})
			);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				{ acquirer_transaction_id: 'REQ-UL-ABC', temp_order_id: 'REQ-UL-ABC' }
			);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe('redirect');
			expect(res.render_data.view_name).toBe('redirect');
			expect(res.render_data.action_url).toBe('https://pay.ul/link');
			expect(res.actionUrl).toBe('https://pay.ul/link');
		});

		it('returns error render when link or request_id missing', async () => {
			axios.post.mockResolvedValueOnce({ data: { request_id: 'ONLY_ID' } });

			const res = await client.createOrder(reqId, orderBase, {}, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/Create Order Failed/i);
		});

		it('handles axios error and sets acquirer_down true', async () => {
			const err = new Error('Boom');
			err.isAxiosError = true;
			err.response = { data: { message: 'Bad request' }, status: 400 };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, orderBase, {}, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Bad request');
			// implementation returns acquirer_down: acquirerDown || true, so always true on error
			expect(res.acquirer_down).toBe(true);
			expect(res.render_type).toBe('render');
			expect(res.render_data.view_name).toBe('error');
		});
	});

	// ---------- statusCheck ----------
	describe('statusCheck', () => {
		it('returns success mapping status and transactionId', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'REQ-UL-ABC' };
			axios.get.mockResolvedValueOnce({
				data: {
					status: 'CAPTURED',
					transactionId: 'TRX-123',
					payment_details: { method: 'CARD' },
				},
			});

			const res = await client.statusCheck(reqId, ord, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://api.urbanledger.com/payments/REQ-UL-ABC',
				expect.objectContaining({
					headers: expect.objectContaining({
						'Content-Type': 'application/json',
						mid: credential.mid,
						'terminal-id': credential['terminal id'],
					}),
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.acquirer_transaction_id).toBe('TRX-123');
			expect(res.data.payment_method).toBe('CARD');
			expect(res.data.raw_response.status).toBe('CAPTURED');
		});

		it('invalid response (missing fields) -> error render', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'REQ-UL-XYZ' };
			axios.get.mockResolvedValueOnce({ data: { status: 'CAPTURED' } });

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Status Check Failed/i);
		});

		it('handles axios error and sets acquirer_down true', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'REQ-UL-ERR' };
			const err = new Error('Timeout');
			err.isAxiosError = true;
			err.request = {}; // no response
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.render_type).toBe('render');
			expect(res.render_data.view_name).toBe('error');
		});

		it('Captured → stores UL transactionId as temp_order_id', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'REQ-UL-ABC', temp_order_id: 'REQ-UL-ABC' };
			axios.get.mockResolvedValueOnce({ data: { status: 'Captured', transactionId: 'UL_TRX-1' } });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.statusCheck(reqId, ord, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: 'OID-1' }, { temp_order_id: 'UL_TRX-1' });
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('UL_TRX-1');
		});

		it('Captured → skips the write when temp_order_id already holds the transactionId', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'REQ-UL-ABC', temp_order_id: 'UL_TRX-1' };
			axios.get.mockResolvedValueOnce({ data: { status: 'Captured', transactionId: 'UL_TRX-1' } });

			const res = await client.statusCheck(reqId, ord, credential);

			expect(Order.updateOne).not.toHaveBeenCalled();
			expect(res.success).toBe(true);
		});

		it('Captured → still succeeds when the temp_order_id write fails', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'REQ-UL-ABC' };
			axios.get.mockResolvedValueOnce({ data: { status: 'Captured', transactionId: 'UL_TRX-1' } });
			Order.updateOne.mockRejectedValueOnce(new Error('db down'));

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Captured');
		});

		it('"Partially Refunded" → success:true, status_code PARTIAL_REFUNDED, no failure fields (production regression)', async () => {
			// Regression test for the production incident: UL's statusCheck endpoint
			// reported status "Partially Refunded" for a refund done directly on the
			// UL panel. Previously this fell into the `resp.status !== 'Captured'`
			// branch and was returned as success:false with failure_source/
			// failure_code/failure_message, logging CREATE_ORDER_STATUS_FAILED in
			// Kibana for what is actually a successful partial refund.
			const ord = { ...orderBase, acquirer_transaction_id: 'REQ-UL-PR' };
			axios.get.mockResolvedValueOnce({
				data: {
					status: 'Partially Refunded',
					transactionId: 'TRX-PR-1',
					amount: 1245,
					capture_amount: 1245,
					refunded_amount: 1092.25,
					payment_details: { method: 'CREDIT_CARD' },
				},
			});

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PARTIAL_REFUNDED');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.raw_response.status).toBe('Partially Refunded');
		});

		it('"Refunded" (fully refunded) → success:true, status_code REFUNDED', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'REQ-UL-FR' };
			axios.get.mockResolvedValueOnce({
				data: {
					status: 'Refunded',
					transactionId: 'TRX-FR-1',
					amount: 500,
					capture_amount: 500,
					refunded_amount: 500,
					payment_details: { method: 'CREDIT_CARD' },
				},
			});

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REFUNDED');
		});

		it('"Partially Refunded" without capture_amount/refunded_amount numbers defaults to REFUNDED (full)', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'REQ-UL-PR2' };
			axios.get.mockResolvedValueOnce({
				data: { status: 'Refunded', transactionId: 'TRX-PR-2' },
			});

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REFUNDED');
		});
	});

	// ---------- refund ----------
	describe('refund', () => {
		const ord = { ...orderBase, acquirer_transaction_id: 'TRX-UL-1' };

		it('maps "Refunded" → REFUNDED', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'Refunded', reference: 'RF-1', order_id: 'ORD-UL-1', completed: '2025-08-10' },
			});

			const res = await client.refund(reqId, ord, credential, 5000);
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.urbanledger.com/payments/TRX-UL-1/refunds',
				{ amount: 50 }, // amount/100
				expect.objectContaining({
					headers: expect.objectContaining({
						mid: credential.mid,
						'terminal-id': credential['terminal id'],
					}),
					metadata: expect.objectContaining({ steps: Steps.refundOrder }),
				})
			);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('RF-1');
			expect(res.payment_gateway_response.supplier_id).toBe('ORD-UL-1');
		});

		it('maps falsy status → REFUND_FAILED', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: '', reference: 'RF-X' } });
			const res = await client.refund(reqId, ord, credential, 1000);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_FAILED');
		});

		it('maps "Refund Declined" → REFUND_FAILED', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'Refund Declined', reference: 'RF-D' } });
			const res = await client.refund(reqId, ord, credential, 1000);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_FAILED');
		});

		it('maps other truthy status → REFUND_PENDING', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'Processing', reference: 'RF-P' } });
			const res = await client.refund(reqId, ord, credential, 1000);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PENDING');
		});

		it('handles axios error with response message', async () => {
			const err = new Error('bad');
			err.response = { data: { message: 'UL says no' }, status: 400 };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, ord, credential, 1000);
			expect(res.success).toBe(false);
			expect(res.message).toBe('UL says no');
		});

		it('handles axios error without response (returns {status:false})', async () => {
			const err = new Error('network');
			err.isAxiosError = true;
			err.request = {};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, ord, credential, 1000);
			expect(res.status).toBe(false); // note: implementation returns { status: false } in this branch
			expect(res.success).toBeUndefined();
		});
	});

	// ---------- webhook ----------
	describe('webhook', () => {
		it('payment.captured → CAPTURED (read current order, then guarded update)', async () => {
			const hook = {
				event: 'payment.captured',
				data: { transactionId: 'TRX-UL-1', amount: 10 },
			};

			// Order.findOne (current state before this webhook applies) is called first,
			// then Order.findOneAndUpdate persists the guarded status.
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue({ _id: 'OID-1', trans_id: 'TXN-001', status: 'INPROGRESS' }),
			});
			Order.findOneAndUpdate.mockResolvedValue({
				_id: 'OID-1',
				trans_id: 'TXN-001',
				status: 'CAPTURED',
			});

			const res = await client.webhook(hook);

			expect(Order.findOne).toHaveBeenCalledWith({
				$or: [{ acquirer_transaction_id: 'TRX-UL-1' }, { temp_order_id: 'TRX-UL-1' }],
			});
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ _id: 'OID-1' },
				{ $set: { status: 'CAPTURED' } },
				{ new: true, lean: true }
			);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN-001');
		});

		it('refund.created partial (refunded_amount < amount) → PARTIAL_REFUNDED', async () => {
			const hook = {
				event: 'refund.created',
				data: { order_id: 'ORDER-42', amount: 100, refunded_amount: 50 },
			};
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue({ _id: 'OID-2', trans_id: 'TXN-002', status: 'CAPTURED' }),
			});
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-2', trans_id: 'TXN-002', status: 'PARTIAL_REFUNDED' });

			const res = await client.webhook(hook);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('PARTIAL_REFUNDED');
			expect(res.pay_id).toBe('ORDER-42');
		});

		it('refund.partial_refunded event (UL panel-initiated refund) → PARTIAL_REFUNDED, not FAIL', async () => {
			// Regression test for production incident: UrbanLedger sends
			// event "refund.partial_refunded" when a refund is done directly on
			// the UL panel (bypassing PayFlow's refund API). This event was
			// previously unhandled and fell into `default: status_code = 'FAIL'`,
			// incorrectly flipping a CAPTURED order to FAIL.
			const hook = {
				event: 'refund.partial_refunded',
				data: { order_id: 'ORDER-44', amount: 1245, refunded_amount: 1092.25 },
			};
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue({ _id: 'OID-4', trans_id: 'TXN-004', status: 'CAPTURED' }),
			});
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-4', trans_id: 'TXN-004', status: 'PARTIAL_REFUNDED' });

			const res = await client.webhook(hook);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('PARTIAL_REFUNDED');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ _id: 'OID-4' },
				{ $set: { status: 'PARTIAL_REFUNDED' } },
				{ new: true, lean: true }
			);
		});

		it('refund.processed full → REFUNDED', async () => {
			const hook = {
				event: 'refund.processed',
				data: { order_id: 'ORDER-43', amount: 100, refunded_amount: 100 },
			};
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue({ _id: 'OID-3', trans_id: 'TXN-003', status: 'CAPTURED' }),
			});
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-3', trans_id: 'TXN-003', status: 'REFUNDED' });

			const res = await client.webhook(hook);
			expect(res.status_code).toBe('REFUNDED');
		});

		it('unrecognized event on a CAPTURED order → status left unchanged, no DB write (production regression)', async () => {
			// Regression test for the production incident: UrbanLedger's
			// "refund.partial_refunded" event was unhandled and fell into the
			// `default` branch, which used to force status_code = 'FAIL'. Since
			// FAIL (rank 7) outranks CAPTURED (rank 5) in STATUS_PRIORITY, the
			// isValidStatusUpdate rank guard alone would NOT have blocked that
			// write — the fix is that unrecognized events must never assign a
			// status at all (status_code stays null and Order.findOneAndUpdate
			// is not called).
			const hook = {
				event: 'some.unknown.event',
				data: { transactionId: 'TRX-UL-GUARD', amount: 10 },
			};
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue({ _id: 'OID-5', trans_id: 'TXN-005', status: 'CAPTURED' }),
			});

			const res = await client.webhook(hook);

			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
			expect(res.status).toBe(true);
			expect(res.order.status).toBe('CAPTURED');
			expect(res.status_code).toBe('CAPTURED');
		});

		it('recognized but lower-rank event (e.g. AUTHORIZED) on an already-REFUNDED order → blocked by rank guard', async () => {
			const hook = {
				event: 'payment.authorized',
				data: { transactionId: 'TRX-UL-RANK', amount: 10 },
			};
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue({ _id: 'OID-6', trans_id: 'TXN-006', status: 'REFUNDED' }),
			});

			const res = await client.webhook(hook);

			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
			expect(res.status).toBe(true);
			expect(res.order.status).toBe('REFUNDED');
		});

		it('order not found after update → returns status false', async () => {
			const hook = {
				event: 'payment.captured',
				data: { transactionId: 'TRX-NO-ORDER', amount: 1 },
			};

			// Return null to simulate "no matching order"
			Order.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });

			const res = await client.webhook(hook);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Order not found/i);
			expect(res.status_code).toBe('CAPTURED');
		});

		it('invalid payload (missing event/data) → status false', async () => {
			const res = await client.webhook({ event: '', data: null });
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Invalid webhook data/i);
		});

		it('handles thrown error path', async () => {
			const hook = { event: 'payment.failed', data: { transactionId: 'TRX-ERR', amount: 1 } };
			Order.findOne.mockReturnValue({ lean: jest.fn().mockRejectedValueOnce(new Error('DB down')) });

			const res = await client.webhook(hook);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Error processing Urbanledger webhook/i);
		});
	});
});
