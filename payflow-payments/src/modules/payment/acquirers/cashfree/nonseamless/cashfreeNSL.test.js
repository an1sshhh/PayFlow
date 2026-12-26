jest.mock('../../../../../shared/axios/axiosLogger', () => ({
	post: jest.fn(),
	get: jest.fn(),
	create: jest.fn(() => ({ post: jest.fn(), get: jest.fn() })),
}));

jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount),
}));

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));

jest.mock('../../../../../database/models/refundModel.js', () => ({
	findOne: jest.fn(),
}));

const { CashfreeNonSeamlessClient } = require('./index.js');
const Refund = require('../../../../../database/models/refundModel');
const axios = require('../../../../../shared/axios/axiosLogger');
const { viewTypes } = require('../../../types');
const { Steps } = require('../../acqNames');

describe('CashfreeNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-CF';

	const credential = {
		APP_ID: 'app_123',
		SECRET_KEY: 'sec_456',
		BASE_URL: 'https://sandbox.cashfree.com', // host only; both methods append their own path
		SANDBOX: true,
	};

	const order = {
		_id: 'OID123',
		trans_id: 'ORD_789',
		amount: 199.5,
		customer_first_name: 'Riya',
		customer_last_name: 'K',
		customer_email: 'riya@example.com',
		customer_mobile: '9999999999',
	};

	beforeEach(() => {
		client = new CashfreeNonSeamlessClient();
		jest.clearAllMocks();
		// Default: no refund record exists for the order → existing payment flow.
		Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
	});

	//
	// createOrder
	//
	describe('createOrder', () => {
		it('returns a RENDER payload with the SDK checkout bridge page when session created', async () => {
			axios.post.mockResolvedValueOnce({ data: { payment_session_id: 'psess_1' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(axios.post).toHaveBeenCalledWith(
				`${credential.BASE_URL}/pg/orders`,
				expect.objectContaining({
					order_id: order.trans_id,
					order_amount: Number(order.amount),
					order_currency: 'INR',
					customer_details: expect.objectContaining({
						customer_name: `${order.customer_first_name} ${order.customer_last_name}`,
						customer_email: order.customer_email,
						customer_phone: order.customer_mobile,
					}),
					order_meta: expect.objectContaining({
						return_url: expect.stringContaining(`/core/payment/response/${order._id}`),
						notify_url: expect.stringContaining(`/core/payment/response/${order._id}`),
					}),
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						'Content-Type': 'application/json',
						'x-api-version': '2025-01-01',
						'x-client-id': credential.APP_ID,
						'x-client-secret': credential.SECRET_KEY,
					}),
					metadata: expect.objectContaining({
						reqId,
						steps: Steps.createOrder,
					}),
				})
			);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('cashfree_checkout');
			expect(res.render_data.method).toBe('GET');
			expect(res.render_data.form_fields.paymentSessionId).toBe('psess_1');
			expect(res.render_data.form_fields.mode).toBe('sandbox');
			expect(res.acquirer_type).toBe('CASHFREE_NSL');
		});

		it('falls back to the default sandbox host when credential.BASE_URL is not set', async () => {
			axios.post.mockResolvedValueOnce({ data: { payment_session_id: 'psess_2' } });

			const credentialWithoutBaseUrl = { APP_ID: 'app_123', SECRET_KEY: 'sec_456' };
			await client.createOrder(reqId, order, null, credentialWithoutBaseUrl);

			expect(axios.post).toHaveBeenCalledWith(
				'https://sandbox.cashfree.com/pg/orders',
				expect.anything(),
				expect.anything()
			);
		});

		it('handles missing payment_session_id -> error render', async () => {
			axios.post.mockResolvedValueOnce({ data: { foo: 'bar' } });

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toBe('Create Order Failed');
		});

		it('handles axios/network error -> acquirer_down flag', async () => {
			const err = new Error('net down');
			err.isAxiosError = true;
			// no response -> network/down
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.errormsg).toBe('Create Order Failed');
			expect(res.message).toMatch(/net down/);
		});
	});

	//
	// statusCheck
	//
	describe('statusCheck', () => {
		it('returns normalized success data from latest payment', async () => {
			const payments = [
				{
					payment_status: 'SUCCESS',
					cf_payment_id: 'cfp_1',
					payment_group: 'card',
					order_id: order.trans_id,
					payment_message: 'Captured',
					entity_status: 'IGNORED',
				},
			];
			// payments API is ALWAYS called; refunds API called too (returns nothing).
			axios.get.mockResolvedValueOnce({ data: payments });
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`https://sandbox.cashfree.com/pg/orders/${order.trans_id}/payments`,
				expect.objectContaining({
					headers: expect.objectContaining({
						'x-api-version': '2022-01-01',
						'x-client-id': credential.APP_ID,
						'x-client-secret': credential.SECRET_KEY,
					}),
					metadata: expect.objectContaining({
						reqId,
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'SUCCESS',
					acquirer_transaction_id: 'cfp_1',
					payment_method: 'card',
					payment_id: order.trans_id,
					message: 'Captured',
				})
			);
			expect(res.data.raw_response).toEqual(payments[0]);
			// payment_status is always present; refund_status is omitted when no refunds.
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'SUCCESS' }));
			expect(res.data.refund_status).toBeUndefined();
			expect(axios.get).toHaveBeenCalledTimes(2);
		});

		it('handles empty payments -> error render', async () => {
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toBe('Status Check Failed');
			expect(res.message).toMatch(/No payments found/);
		});

		it('handles axios error with response message', async () => {
			const err = new Error('bad');
			err.isAxiosError = true;
			err.response = { data: { message: 'Denied' } };
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(false);
			expect(res.message).toBe('Denied');
			expect(res.render_type).toBe(viewTypes.RENDER);
		});

		it('handles axios network error -> acquirer_down true', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true;
			// no response to simulate network down
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.message).toBe('timeout');
		});
	});

	//
	// statusCheck: refund-table-first flow
	//
	describe('statusCheck with existing refund record', () => {
		const refundRecord = { trans_id: order.trans_id, acq_refund_id: 'cfrf_1', status: 'REFUND_PENDING' };
		const payment = {
			payment_status: 'SUCCESS',
			cf_payment_id: 'cfp_1',
			payment_group: 'card',
			order_id: order.trans_id,
			payment_message: 'Captured',
		};

		it('calls both APIs and returns refund status when a refund exists', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			// payments API (always) then refunds API (optional).
			axios.get.mockResolvedValueOnce({ data: [payment] });
			axios.get.mockResolvedValueOnce({
				data: [
					{
						cf_refund_id: 'cfrf_1',
						refund_id: 'REQ-CF',
						refund_amount: 199.5,
						refund_status: 'SUCCESS',
						status_description: 'Refunded',
					},
				],
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(Refund.findOne).toHaveBeenCalledWith({ trans_id: order.trans_id });
			expect(axios.get).toHaveBeenCalledWith(
				`${credential.BASE_URL}/pg/orders/${order.trans_id}/refunds`,
				expect.objectContaining({
					headers: expect.objectContaining({
						'x-api-version': '2025-01-01',
						'x-client-id': credential.APP_ID,
						'x-client-secret': credential.SECRET_KEY,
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
			axios.get.mockResolvedValueOnce({ data: [payment] });
			axios.get.mockResolvedValueOnce({
				data: [
					{ cf_refund_id: 'cfrf_1', refund_amount: 100, refund_status: 'PENDING' },
					{ cf_refund_id: 'cfrf_2', refund_amount: 50, refund_status: 'SUCCESS' },
				],
			});

			const res = await client.statusCheck(reqId, order, credential);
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
				axios.get.mockResolvedValueOnce({ data: [payment] });
				axios.get.mockResolvedValueOnce({
					data: [{ cf_refund_id: 'cfrf_1', refund_status: nativeStatus, refund_amount: 199.5 }],
				});
				const res = await client.statusCheck(reqId, order, credential);
				expect(res.data.status_code).toBe(mappedStatus);
				expect(res.data.refund_status.status_code).toBe(mappedStatus);
			}
		});

		it('falls back to payment status when the refunds API errors', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			const err = new Error('refunds api down');
			err.isAxiosError = true;
			axios.get.mockResolvedValueOnce({ data: [payment] });
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.refund_status).toBeUndefined();
			expect(axios.get).toHaveBeenCalledTimes(2);
		});

		it('falls back to payment status when the refunds API returns no refunds', async () => {
			Refund.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(refundRecord) });
			axios.get.mockResolvedValueOnce({ data: [payment] });
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.refund_status).toBeUndefined();
			expect(axios.get).toHaveBeenCalledTimes(2);
		});
	});

	describe('statusCheck without refund record', () => {
		it('uses the payment status flow when trans_id is not in the refund table', async () => {
			axios.get.mockResolvedValueOnce({
				data: [{ payment_status: 'SUCCESS', cf_payment_id: 'cfp_1', payment_group: 'card', order_id: order.trans_id }],
			});
			axios.get.mockResolvedValueOnce({ data: [] });

			const res = await client.statusCheck(reqId, order, credential);

			expect(Refund.findOne).toHaveBeenCalledWith({ trans_id: order.trans_id });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'SUCCESS' }));
			expect(res.data.refund_status).toBeUndefined();
			// Both the payments and refunds endpoints are hit.
			expect(axios.get).toHaveBeenCalledTimes(2);
			expect(axios.get).toHaveBeenCalledWith(
				`${credential.BASE_URL}/pg/orders/${order.trans_id}/payments`,
				expect.anything()
			);
		});
	});

	//
	// refund
	//
	describe('refund', () => {
		const refundedOrder = { ...order, acquirer_transaction_id: 'cfp_1' };

		it('posts a refund request and returns a normalized success result', async () => {
			const refundResp = {
				cf_payment_id: 'cfp_1',
				cf_refund_id: 'cfrf_1',
				refund_id: 'REQ-CF',
				order_id: order.trans_id,
				refund_amount: 100,
				refund_status: 'SUCCESS',
				status_description: 'In Progress',
				created_at: '2024-01-01T00:00:00+05:30',
			};
			axios.post.mockResolvedValueOnce({ data: refundResp });

			const res = await client.refund(reqId, refundedOrder, credential, 10000);

			expect(axios.post).toHaveBeenCalledWith(
				`${credential.BASE_URL}/pg/orders/${order.trans_id}/refunds`,
				expect.objectContaining({
					refund_amount: 10000,
					refund_id: 'REQCF',
					refund_note: expect.stringContaining(order.trans_id),
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						'Content-Type': 'application/json',
						'x-api-version': '2025-01-01',
						'x-client-id': credential.APP_ID,
						'x-client-secret': credential.SECRET_KEY,
					}),
					metadata: expect.objectContaining({
						reqId,
						steps: Steps.refundOrder,
					}),
				})
			);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.refundid).toBe('cfrf_1');
			expect(res.payment_id).toBe(order.trans_id);
			expect(res.payment_gateway_response.supplier_id).toBe('cfp_1');
		});

		it('maps a PENDING refund_status to REFUND_PENDING', async () => {
			axios.post.mockResolvedValueOnce({
				data: { refund_status: 'PENDING', cf_refund_id: 'cfrf_2', order_id: order.trans_id },
			});

			const res = await client.refund(reqId, refundedOrder, credential, 5000);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PENDING');
		});

		it('maps a FAILED refund_status to REFUND_FAILED with failure fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					refund_status: 'FAILED',
					cf_refund_id: 'cfrf_3',
					order_id: order.trans_id,
					status_description: 'Refund declined',
				},
			});

			const res = await client.refund(reqId, refundedOrder, credential, 5000);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_FAILED');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_message).toBe('Refund declined');
		});

		it('handles a missing/unknown refund_status -> NO_REFERENCE failure', async () => {
			axios.post.mockResolvedValueOnce({ data: { foo: 'bar' } });

			const res = await client.refund(reqId, refundedOrder, credential, 5000);
			expect(res.success).toBe(false);
			expect(res.error_code).toBe('NO_REFERENCE');
		});

		it('handles axios error with acquirer response body -> ACQUIRER failure', async () => {
			const err = new Error('bad request');
			err.isAxiosError = true;
			err.response = { status: 400, data: { code: 'refund_amount_invalid', message: 'Invalid refund amount' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, refundedOrder, credential, 5000);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(false);
			expect(res.message).toBe('Invalid refund amount');
			expect(res.failure_source).toBe('ACQUIRER');
		});

		it('handles axios network error -> acquirer_down true / OUR_END failure', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true;
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, refundedOrder, credential, 5000);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.failure_source).toBe('OUR_END');
		});
	});
});
