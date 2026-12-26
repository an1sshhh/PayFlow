const { UrbanledgerSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('UrbanledgerSeamlessClient (SL)', () => {
	let client;
	const reqId = 'REQ-UL-SL-1';

	const credential = {
		mid: 'MID123',
		'terminal id': 'TERM456',
		urbanledgerURL: 'https://ul.example.com/api/',
		request_type: 'URL',
	};

	const orderBase = {
		_id: 'OID-1',
		trans_id: 'TXN-001',
		amount: 12345, // minor units
		curr_code: 'usd',
		desc: 'Test order',
		customer_email: 'user@example.com',
		customer_mobile: '9999999999',
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		payment_method: 'auto',
		payment_method_details: {
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'Ada L',
			},
		},
		acquirer_info: {
			mid: 'MID123',
			'terminal id': 'TERM456',
			urbanledgerURL: 'https://ul.example.com/api/',
		},
		acquirer_transaction_id: 'TRX-UL-1',
	};

	beforeEach(() => {
		client = new UrbanledgerSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------- createOrder ----------
	describe('createOrder', () => {
		it('builds request, posts to seamless, returns redirect with transactionId', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transactionId: 'TRX-NEW', redirect_url: 'https://ul.pay/redirect' },
			});

			const res = await client.createOrder(reqId, orderBase, credential);

			expect(axios.post).toHaveBeenCalledWith(
				`${credential.urbanledgerURL}payments/seamless`,
				expect.objectContaining({
					amount: orderBase.amount / 100,
					currency: orderBase.curr_code.toUpperCase(),
					order_id: orderBase.trans_id,
					card: expect.objectContaining({
						number: orderBase.payment_method_details.card_details.card_number,
						expiry_month: '12',
						expiry_year: '2030',
						cvc: orderBase.payment_method_details.card_details.card_cvv,
					}),
					return_type: credential.request_type,
				}),
				expect.objectContaining({
					headers: {
						'Content-Type': 'application/json',
						mid: credential.mid,
						'terminal-id': credential['terminal id'],
					},
					metadata: expect.objectContaining({ steps: Steps.createOrder }),
				})
			);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.REDIRECT); // use constant, not hard-coded 'redirect'
			expect(res.acquirer_transaction_id).toBe('TRX-NEW');
			expect(res.action_url).toBe('https://ul.pay/redirect');
		});

		it('handles API error and returns RENDER error payload with message', async () => {
			const err = new Error('bad');
			err.response = { data: { message: 'Card declined' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, orderBase, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.message).toBe('Card declined');
		});
	});

	// ---------- statusCheck ----------
	describe('statusCheck', () => {
		it('Authorized + SETTLEMENT_PENDING → capture via makeChargeRequest (success path)', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					status: 'Authorized',
					settlement: 'SETTLEMENT_PENDING',
					reference: 'REF-1',
					transactionId: 'TRX-UL-1',
					message: 'Auth OK',
				},
			});

			jest.spyOn(client, 'makeChargeRequest').mockResolvedValueOnce({
				success: true,
				status_code: 'Captured',
				message: 'Captured OK',
				raw_response: { cap: 1 },
			});

			const res = await client.statusCheck(reqId, orderBase, credential);

			expect(client.makeChargeRequest).toHaveBeenCalledWith(reqId, orderBase, 'REF-1');
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Captured');
			expect(res.data.message).toBe('Captured OK');
			expect(res.data.acquirer_transaction_id).toBe(orderBase.acquirer_transaction_id);
			expect(res.data.payment_id).toBe(orderBase.trans_id);
		});

		it('Authorized + SETTLEMENT_PENDING → capture fails', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					status: 'Authorized',
					settlement: 'SETTLEMENT_PENDING',
					reference: 'REF-2',
				},
			});

			jest.spyOn(client, 'makeChargeRequest').mockResolvedValueOnce({
				success: false,
				message: 'Capture failed X',
				raw_response: { err: 1 },
			});

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CAPTURE_FAILED');
			expect(res.data.message).toBe('Capture failed X');
		});

		it('Declined → returns success:false with details', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'Declined', message: 'Nope' },
			});

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('Declined');
			expect(res.data.message).toBe('Nope');
			expect(res.data.payment_id).toBe(orderBase.trans_id);
		});

		it('Captured → returns success:true directly', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'Captured', message: 'All good' },
			});

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Captured');
			expect(res.data.message).toBe('All good');
		});

		it('Else path → calls voidPayment and maps its status_code on success', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'Authorized', settlement: 'SOMETHING_ELSE', reference: 'REF-3', transactionId: 'TRX-UL-1' },
			});
			jest.spyOn(client, 'voidPayment').mockResolvedValueOnce({
				success: true,
				status_code: 'Voided',
				message: 'Voided OK',
				raw_response: { v: 1 },
			});

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(client.voidPayment).toHaveBeenCalledWith(reqId, orderBase, 'REF-3');
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Voided');
			expect(res.data.message).toBe('Voided OK');
		});

		it('Else path → voidPayment fails, returns original status and message', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'Authorized', settlement: 'OTHER', reference: 'REF-4', message: 'orig msg' },
			});
			jest.spyOn(client, 'voidPayment').mockResolvedValueOnce({
				success: false,
				message: 'Void failed',
				raw_response: { err: 1 },
			});

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Authorized'); // falls back to original status
			expect(res.data.message).toBe('Void failed'); // uses void failure message if present
		});

		it('handles GET error → STATUS_CHECK_ERROR', async () => {
			const err = new Error('timeout');
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.message).toBe('Status check failed');
			expect(res.data.raw_response).toEqual({ error: 'timeout' });
		});

		it('"Partially Refunded" → success:true, status_code PARTIAL_REFUNDED, does NOT call voidPayment (production regression)', async () => {
			// Regression test: this status previously fell into the catch-all `else`
			// branch, which calls voidPayment() — voiding a transaction that was
			// already (partially) refunded directly on the UL panel.
			axios.get.mockResolvedValueOnce({
				data: {
					status: 'Partially Refunded',
					transactionId: 'TRX-PR-SL',
					amount: 1245,
					capture_amount: 1245,
					refunded_amount: 1092.25,
				},
			});
			jest.spyOn(client, 'voidPayment');

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(client.voidPayment).not.toHaveBeenCalled();
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PARTIAL_REFUNDED');
		});

		it('"Refunded" (fully refunded) → success:true, status_code REFUNDED, does NOT call voidPayment', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					status: 'Refunded',
					transactionId: 'TRX-FR-SL',
					amount: 500,
					capture_amount: 500,
					refunded_amount: 500,
				},
			});
			jest.spyOn(client, 'voidPayment');

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(client.voidPayment).not.toHaveBeenCalled();
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REFUNDED');
		});
	});

	// ---------- refund ----------
	describe('refund', () => {
		it('maps status "Refunded" → REFUNDED (success true)', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'Refunded', reference: 'RF-1', order_id: 'OID-REF', completed: '2025-01-01' },
			});

			const res = await client.refund(reqId, orderBase, credential, 500);
			expect(axios.post).toHaveBeenCalledWith(
				`${credential.urbanledgerURL}payments/${orderBase.acquirer_transaction_id}/refunds`,
				{ amount: 500 / 100 },
				expect.objectContaining({
					headers: {
						'Content-Type': 'application/json',
						mid: credential.mid,
						'terminal-id': credential['terminal id'],
					},
					metadata: expect.objectContaining({ steps: Steps.refundOrder }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('RF-1');
			expect(res.payment_id).toBe(orderBase.trans_id);
			expect(res.payment_gateway_response.supplier_id).toBe('OID-REF');
		});

		it('maps status "Refund Declined" → REFUND_FAILED (success true)', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'Refund Declined', reference: 'RF-D', order_id: 'OID-REF' },
			});

			const res = await client.refund(reqId, orderBase, credential, 100);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_FAILED');
			expect(res.payment_ref).toBe('RF-D');
		});

		it('maps other status → REFUND_PENDING (success true)', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'Queued', reference: 'RF-Q' },
			});

			const res = await client.refund(reqId, orderBase, credential, 100);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PENDING');
			expect(res.payment_ref).toBe('RF-Q');
		});

		it('handles API error → status:false with message', async () => {
			const err = new Error('bad');
			err.response = { data: { message: 'Refund not allowed' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, orderBase, credential, 100);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Refund not allowed');
		});

		it('handles network error (no response) → status:false without message', async () => {
			const err = new Error('timeout'); // no response -> code returns { status:false } only
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, orderBase, credential, 100);
			expect(res.status).toBe(false);
			expect(res.message).toBeUndefined(); // match implementation
		});
	});

	// ---------- charge ----------
	describe('charge', () => {
		it('posts capture and returns status true with status_code', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'Captured', message: 'ok' } });

			const res = await client.charge(reqId, orderBase);
			expect(axios.post).toHaveBeenCalledWith(
				`${orderBase.acquirer_info.urbanledgerURL}payments/${orderBase.acquirer_transaction_id}/captures`,
				expect.objectContaining({
					amount: Number(orderBase.amount),
					reference: '',
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						mid: orderBase.acquirer_info.mid,
						'terminal-id': orderBase.acquirer_info['terminal id'],
					}),
					metadata: expect.objectContaining({ steps: Steps.charge }),
				})
			);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('Captured');
		});

		it('handles capture error → status false', async () => {
			axios.post.mockRejectedValueOnce(new Error('cap err'));
			const res = await client.charge(reqId, orderBase);
			expect(res.status).toBe(false);
		});
	});

	// ---------- helpers: makeChargeRequest / voidPayment ----------
	describe('makeChargeRequest & voidPayment (smoke)', () => {
		it('makeChargeRequest returns success true on API ok', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'Captured', message: 'ok' } });

			const res = await client.makeChargeRequest(reqId, orderBase, 'REF-9');
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('Captured');
		});

		it('voidPayment returns success false on API error', async () => {
			const err = new Error('void fail');
			err.response = { data: { message: 'bad void' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.voidPayment(reqId, orderBase, 'REF-10');
			expect(res.success).toBe(false);
			expect(res.status_code).toBe('VOID_FAILED');
			expect(res.message).toBe('bad void');
		});
	});

	// ---------- webhook ----------
	describe('webhook', () => {
		it('payment.captured → CAPTURED (read current order, then guarded update)', async () => {
			const hook = { event: 'payment.captured', data: { transactionId: 'TRX-1', amount: 10 } };
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue({ _id: 'OID-1', trans_id: 'TXN-1', status: 'INPROGRESS' }),
			});
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-1', trans_id: 'TXN-1', status: 'CAPTURED' });

			const webRes = await client.webhook(hook);
			expect(Order.findOne).toHaveBeenCalledWith({
				$or: [{ acquirer_transaction_id: 'TRX-1' }, { temp_order_id: 'TRX-1' }],
			});
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ _id: 'OID-1' },
				{ $set: { status: 'CAPTURED' } },
				{ new: true, lean: true }
			);
			expect(webRes.status).toBe(true);
			expect(webRes.status_code).toBe('CAPTURED');
			expect(webRes.transaction_id).toBe('TXN-1');
		});

		it('refund.partial_refunded event (UL panel-initiated refund) → PARTIAL_REFUNDED, not FAIL', async () => {
			// Regression test for production incident: this event was previously
			// unhandled and fell into `default: status_code = 'FAIL'`, incorrectly
			// flipping a CAPTURED order to FAIL.
			const hook = {
				event: 'refund.partial_refunded',
				data: { order_id: 'ORDER-UL-SL-1', amount: 1245, refunded_amount: 1092.25 },
			};
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue({ _id: 'OID-7', trans_id: 'TXN-007', status: 'CAPTURED' }),
			});
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-7', trans_id: 'TXN-007', status: 'PARTIAL_REFUNDED' });

			const res = await client.webhook(hook);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('PARTIAL_REFUNDED');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ _id: 'OID-7' },
				{ $set: { status: 'PARTIAL_REFUNDED' } },
				{ new: true, lean: true }
			);
		});

		it('unrecognized event on a CAPTURED order → status left unchanged, no DB write', async () => {
			const hook = { event: 'some.unknown.event', data: { transactionId: 'TRX-GUARD', amount: 10 } };
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue({ _id: 'OID-8', trans_id: 'TXN-008', status: 'CAPTURED' }),
			});

			const res = await client.webhook(hook);

			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
			expect(res.status).toBe(true);
			expect(res.order.status).toBe('CAPTURED');
			expect(res.status_code).toBe('CAPTURED');
		});

		it('order not found → returns status false', async () => {
			const hook = { event: 'payment.captured', data: { transactionId: 'TRX-NO', amount: 1 } };
			Order.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });

			const res = await client.webhook(hook);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Order not found/i);
			expect(res.status_code).toBe('CAPTURED');
		});

		it('invalid webhook data → returns status false with error message', async () => {
			const res = await client.webhook({ foo: 'bar' });
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Invalid webhook data/i);
		});

		it('DB error is caught and mapped to error message', async () => {
			const hook = { event: 'payment.captured', data: { transactionId: 'TRX-ERR', amount: 10 } };
			Order.findOne.mockReturnValue({ lean: jest.fn().mockRejectedValue(new Error('DB fail')) });

			const res = await client.webhook(hook);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Error processing Urbanledger webhook/i);
			expect(typeof res.error).toBe('string');
		});
	});
});
