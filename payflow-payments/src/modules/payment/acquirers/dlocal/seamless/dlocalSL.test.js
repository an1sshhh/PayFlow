const crypto = require('crypto');

const { DlocalSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));
jest.mock('../../../../../database/models/refundModel.js', () => ({
	find: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => amt),
}));

describe('DlocalSeamlessClient', () => {
	let client;

	const credential = {
		X_LOGIN: 'login_1',
		X_TRANS_KEY: 'trans_key_1',
		SECRET_KEY: 'secret_1',
		COUNTRY: 'BR',
		BASE_URL: 'https://sandbox.dlocal.com',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 123.45,
		curr_code: 'brl',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		billing_details: { country: 'AR', document: '53033315550' },
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	beforeEach(() => {
		client = new DlocalSeamlessClient();
		jest.clearAllMocks();
		// Default: no refund records exist → existing payment flow.
		Refund.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };

			const res = await client.createOrder('REQ1', order, {}, credential);

			expect(axios.post).not.toHaveBeenCalled();
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
		});

		it('CARD PAID -> saves temp_order_id and redirects to our response handler', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({ id: 'PAY_1', status: 'PAID' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ2', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'PAY_1' });
			expect(res).toEqual({
				success: true,
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://merchant.example.com/core/payment/response/OID_1',
			});
		});

		it('sends a DIRECT payment with major-unit amount and parsed card expiry', async () => {
			const sp = jest.spyOn(client, 'createPayment').mockResolvedValueOnce({ id: 'PAY_2', status: 'PAID' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			await client.createOrder('REQ3', baseOrder, {}, credential);

			const payload = sp.mock.calls[0][2];
			expect(payload.amount).toBe(123.45); // MAJOR units — no *100
			expect(payload.currency).toBe('BRL');
			expect(payload.country).toBe('BR');
			expect(payload.payment_method_flow).toBe('DIRECT');
			expect(payload.payer).toEqual({ name: 'A B', email: 'a@example.com', document: '53033315550' });
			expect(payload.card).toEqual({
				number: '4111111111111111',
				expiration_month: 12,
				expiration_year: 2030,
				cvv: '123',
				holder_name: 'A B',
			});
			expect(payload.notification_url).toBe('https://merchant.example.com/core/acquirer_webhook/dlocal');
			expect(payload.callback_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
		});

		it('CARD PENDING with three_dsecure redirect -> redirects the customer to 3DS', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				id: 'PAY_3',
				status: 'PENDING',
				three_dsecure: { redirect_url: 'https://sandbox.dlocal.com/three_ds/PAY_3' },
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(res).toEqual({
				success: true,
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://sandbox.dlocal.com/three_ds/PAY_3',
			});
		});

		it('persists ACQUIRER failure_reason with CREATE_ORDER step on a REJECTED payment', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				id: 'PAY_4',
				status: 'REJECTED',
				status_code: 309,
				status_detail: 'Card expired',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toBe('Card expired');
			// First updateOne saves temp_order_id, second persists failure_reason.
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '309',
						message: 'Card expired',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists USER failure_reason on a CANCELLED payment', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				id: 'PAY_5',
				status: 'CANCELLED',
				status_code: 200,
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ6', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'USER',
						code: '200',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists ACQUIRER failure_reason with 3DS step on an authentication-related REJECTED', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				id: 'PAY_6',
				status: 'REJECTED',
				status_code: 320,
				status_detail: '3D Secure authentication failed',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ7', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '320',
						step: '3DS',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on a request/validation exception', async () => {
			const err = new Error('Bad Request');
			err.response = { status: 400, data: { code: 5001, message: 'Invalid parameter: card.number' } };
			jest.spyOn(client, 'createPayment').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ8', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: '5001',
						message: 'Invalid parameter: card.number',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('createPayment', () => {
		it('posts the exact signed JSON body with V2-HMAC headers', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'PAY_X', status: 'PAID' } });

			const payload = { amount: 10, currency: 'BRL' };
			const res = await client.createPayment('REQX', baseOrder, payload, credential);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.dlocal.com/secure_payments');
			expect(body).toBe(JSON.stringify(payload));
			const expected = crypto
				.createHmac('sha256', credential.SECRET_KEY)
				.update(`${credential.X_LOGIN}${cfg.headers['X-Date']}${body}`)
				.digest('hex');
			expect(cfg.headers).toEqual(
				expect.objectContaining({
					'X-Login': 'login_1',
					'X-Trans-Key': 'trans_key_1',
					'X-Version': '2.1',
					'Content-Type': 'application/json',
					Authorization: `V2-HMAC-SHA256, Signature: ${expected}`,
				})
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ id: 'PAY_X', status: 'PAID' });
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload on PAID', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_100' };
			const payment = { id: 'PAY_100', status: 'PAID', order_id: 'TXN_001' };
			axios.get.mockResolvedValueOnce({ data: payment });

			const res = await client.statusCheck('REQ9', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://sandbox.dlocal.com/payments/PAY_100',
				expect.objectContaining({
					headers: expect.objectContaining({ 'X-Login': 'login_1' }),
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.data).toEqual({
				status_code: 'PAID',
				payment_ref: 'TXN_001',
				payment_id: 'PAY_100',
				raw_response: payment,
				payment_status: expect.objectContaining({ status_code: 'PAID' }),
			});
			expect(res.data.refund_status).toBeUndefined();
		});

		it('fails when temp_order_id is missing', async () => {
			const res = await client.statusCheck('REQ10', { ...baseOrder }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
		});

		it('returns flat ACQUIRER failure_* fields on a REJECTED payment', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_101' };
			axios.get.mockResolvedValueOnce({
				data: { id: 'PAY_101', status: 'REJECTED', status_code: 300, status_detail: 'The payment was rejected' },
			});

			const res = await client.statusCheck('REQ11', order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REJECTED');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '300',
					failure_message: 'The payment was rejected',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields on a PENDING payment', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_102' };
			axios.get.mockResolvedValueOnce({ data: { id: 'PAY_102', status: 'PENDING' } });

			const res = await client.statusCheck('REQ12', order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'PENDING' }));
		});

		// ---------------- statusCheck: refund table flow ----------------
		describe('statusCheck with existing refund records', () => {
			const payment = { id: 'PAY_200', status: 'PAID', order_id: 'TXN_001' };

			it('calls both APIs and returns refund status when refund records exist', async () => {
				Refund.find.mockReturnValue({
					lean: jest
						.fn()
						.mockResolvedValue([
							{ trans_id: 'TXN_001', acq_refund_id: 'REF_1', status: 'REFUND_PENDING', amount: 123.45 },
						]),
				});
				axios.get.mockResolvedValueOnce({ data: payment });
				axios.get.mockResolvedValueOnce({
					data: {
						id: 'REF_1',
						status: 'SUCCESS',
						amount: 123.45,
						status_detail: 'Refund processed successfully',
					},
				});

				const res = await client.statusCheck('REQ13', { ...baseOrder, temp_order_id: 'PAY_200' }, credential);

				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('REFUNDED');
				expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'PAID' }));
				expect(res.data.refund_status).toEqual(
					expect.objectContaining({ status_code: 'REFUNDED', payment_ref: 'REF_1', refund_id: 'REF_1' })
				);
				expect(res.data.payment_type).toBe('refund');
				expect(axios.get).toHaveBeenCalledWith(
					'https://sandbox.dlocal.com/refunds/REF_1',
					expect.objectContaining({
						headers: expect.objectContaining({ 'X-Login': 'login_1' }),
						metadata: expect.objectContaining({ steps: Steps.fetchRefunds }),
					})
				);
			});

			it('maps each dLocal refund status to the correct PayFlow internal code', async () => {
				Refund.find.mockReturnValue({
					lean: jest
						.fn()
						.mockResolvedValue([
							{ trans_id: 'TXN_001', acq_refund_id: 'REF_X', status: 'REFUND_PENDING', amount: 123.45 },
						]),
				});

				const statusMap = {
					SUCCESS: 'REFUNDED',
					PENDING: 'REFUND_PENDING',
					REJECTED: 'REFUND_FAILED',
					CANCELLED: 'REFUND_FAILED',
				};
				for (const [nativeStatus, mappedStatus] of Object.entries(statusMap)) {
					axios.get.mockResolvedValueOnce({ data: payment });
					axios.get.mockResolvedValueOnce({
						data: { id: 'REF_X', status: nativeStatus, amount: 123.45, status_detail: `${nativeStatus} detail` },
					});
					const res = await client.statusCheck('REQ14', { ...baseOrder, temp_order_id: 'PAY_200' }, credential);
					expect(res.data.status_code).toBe(mappedStatus);
					expect(res.data.refund_status.status_code).toBe(mappedStatus);
				}
			});

			it('falls back to payment status when refunds API errors', async () => {
				Refund.find.mockReturnValue({
					lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN_001', acq_refund_id: 'REF_ERR', amount: 50 }]),
				});
				axios.get.mockResolvedValueOnce({ data: payment });
				const err = new Error('refunds api down');
				axios.get.mockRejectedValueOnce(err);

				const res = await client.statusCheck('REQ15', { ...baseOrder, temp_order_id: 'PAY_200' }, credential);
				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('PAID');
				expect(res.data.refund_status).toBeUndefined();
			});

			it('falls back to payment status when refund records have no acq_refund_id', async () => {
				Refund.find.mockReturnValue({
					lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN_001', acq_refund_id: '', amount: 50 }]),
				});
				axios.get.mockResolvedValueOnce({ data: payment });

				const res = await client.statusCheck('REQ16', { ...baseOrder, temp_order_id: 'PAY_200' }, credential);
				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('PAID');
				expect(res.data.refund_status).toBeUndefined();
			});
		});
	});

	describe('refund', () => {
		it('posts a signed refund with the converted (major-unit) amount', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_200' };
			convertRefundAmount.mockReturnValueOnce(55.55);
			axios.post.mockResolvedValueOnce({ data: { id: 'REF_1', status: 'SUCCESS' } });

			const res = await client.refund('REQ13', order, credential, 55.55);

			expect(convertRefundAmount).toHaveBeenCalledWith(55.55, 'DLOCAL', 'SL');
			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.dlocal.com/refunds');
			expect(JSON.parse(body)).toEqual({ payment_id: 'PAY_200', amount: 55.55, currency: 'BRL' });
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));
			expect(res).toEqual({
				success: true,
				status_code: 'SUCCESS',
				refundid: 'REF_1',
				raw_response: { id: 'REF_1', status: 'SUCCESS' },
			});
		});

		it('returns normalized error on refund failure', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_201' };
			const err = new Error('Bad');
			err.response = { status: 400, data: { code: 4000, message: 'Refund not allowed' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund('REQ14', order, credential, 10);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Refund not allowed');
			expect(res.error_code).toBe(400);
		});
	});

	describe('webhook', () => {
		function signedWebhook(payment) {
			const rawBody = JSON.stringify(payment);
			const xDate = '2026-07-08T10:00:00.000Z';
			const signature = crypto
				.createHmac('sha256', credential.SECRET_KEY)
				.update(`${credential.X_LOGIN}${xDate}${rawBody}`)
				.digest('hex');
			return {
				headers: {
					'x-login': credential.X_LOGIN,
					'x-date': xDate,
					authorization: `V2-HMAC-SHA256, Signature: ${signature}`,
				},
				rawBody,
				body: payment,
			};
		}

		it('verifies the V2-HMAC signature and reports success on PAID', async () => {
			const payment = { id: 'PAY_300', status: 'PAID', order_id: 'TXN_001' };

			const res = await client.webhook('REQ15', signedWebhook(payment), credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PAID');
			expect(res.data.payment_ref).toBe('TXN_001');
		});

		it('adds USER failure_* fields on a verified EXPIRED notification', async () => {
			const payment = { id: 'PAY_301', status: 'EXPIRED' };

			const res = await client.webhook('REQ16', signedWebhook(payment), credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_step: 'WEBHOOK',
				})
			);
		});

		it('rejects a notification with an invalid signature', async () => {
			const payment = { id: 'PAY_302', status: 'PAID' };
			const webhookData = signedWebhook(payment);
			webhookData.headers.authorization = 'V2-HMAC-SHA256, Signature: ' + 'ab'.repeat(32);

			const res = await client.webhook('REQ17', webhookData, credential);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
