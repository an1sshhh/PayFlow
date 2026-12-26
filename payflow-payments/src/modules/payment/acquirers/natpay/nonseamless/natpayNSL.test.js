jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js');

const { NatpayNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

describe('NatpayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-NATP-1';
	const credential = {
		TOKEN: 'tok123',
		MERCHANT_ID: 'MID-9',
		URL: 'https://natpay.example.com/pay',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TX-77',
		amount: 1234,
	};

	beforeEach(() => {
		client = new NatpayNonSeamlessClient();
		jest.clearAllMocks();
	});

	// -------- createOrder --------
	describe('createOrder', () => {
		it('returns a POST_FORM render with correct fields', async () => {
			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res).toEqual(
				expect.objectContaining({
					success: true,
					orderCreated: true,
					render_type: viewTypes.RENDER,
					render_data: expect.objectContaining({
						view_name: 'post_form',
						type: 'POST_FORM',
						action_url: credential.URL,
						method: 'POST',
						form_fields: expect.objectContaining({
							token: credential.TOKEN,
							merchant_id: credential.MERCHANT_ID,
							txn_id: order.trans_id,
							callback: expect.stringContaining(`/core/payment/response/${order._id}`),
							amount: Number(order.amount),
						}),
					}),
				})
			);
		});

		it('classifies createOrder exceptions as OUR_END and persists failure_reason', async () => {
			// Force a synchronous throw inside the try block.
			const badOrder = {
				_id: 'OID-ERR',
				get trans_id() {
					throw new Error('boom');
				},
			};

			const res = await client.createOrder(reqId, badOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(res).toEqual(
				expect.objectContaining({
					failure_source: 'OUR_END',
					failure_code: 'CREATE_ORDER_EXCEPTION',
					failure_message: 'boom',
					failure_step: 'CREATE_ORDER',
				})
			);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID-ERR' },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'boom',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	// -------- statusCheck --------
	describe('statusCheck', () => {
		it('returns success mapping fields when API responds with data', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					data: {
						response: 'APPROVED',
						txnRef: 'NP-REF-1',
						txnId: 'NP-TXN-1',
						message: 'OK',
					},
				},
			});

			const res = await client.statusCheck(
				reqId,
				{
					...order,
					acquirer_info: { STATUS_URL: 'https://api.natpay/status', TOKEN: 'abc' },
				},
				credential
			);

			expect(axios.post).toHaveBeenCalledWith(
				'https://api.natpay/status',
				{ txn_id: order.trans_id },
				expect.objectContaining({
					headers: expect.objectContaining({
						'Content-Type': 'application/json',
						Authorization: expect.stringContaining('Bearer '),
					}),
					metadata: expect.any(Object),
				})
			);

			expect(res).toEqual({
				success: true,
				data: {
					status_code: 'APPROVED',
					acquirer_transaction_id: 'NP-REF-1',
					payment_ref: 'NP-TXN-1',
					payment_id: 'NP-REF-1',
					message: 'OK',
					raw_response: expect.any(Object),
				},
			});
		});

		it('adds ACQUIRER failure_* fields for a terminal FAILED status', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					data: {
						response: 'FAILED',
						txnRef: 'NP-REF-2',
						txnId: 'NP-TXN-2',
						message: 'Insufficient funds',
					},
				},
			});

			const res = await client.statusCheck(
				reqId,
				{
					...order,
					acquirer_info: { STATUS_URL: 'https://api.natpay/status', TOKEN: 'abc' },
				},
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'FAILED',
					failure_message: 'Insufficient funds',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('classifies cancellation statuses as USER', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					data: {
						response: 'CANCELLED',
						txnRef: 'NP-REF-3',
						txnId: 'NP-TXN-3',
						message: 'Transaction cancelled by user',
					},
				},
			});

			const res = await client.statusCheck(
				reqId,
				{
					...order,
					acquirer_info: { STATUS_URL: 'https://api.natpay/status', TOKEN: 'abc' },
				},
				credential
			);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_code: 'CANCELLED',
					failure_message: 'Transaction cancelled by user',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('sets step 3DS when the failure message indicates authentication', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					data: {
						response: 'DECLINED',
						txnRef: 'NP-REF-4',
						txnId: 'NP-TXN-4',
						message: '3DS authentication failed',
					},
				},
			});

			const res = await client.statusCheck(
				reqId,
				{
					...order,
					acquirer_info: { STATUS_URL: 'https://api.natpay/status', TOKEN: 'abc' },
				},
				credential
			);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'DECLINED',
					failure_message: '3DS authentication failed',
					failure_step: '3DS',
				})
			);
		});

		it('does not emit failure_* fields for pending statuses', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					data: {
						response: 'PENDING',
						txnRef: 'NP-REF-5',
						txnId: 'NP-TXN-5',
						message: 'Awaiting confirmation',
					},
				},
			});

			const res = await client.statusCheck(
				reqId,
				{
					...order,
					acquirer_info: { STATUS_URL: 'https://api.natpay/status', TOKEN: 'abc' },
				},
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('returns error render when API data structure is invalid', async () => {
			axios.post.mockResolvedValueOnce({ data: {} });

			const res = await client.statusCheck(
				reqId,
				{
					...order,
					acquirer_info: { STATUS_URL: 'https://api.natpay/status', TOKEN: 'abc' },
				},
				credential
			);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/Invalid response/);
		});

		it('bubbles API error with render error payload', async () => {
			const err = new Error('Bad');
			err.isAxiosError = true;
			err.response = { data: { message: 'Not authorized' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.statusCheck(
				reqId,
				{
					...order,
					acquirer_info: { STATUS_URL: 'https://api.natpay/status', TOKEN: 'abc' },
				},
				credential
			);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Not authorized');
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.errormsg).toMatch(/NatPay Status Check Failed/);
		});
	});

	// -------- webhook --------
	describe('webhook', () => {
		const baseHook = {
			data: {
				transaction_status: 'Completed',
				order_id: 'TX-99',
				pg_order_id: 'PG-1',
				amount: 55,
			},
		};

		it('updates order and returns CAPTURED when status is Completed', async () => {
			Order.findOneAndUpdate.mockResolvedValue({ trans_id: 'TX-99' });

			const res = await client.webhook(baseHook);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TX-99' },
				{
					$set: {
						status: 'CAPTURED',
						acquirer_transaction_id: 'PG-1',
					},
				},
				{ new: true, lean: true }
			);

			expect(res).toEqual({
				status: true,
				order: expect.any(Object),
				status_code: 'CAPTURED',
				amount: 55,
				transaction_id: 'TX-99',
				pay_id: 'PG-1',
				req_body: baseHook,
				acqName: 'NATPAY_NSL',
			});

			expect(res.acqName.toLowerCase()).toBe('natpay_nsl');
		});

		it('maps failure to FAIL and persists failure_reason on the order', async () => {
			Order.findOneAndUpdate.mockResolvedValue({ trans_id: 'TX-11' });
			const hook = {
				data: { ...baseHook.data, transaction_status: 'failure', order_id: 'TX-11', message: 'Payment declined by bank' },
			};

			const res = await client.webhook(hook);
			expect(res.status_code).toBe('FAIL');
			expect(res.transaction_id).toBe('TX-11');

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TX-11' },
				{
					$set: expect.objectContaining({
						status: 'FAIL',
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							code: 'failure',
							message: 'Payment declined by bank',
							step: 'WEBHOOK',
						}),
					}),
				},
				{ new: true, lean: true }
			);
		});

		it('does not write failure_reason for a Completed webhook', async () => {
			Order.findOneAndUpdate.mockResolvedValue({ trans_id: 'TX-99' });

			await client.webhook(baseHook);

			const updateSet = Order.findOneAndUpdate.mock.calls[0][1].$set;
			expect(updateSet.status).toBe('CAPTURED');
			expect(updateSet.failure_reason).toBeUndefined();
		});

		it('returns not-found result if DB update returns null', async () => {
			Order.findOneAndUpdate.mockResolvedValue(null);
			const res = await client.webhook(baseHook);

			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Order not found/);
			expect(res.status_code).toBe('CAPTURED'); // mapping from Completed
			expect(res.pay_id).toBe('PG-1');
		});

		it('rejects invalid webhook structure', async () => {
			const res = await client.webhook({});
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Invalid webhook data/i);
			// Allow any casing from acqNames/Type
			expect((res.acqName || '').toLowerCase()).toBe('natpay_nsl');
		});

		it('handles DB error', async () => {
			Order.findOneAndUpdate.mockRejectedValue(new Error('DB fail'));
			const res = await client.webhook(baseHook);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Error processing NatPay webhook');
			expect(res.error).toBe('DB fail');
		});
	});
});
