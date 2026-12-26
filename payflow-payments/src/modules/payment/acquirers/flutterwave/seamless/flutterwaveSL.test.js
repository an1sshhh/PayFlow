const crypto = require('crypto');

const { FlutterwaveSeamlessClient } = require('./index.js');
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
	convertRefundAmount: jest.fn((amt) => amt),
}));

/** Decrypts the 3DES-ECB `client` payload the same way Flutterwave would. */
function decryptPayload(ciphertext, encryptionKey) {
	const decipher = crypto.createDecipheriv('des-ede3', Buffer.from(encryptionKey, 'utf8'), null);
	let decrypted = decipher.update(ciphertext, 'base64', 'utf8');
	decrypted += decipher.final('utf8');
	return JSON.parse(decrypted);
}

describe('FlutterwaveSeamlessClient', () => {
	let client;
	const reqId = 'REQ-FLW-SL';
	const credential = {
		SECRET_KEY: 'FLWSECK_TEST-secret',
		ENCRYPTION_KEY: 'FLWSECK_TESTabcdef123456', // 24 chars (3DES key)
		SECRET_HASH: 'my-secret-hash',
		BASE_URL: 'https://api.flutterwave.com/v3',
	};
	const baseOrder = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'KES',
		amount: 499.0,
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_email: 'jd@example.com',
		customer_mobile: '254700000000',
		callbackdata: {},
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '5531886652142950',
				exp_date: '09/32',
				card_cvv: '564',
				card_holder_name: 'John Doe',
			},
		},
	};

	beforeEach(() => {
		client = new FlutterwaveSeamlessClient();
		jest.clearAllMocks();
		// Default: no refund records exist → existing payment flow.
		Refund.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('fails closed with OUR_END failure_reason when ENCRYPTION_KEY is missing', async () => {
			const res = await client.createOrder(reqId, baseOrder, null, { SECRET_KEY: 'x' });

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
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

		it('charges an encrypted card payload and hands a straight-through success to our response handler', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'success', message: 'Charge initiated', data: { id: 12345, status: 'successful' } },
			});

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://merchant.example.com/core/payment/response/OID-1',
			});
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ temp_order_id: baseOrder.trans_id, acquirer_transaction_id: '12345' }
			);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.flutterwave.com/v3/charges?type=card');
			expect(cfg.headers.Authorization).toBe(`Bearer ${credential.SECRET_KEY}`);
			// Only the encrypted `client` field is sent — never plaintext card data.
			expect(Object.keys(body)).toEqual(['client']);
			expect(JSON.stringify(body)).not.toContain(baseOrder.payment_method_details.card_details.card_number);
			const decrypted = decryptPayload(body.client, credential.ENCRYPTION_KEY);
			expect(decrypted).toEqual(
				expect.objectContaining({
					card_number: '5531886652142950',
					cvv: '564',
					expiry_month: '09',
					expiry_year: '32',
					currency: 'KES',
					amount: 499,
					tx_ref: 'TXN-1',
					email: 'jd@example.com',
					redirect_url: 'https://merchant.example.com/core/payment/response/OID-1',
				})
			);
		});

		it('redirect authorization mode -> POST_FORM redirect to the 3DS url', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: 'success',
					meta: { authorization: { mode: 'redirect', redirect: 'https://flw.example.com/3ds/abc' } },
					data: { id: 555, status: 'pending' },
				},
			});

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://flw.example.com/3ds/abc',
			});
		});

		it('persists a 3DS-step failure when redirect mode has no redirect url', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: 'success',
					meta: { authorization: { mode: 'redirect' } },
					data: { id: 556, status: 'pending' },
				},
			});

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'NO_REDIRECT_URL',
						step: '3DS',
					}),
				}
			);
		});

		it('fails closed on unsupported interactive auth modes (pin/otp)', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: 'success',
					meta: { authorization: { mode: 'pin', fields: ['pin'] } },
					data: { id: 557, status: 'pending' },
				},
			});

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'UNSUPPORTED_AUTH_MODE',
						step: 'AUTHORIZATION',
					}),
				}
			);
		});

		it('persists ACQUIRER failure_reason with CREATE_ORDER step on a synchronous decline', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: 'success',
					data: { id: 12346, status: 'failed', processor_response: 'Insufficient Funds' },
				},
			});

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: 'Insufficient Funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists USER failure_reason when the charge is cancelled', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'success', data: { id: 12347, status: 'cancelled' } },
			});

			await client.createOrder(reqId, baseOrder, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'USER',
						message: 'Payment cancelled by customer',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists ACQUIRER failure_reason on an API error response and OUR_END on a network error', async () => {
			const apiErr = new Error('Request failed');
			apiErr.response = { status: 400, data: { status: 'error', code: 'ERR_CARD', message: 'Invalid card' } };
			axios.post.mockRejectedValueOnce(apiErr);

			let res = await client.createOrder(reqId, baseOrder, null, credential);
			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'ERR_CARD',
						message: 'Invalid card',
						step: 'CREATE_ORDER',
					}),
				}
			);

			jest.clearAllMocks();
			axios.post.mockRejectedValueOnce(new Error('Network Error'));

			res = await client.createOrder(reqId, baseOrder, null, credential);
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

	describe('statusCheck', () => {
		it('verifies by transaction id and returns success for a successful transaction', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'success', data: { id: 12345, tx_ref: 'TXN-1', status: 'successful' } },
			});
			const ord = { ...baseOrder, acquirer_transaction_id: '12345' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(axios.get.mock.calls[0][0]).toBe('https://api.flutterwave.com/v3/transactions/12345/verify');
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('successful');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('12345');
			expect(res.data.failure_source).toBeUndefined();
			// payment_status is always present; refund_status omitted when no refunds.
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'successful' }));
			expect(res.data.refund_status).toBeUndefined();
		});

		it('verifies by tx_ref when no transaction id is available', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'success', data: { id: 777, tx_ref: 'TXN-1', status: 'pending' } },
			});
			const ord = { ...baseOrder, temp_order_id: 'TXN-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(axios.get.mock.calls[0][0]).toBe(
				'https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=TXN-1'
			);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns flat ACQUIRER failure_* fields on a failed transaction', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					status: 'success',
					data: { id: 12346, tx_ref: 'TXN-1', status: 'failed', processor_response: 'Do not honour' },
				},
			});
			const ord = { ...baseOrder, acquirer_transaction_id: '12346' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_message: 'Do not honour',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('returns OUR_END failure_* fields when no reference is present', async () => {
			const ord = { ...baseOrder, trans_id: '', temp_order_id: '', callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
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

				const res = await client.statusCheck(reqId, baseOrder, credential);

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
					const res = await client.statusCheck(reqId, baseOrder, credential);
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

				const res = await client.statusCheck(reqId, baseOrder, credential);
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
				const partialOrder = { ...baseOrder, amount: 49900 };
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

				const res = await client.statusCheck(reqId, baseOrder, credential);
				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('successful');
				expect(res.data.refund_status).toBeUndefined();
			});

			it('falls back to payment status when refund records have no acq_refund_id', async () => {
				Refund.find.mockReturnValue({
					lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN-1', acq_refund_id: '', amount: 50 }]),
				});
				axios.get.mockResolvedValueOnce({ data: verifyData });

				const res = await client.statusCheck(reqId, baseOrder, credential);
				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('successful');
				expect(res.data.refund_status).toBeUndefined();
			});
		});
	});

	describe('refund', () => {
		it('posts a refund against the transaction id using the converted amount', async () => {
			convertRefundAmount.mockReturnValueOnce(499);
			axios.post.mockResolvedValueOnce({
				data: { status: 'success', data: { id: 555, status: 'completed' } },
			});
			const ord = { ...baseOrder, acquirer_transaction_id: '12345' };

			const res = await client.refund(reqId, ord, credential, 499);

			expect(convertRefundAmount).toHaveBeenCalledWith(499, 'FLUTTERWAVE', 'SL');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.flutterwave.com/v3/transactions/12345/refund');
			expect(payload).toEqual({ amount: 499 });
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('completed');
			expect(res.refundid).toBe('555');
		});

		it('returns normalized error on refund failure', async () => {
			const err = new Error('Bad');
			err.response = { status: 400, data: { message: 'Transaction not found' } };
			axios.post.mockRejectedValueOnce(err);
			const ord = { ...baseOrder, acquirer_transaction_id: '999' };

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
			const res = await client.webhook({ headers: { 'verif-hash': 'my-secret-hash' }, body, credential });

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('successful');
			expect(res.data.payment_id).toBe('12345');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('rejects a tampered or missing verif-hash header', async () => {
			const tampered = await client.webhook({ headers: { 'verif-hash': 'wrong-hash-value' }, body, credential });
			expect(tampered.verified).toBe(false);
			expect(tampered.success).toBe(false);

			const missing = await client.webhook({ headers: {}, body, credential });
			expect(missing.verified).toBe(false);
			expect(missing.success).toBe(false);
		});

		it('classifies a verified failed webhook as ACQUIRER with WEBHOOK step', async () => {
			const failedBody = {
				event: 'charge.completed',
				data: { id: 12346, tx_ref: 'TXN-1', status: 'failed', processor_response: 'Do not honour' },
			};

			const res = await client.webhook({ headers: { 'verif-hash': 'my-secret-hash' }, body: failedBody, credential });

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_message: 'Do not honour',
					failure_step: 'WEBHOOK',
				})
			);
		});
	});
});
