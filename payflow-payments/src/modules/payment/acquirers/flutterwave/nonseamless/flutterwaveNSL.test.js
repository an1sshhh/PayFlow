const { FlutterwaveNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../database/models/refundModel.js', () => ({ find: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => amt),
}));

describe('FlutterwaveNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-FLW-NSL';
	const credential = {
		SECRET_KEY: 'FLWSECK_TEST-secret',
		SECRET_HASH: 'my-secret-hash',
		BASE_URL: 'https://api.flutterwave.com/v3',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'KES',
		amount: 499.0,
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_email: 'jd@example.com',
		customer_mobile: '254700000000',
		ord_title: 'Order title',
		desc: 'desc',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new FlutterwaveNonSeamlessClient();
		jest.clearAllMocks();
		// Default: no refund records exist → existing payment flow.
		Refund.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
	});

	describe('createOrder', () => {
		it('redirects to the hosted link and saves tx_ref as temp_order_id', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: 'success',
					message: 'Hosted Link',
					data: { link: 'https://checkout.flutterwave.com/v3/hosted/pay/abc' },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://checkout.flutterwave.com/v3/hosted/pay/abc');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: order.trans_id });

			const [url, payload, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.flutterwave.com/v3/payments');
			expect(payload.tx_ref).toBe(order.trans_id);
			expect(payload.amount).toBe(499);
			expect(payload.currency).toBe('KES');
			expect(payload.redirect_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(cfg.headers.Authorization).toBe(`Bearer ${credential.SECRET_KEY}`);
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { SECRET_KEY: '' });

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

		it('classifies an acquirer rejection as ACQUIRER on a non-success response', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'error', message: 'Invalid currency' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: 'Invalid currency',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a successful transaction and records the payment id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'success', data: { id: 12345, tx_ref: 'TXN-1', status: 'successful' } },
			});
			const ord = { ...order, callbackdata: { transaction_id: '12345' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(axios.get.mock.calls[0][0]).toBe('https://api.flutterwave.com/v3/transactions/12345/verify');
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('successful');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('12345');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: '12345' });
			// payment_status is always present; refund_status omitted when no refunds.
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'successful' }));
			expect(res.data.refund_status).toBeUndefined();
		});

		it('verifies by tx_ref when no transaction id is available', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'success', data: { id: 777, tx_ref: 'TXN-1', status: 'pending' } },
			});
			const ord = { ...order, temp_order_id: 'TXN-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(axios.get.mock.calls[0][0]).toBe(
				'https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=TXN-1'
			);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a failed transaction as ACQUIRER with the processor response', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					status: 'success',
					data: { id: 12346, tx_ref: 'TXN-1', status: 'failed', processor_response: 'Insufficient Funds' },
				},
			});
			const ord = { ...order, callbackdata: { transaction_id: '12346' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('Insufficient Funds');
			expect(res.data.failure_message).toBe('Insufficient Funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a cancelled transaction as USER', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'success', data: { id: 12347, tx_ref: 'TXN-1', status: 'cancelled' } },
			});
			const ord = { ...order, callbackdata: { transaction_id: '12347' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
		});

		it('returns OUR_END failure when no reference is present', async () => {
			const ord = { ...order, trans_id: '', temp_order_id: '', callbackdata: {} };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});

		// ---------------- statusCheck: refund table flow ----------------
		describe('statusCheck with existing refund records', () => {
			const verifyData = { status: 'success', data: { id: 12345, tx_ref: 'TXN-1', status: 'successful' } };

			it('calls both APIs and returns refund status when refund records exist', async () => {
				Refund.find.mockReturnValue({
					lean: jest
						.fn()
						.mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: '555', status: 'REFUND_PENDING', amount: 499 }]),
				});
				axios.get.mockResolvedValueOnce({ data: verifyData });
				// Flutterwave GET /refunds/{id} returns the refund object directly (no envelope).
				axios.get.mockResolvedValueOnce({ data: { id: 555, status: 'completed', amount_refunded: 499 } });

				const res = await client.statusCheck(reqId, order, credential);

				expect(res.success).toBe(true);
				// Refund status wins when available.
				expect(res.data.status_code).toBe('REFUNDED');
				expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'successful' }));
				expect(res.data.refund_status).toEqual(
					expect.objectContaining({ status_code: 'REFUNDED', payment_ref: '555', refund_id: '555' })
				);
				expect(res.data.payment_type).toBe('refund');
				expect(axios.get).toHaveBeenCalledWith(
					'https://api.flutterwave.com/v3/refunds/555',
					expect.objectContaining({
						headers: expect.objectContaining({ Authorization: `Bearer ${credential.SECRET_KEY}` }),
					})
				);
			});

			it('maps each Flutterwave refund status to the correct PayFlow internal code', async () => {
				Refund.find.mockReturnValue({
					lean: jest
						.fn()
						.mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: 'REF_X', status: 'REFUND_PENDING', amount: 499 }]),
				});

				const statusMap = {
					completed: 'REFUNDED',
					pending: 'REFUND_PENDING',
					processing: 'REFUND_PENDING',
					failed: 'REFUND_FAILED',
				};
				for (const [nativeStatus, mappedStatus] of Object.entries(statusMap)) {
					axios.get.mockResolvedValueOnce({ data: verifyData });
					axios.get.mockResolvedValueOnce({ data: { id: 555, status: nativeStatus, amount_refunded: 499 } });
					const res = await client.statusCheck(reqId, order, credential);
					expect(res.data.status_code).toBe(mappedStatus);
					expect(res.data.refund_status.status_code).toBe(mappedStatus);
				}
			});

			it('falls back to payment status when refunds API errors', async () => {
				Refund.find.mockReturnValue({
					lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: 'REF_ERR', amount: 50 }]),
				});
				axios.get.mockResolvedValueOnce({ data: verifyData });
				axios.get.mockRejectedValueOnce(new Error('refunds api down'));

				const res = await client.statusCheck(reqId, order, credential);
				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('successful');
				expect(res.data.refund_status).toBeUndefined();
			});

			it('maps a partial refund to PARTIAL_REFUNDED (major refund vs minor order amount)', async () => {
				Refund.find.mockReturnValue({
					lean: jest
						.fn()
						.mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: '555', status: 'REFUND_PENDING', amount: 200 }]),
				});
				// Realistic units: order.amount is minor (49900), refund amount_refunded is major (200).
				const partialOrder = { ...order, amount: 49900 };
				axios.get.mockResolvedValueOnce({ data: verifyData });
				axios.get.mockResolvedValueOnce({ data: { id: 555, status: 'completed', amount_refunded: 200 } });

				const res = await client.statusCheck(reqId, partialOrder, credential);
				expect(res.data.status_code).toBe('PARTIAL_REFUNDED');
				expect(res.data.refund_status.status_code).toBe('PARTIAL_REFUNDED');
			});

			it('falls back to payment status when refunds API returns an error envelope', async () => {
				Refund.find.mockReturnValue({
					lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: 'REF_ERR', amount: 50 }]),
				});
				axios.get.mockResolvedValueOnce({ data: verifyData });
				axios.get.mockResolvedValueOnce({ data: { status: 'error', message: 'Refund not found' } });

				const res = await client.statusCheck(reqId, order, credential);
				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('successful');
				expect(res.data.refund_status).toBeUndefined();
			});

			it('falls back to payment status when refund records have no acq_refund_id', async () => {
				Refund.find.mockReturnValue({
					lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: '', amount: 50 }]),
				});
				axios.get.mockResolvedValueOnce({ data: verifyData });

				const res = await client.statusCheck(reqId, order, credential);
				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('successful');
				expect(res.data.refund_status).toBeUndefined();
			});
		});
	});

	describe('refund', () => {
		it('posts a refund against the transaction id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'success', data: { id: 555, status: 'completed' } },
			});
			const ord = { ...order, acquirer_transaction_id: '12345' };

			const res = await client.refund(reqId, ord, credential, 100);

			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.flutterwave.com/v3/transactions/12345/refund');
			expect(payload).toEqual({ amount: 100 });
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('completed');
			expect(res.refundid).toBe('555');
		});

		it('returns normalized error on refund failure', async () => {
			const err = new Error('Bad');
			err.response = { status: 400, data: { message: 'Transaction not found' } };
			axios.post.mockRejectedValueOnce(err);
			const ord = { ...order, acquirer_transaction_id: '999' };

			const res = await client.refund(reqId, ord, credential, 100);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Transaction not found');
			expect(res.error_code).toBe(400);
		});
	});

	describe('webhook', () => {
		const body = {
			event: 'charge.completed',
			data: { id: 12345, tx_ref: 'TXN-1', status: 'successful' },
		};

		it('verifies a matching verif-hash header', async () => {
			const res = await client.webhook(reqId, { headers: { 'verif-hash': 'my-secret-hash' }, body }, credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('successful');
			expect(res.data.payment_id).toBe('12345');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('rejects a tampered verif-hash header', async () => {
			const res = await client.webhook(reqId, { headers: { 'verif-hash': 'wrong-hash-value' }, body }, credential);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});

		it('rejects when the verif-hash header is missing', async () => {
			const res = await client.webhook(reqId, { headers: {}, body }, credential);
			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});

		it('classifies a verified failed webhook as ACQUIRER', async () => {
			const failedBody = {
				event: 'charge.completed',
				data: { id: 12346, tx_ref: 'TXN-1', status: 'failed', processor_response: 'Do not honour' },
			};

			const res = await client.webhook(
				reqId,
				{ headers: { 'verif-hash': 'my-secret-hash' }, body: failedBody },
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Do not honour');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
