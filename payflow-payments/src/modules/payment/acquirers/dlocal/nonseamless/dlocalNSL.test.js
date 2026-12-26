const crypto = require('crypto');

const { DlocalNonSeamlessClient } = require('./index.js');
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

describe('DlocalNonSeamlessClient', () => {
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
	};

	beforeEach(() => {
		client = new DlocalNonSeamlessClient();
		jest.clearAllMocks();
		// Default: no refund records exist → existing payment flow.
		Refund.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
	});

	describe('createOrder', () => {
		it('creates a REDIRECT payment, saves temp_order_id and redirects to redirect_url', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'PAY_1', status: 'PENDING', redirect_url: 'https://sandbox.dlocal.com/collect/pay/PAY_1' },
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'PAY_1' });
			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://sandbox.dlocal.com/collect/pay/PAY_1');
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('DLOCAL_NSL');

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.dlocal.com/payments');
			const payload = JSON.parse(body);
			expect(payload).toEqual(
				expect.objectContaining({
					amount: 123.45,
					currency: 'BRL',
					country: 'BR', // credential.COUNTRY wins over billing country
					payment_method_id: 'CARD',
					payment_method_flow: 'REDIRECT',
					order_id: 'TXN_001',
					notification_url: 'https://merchant.example.com/core/acquirer_webhook/dlocal',
					callback_url: 'https://merchant.example.com/core/payment/response/OID_1',
				})
			);
			expect(payload.payer).toEqual({ name: 'A B', email: 'a@example.com', document: '53033315550' });
		});

		it('sends V2-HMAC signed headers computed over X_LOGIN + X_DATE + rawBody', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'PAY_2', status: 'PENDING', redirect_url: 'https://sandbox.dlocal.com/collect/pay/PAY_2' },
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const [, body, cfg] = axios.post.mock.calls[0];
			expect(cfg.headers).toEqual(
				expect.objectContaining({
					'X-Login': 'login_1',
					'X-Trans-Key': 'trans_key_1',
					'X-Version': '2.1',
					'Content-Type': 'application/json',
					'X-Date': expect.any(String),
				})
			);
			const expected = crypto
				.createHmac('sha256', credential.SECRET_KEY)
				.update(`${credential.X_LOGIN}${cfg.headers['X-Date']}${body}`)
				.digest('hex');
			expect(cfg.headers.Authorization).toBe(`V2-HMAC-SHA256, Signature: ${expected}`);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
		});

		it('persists OUR_END failure_reason and skips the API call when credentials are missing', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, { X_LOGIN: 'login_only' });

			expect(axios.post).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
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
		});

		it('persists ACQUIRER failure_reason on a synchronous REJECTED response', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'PAY_3', status: 'REJECTED', status_code: 300, status_detail: 'The payment was rejected' },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '300',
						message: 'The payment was rejected',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on a request/validation exception', async () => {
			const err = new Error('Bad Request');
			err.response = { status: 400, data: { code: 5001, message: 'Invalid parameter: payer.document' } };
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: '5001',
						message: 'Invalid parameter: payer.document',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success on a PAID payment with no failure_* fields', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_10' };
			const payment = { id: 'PAY_10', status: 'PAID', order_id: 'TXN_001' };
			axios.get.mockResolvedValueOnce({ data: payment });

			const res = await client.statusCheck('REQ6', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://sandbox.dlocal.com/payments/PAY_10',
				expect.objectContaining({
					headers: expect.objectContaining({ 'X-Login': 'login_1', 'X-Version': '2.1' }),
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PAID');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.payment_id).toBe('PAY_10');
			expect(res.data.raw_response).toEqual(payment);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
			// payment_status is always present; refund_status omitted when no refunds.
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'PAID' }));
			expect(res.data.refund_status).toBeUndefined();
		});

		it('returns flat ACQUIRER failure_* fields on a REJECTED payment', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_11' };
			axios.get.mockResolvedValueOnce({
				data: { id: 'PAY_11', status: 'REJECTED', status_code: 309, status_detail: 'Card expired' },
			});

			const res = await client.statusCheck('REQ7', order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('REJECTED');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '309',
					failure_message: 'Card expired',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('returns USER failure_* fields on a CANCELLED payment', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_12' };
			axios.get.mockResolvedValueOnce({ data: { id: 'PAY_12', status: 'CANCELLED', status_code: 200 } });

			const res = await client.statusCheck('REQ8', order, credential);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_code: '200',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('fails with OUR_END when no payment reference is available', async () => {
			const res = await client.statusCheck('REQ9', { ...baseOrder }, credential);

			expect(axios.get).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
		});

		it('does not add failure_* fields on a PENDING payment', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_13' };
			axios.get.mockResolvedValueOnce({ data: { id: 'PAY_13', status: 'PENDING' } });

			const res = await client.statusCheck('REQ10', order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.payment_status).toEqual(expect.objectContaining({ status_code: 'PENDING' }));
		});

		// ---------------- statusCheck: refund table flow ----------------
		describe('statusCheck with existing refund records', () => {
			const payment = { id: 'PAY_10', status: 'PAID', order_id: 'TXN_001' };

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

				const res = await client.statusCheck('REQ11', { ...baseOrder, temp_order_id: 'PAY_10' }, credential);

				expect(res.success).toBe(true);
				// Refund status wins when available.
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
					const res = await client.statusCheck('REQ12', { ...baseOrder, temp_order_id: 'PAY_10' }, credential);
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

				const res = await client.statusCheck('REQ13', { ...baseOrder, temp_order_id: 'PAY_10' }, credential);
				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('PAID');
				expect(res.data.refund_status).toBeUndefined();
			});

			it('falls back to payment status when refund records exist but have no acq_refund_id', async () => {
				Refund.find.mockReturnValue({
					lean: jest.fn().mockResolvedValue([{ trans_id: 'TXN_001', acq_refund_id: '', amount: 50 }]),
				});
				axios.get.mockResolvedValueOnce({ data: payment });

				const res = await client.statusCheck('REQ14', { ...baseOrder, temp_order_id: 'PAY_10' }, credential);
				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('PAID');
				expect(res.data.refund_status).toBeUndefined();
			});
		});
	});

	describe('refund', () => {
		it('posts a signed refund with the converted (major-unit) amount', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_20' };
			convertRefundAmount.mockReturnValueOnce(55.55);
			axios.post.mockResolvedValueOnce({ data: { id: 'REF_1', status: 'SUCCESS' } });

			const res = await client.refund('REQ11', order, credential, 55.55);

			expect(convertRefundAmount).toHaveBeenCalledWith(55.55, 'DLOCAL', 'NSL');
			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.dlocal.com/refunds');
			expect(JSON.parse(body)).toEqual({ payment_id: 'PAY_20', amount: 55.55, currency: 'BRL' });
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));
			expect(res).toEqual({
				success: true,
				status_code: 'SUCCESS',
				refundid: 'REF_1',
				payment_id: 'PAY_20',
				raw_response: { id: 'REF_1', status: 'SUCCESS' },
			});
		});

		it('returns a normalized error on refund failure', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_21' };
			const err = new Error('Bad');
			err.response = { status: 400, data: { code: 4000, message: 'Refund not allowed' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund('REQ12', order, credential, 10);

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
			const payment = { id: 'PAY_30', status: 'PAID', order_id: 'TXN_001' };

			const res = await client.webhook('REQ13', signedWebhook(payment), credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PAID');
			expect(res.data.payment_id).toBe('PAY_30');
			expect(res.data.payment_ref).toBe('TXN_001');
		});

		it('adds ACQUIRER failure_* fields on a verified REJECTED notification', async () => {
			const payment = { id: 'PAY_31', status: 'REJECTED', status_code: 300, status_detail: 'Rejected by bank' };

			const res = await client.webhook('REQ14', signedWebhook(payment), credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '300',
					failure_message: 'Rejected by bank',
					failure_step: 'WEBHOOK',
				})
			);
		});

		it('rejects a notification with an invalid signature', async () => {
			const payment = { id: 'PAY_32', status: 'PAID' };
			const webhookData = signedWebhook(payment);
			webhookData.headers.authorization = 'V2-HMAC-SHA256, Signature: ' + 'ab'.repeat(32);

			const res = await client.webhook('REQ15', webhookData, credential);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
