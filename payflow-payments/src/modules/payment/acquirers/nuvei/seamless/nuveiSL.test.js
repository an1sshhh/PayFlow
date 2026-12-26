const crypto = require('crypto');

const { NuveiSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../database/models/refundModel.js', () => ({
	find: jest.fn(),
	updateOne: jest.fn(() => Promise.resolve({ modifiedCount: 1 })),
}));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn() }));
jest.mock('../../../../../shared/loggers/AppLogger.js', () => {
	return function AppLogger() {
		return {
			info: jest.fn(),
			error: jest.fn(),
			warn: jest.fn(),
			debug: jest.fn(),
			child: jest.fn(function () {
				return this;
			}),
		};
	};
});
jest.mock('../../../../../shared/utils/logger.js', () => ({
	logWithEnrichment: jest.fn(),
	enrichLogWithOrder: jest.fn(),
	enrichLogWithOrderAxios: jest.fn(),
	getStep: jest.fn(),
	extraLogger: jest.fn(),
}));

const sha256 = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

describe('NuveiSeamlessClient', () => {
	let client;
	const reqId = 'REQ-NUVEI-SL';
	const credential = {
		MERCHANT_ID: 'MID-1',
		MERCHANT_SITE_ID: 'SITE-1',
		SECRET_KEY: 'SECRET',
		BASE_URL: 'https://ppp-test.nuvei.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		amount: 49.9,
		curr_code: 'usd',
		customer_first_name: 'Jane',
		customer_last_name: 'Doe',
		customer_email: 'jane@example.com',
		customer_mobile: '971500000000',
		payment_method_details: {
			type: 'CARD',
			card_details: { card_number: '4111 1111 1111 1111', exp_date: '03/29', card_cvv: '123' },
		},
	};

	/** Queues the two calls every successful createOrder makes before payment.do. */
	const mockSessionAndInit = () =>
		axios.post.mockResolvedValueOnce({ data: { sessionToken: 'SESS-1' } }).mockResolvedValueOnce({
			data: { transactionId: 'INIT-1', paymentOption: { card: { threeD: { version: '2.2.0' } } } },
		});

	beforeEach(() => {
		client = new NuveiSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({});
		Refund.find.mockResolvedValue([]);
		Refund.updateOne.mockResolvedValue({ modifiedCount: 1 });
	});

	describe('createOrder', () => {
		it('rejects a non-card payment method without calling Nuvei', async () => {
			const res = await client.createOrder(
				reqId,
				{ ...order, payment_method_details: { type: 'UPI' } },
				null,
				credential
			);

			expect(res.success).toBe(false);
			expect(res.message).toContain('CARD only');
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('opens a session, runs initPayment, and approves frictionlessly', async () => {
			mockSessionAndInit().mockResolvedValueOnce({
				data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			const [sessionUrl, sessionPayload] = axios.post.mock.calls[0];
			expect(sessionUrl).toBe('https://ppp-test.nuvei.com/ppp/api/v1/getSessionToken.do');
			expect(sessionPayload.checksum).toBe(
				sha256(`MID-1SITE-1${sessionPayload.clientRequestId}${sessionPayload.timeStamp}SECRET`)
			);

			const [initUrl] = axios.post.mock.calls[1];
			expect(initUrl).toBe('https://ppp-test.nuvei.com/ppp/api/v1/initPayment.do');

			const [paymentUrl, paymentPayload] = axios.post.mock.calls[2];
			expect(paymentUrl).toBe('https://ppp-test.nuvei.com/ppp/api/v1/payment.do');
			expect(paymentPayload.sessionToken).toBe('SESS-1');
			expect(paymentPayload.relatedTransactionId).toBe('INIT-1');
			expect(paymentPayload.amount).toBe('49.90');
			expect(paymentPayload.currency).toBe('USD');
			expect(paymentPayload.paymentOption.card).toMatchObject({
				cardNumber: '4111111111111111',
				expirationMonth: '03',
				expirationYear: '2029',
				CVV: '123',
				cardHolderName: 'Jane Doe',
			});
			expect(paymentPayload.paymentOption.card.threeD.version).toBe('2.2.0');
			expect(paymentPayload.checksum).toBe(
				sha256(`MID-1SITE-1${paymentPayload.clientRequestId}49.90USD${paymentPayload.timeStamp}SECRET`)
			);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			// The session token drives getPaymentStatus; the transaction id drives refunds.
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID-1' },
				{ temp_order_id: 'SESS-1', acquirer_transaction_id: 'NUV-9' }
			);
		});

		it('renders a post form for a 3DS challenge because the ACS takes a POST', async () => {
			mockSessionAndInit().mockResolvedValueOnce({
				data: {
					transactionStatus: 'REDIRECT',
					transactionId: 'NUV-9',
					paymentOption: { card: { threeD: { acsUrl: 'https://acs.bank/challenge', cReq: 'CREQ-BLOB' } } },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.type).toBe('post_form');
			expect(res.action_url).toBe('https://acs.bank/challenge');
			expect(res.form).toEqual({ creq: 'CREQ-BLOB' });
			expect(res.method).toBe('post');
			expect(res.is3DS).toBe(true);
		});

		it('redirects when Nuvei returns a redirect url instead of a challenge', async () => {
			mockSessionAndInit().mockResolvedValueOnce({
				data: { transactionStatus: 'REDIRECT', transactionId: 'NUV-9', redirectUrl: 'https://nuvei/3ds' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.action_url).toBe('https://nuvei/3ds');
			expect(res.is3DS).toBe(true);
		});

		it('renders the error view and persists a failure_reason on a decline', async () => {
			mockSessionAndInit().mockResolvedValueOnce({
				data: {
					transactionStatus: 'DECLINED',
					transactionId: 'NUV-9',
					gwErrorCode: -1,
					gwErrorReason: 'Insufficient funds',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID-1' },
				expect.objectContaining({
					failure_reason: expect.objectContaining({ source: 'ACQUIRER', message: 'Insufficient funds' }),
				})
			);
		});

		it('still authorizes when initPayment fails', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { sessionToken: 'SESS-1' } })
				.mockRejectedValueOnce(new Error('init unavailable'))
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(axios.post.mock.calls[2][1].relatedTransactionId).toBeUndefined();
		});

		it('skips initPayment when the merchant disables it', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { sessionToken: 'SESS-1' } })
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9' } });

			await client.createOrder(reqId, order, null, { ...credential, ENABLE_3DS_INIT: false });

			expect(axios.post).toHaveBeenCalledTimes(2);
			expect(axios.post.mock.calls[1][0]).toBe('https://ppp-test.nuvei.com/ppp/api/v1/payment.do');
		});
	});

	describe('statusCheck', () => {
		it('reads the status from the stored session token', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9', clientUniqueId: 'TXN-1' },
			});

			const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'SESS-1' }, credential);

			expect(axios.post.mock.calls[0][0]).toBe('https://ppp-test.nuvei.com/ppp/api/v1/getPaymentStatus.do');
			expect(axios.post.mock.calls[0][1]).toEqual({ sessionToken: 'SESS-1' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('APPROVED');
		});

		it('falls back to a transaction lookup once the session has expired', async () => {
			axios.post
				.mockRejectedValueOnce(new Error('session expired'))
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9' } });

			const res = await client.statusCheck(
				reqId,
				{ ...order, temp_order_id: 'SESS-1', acquirer_transaction_id: 'NUV-9' },
				credential
			);

			expect(axios.post.mock.calls[1][0]).toBe('https://ppp-test.nuvei.com/ppp/api/v1/getTransactionDetails.do');
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('APPROVED');
		});

		it('reports a failure when nothing can be resolved', async () => {
			const res = await client.statusCheck(reqId, { ...order }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_code).toBe('NO_TRANSACTION_REFERENCE');
		});
	});

	describe('refund', () => {
		it('posts refundTransaction in major units against the payment transaction', async () => {
			convertRefundAmount.mockReturnValue(10);
			axios.post.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'REF-1' } });

			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: 'NUV-9' }, credential, 1000);

			expect(convertRefundAmount).toHaveBeenCalledWith(1000, 'NUVEI', 'SL');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://ppp-test.nuvei.com/ppp/api/v1/refundTransaction.do');
			expect(payload.amount).toBe('10.00');
			expect(payload.relatedTransactionId).toBe('NUV-9');
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.refundid).toBe('REF-1');
		});

		it('fails closed when there is no transaction to refund', async () => {
			const res = await client.refund(reqId, { ...order }, credential, 1000);

			expect(res.success).toBe(false);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund status check', () => {
		it('settles a pending refund found by its acquirer refund id', async () => {
			Refund.find.mockResolvedValue([
				{ acq_refund_id: 'REF-1', status: 'REFUND_PENDING', amount: 1000, remaining_amnt: 1000 },
			]);
			axios.post
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9' } })
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'REF-1' } });

			const res = await client.statusCheck(
				reqId,
				{ ...order, temp_order_id: 'SESS-1', amount: 1000, refundCheck: true },
				credential
			);

			expect(res.data.status_code).toBe('REFUNDED');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID-1' },
				{ status: 'REFUNDED', $inc: { refunded_amount: 1000 } }
			);
		});

		it('marks a declined refund as failed', async () => {
			Refund.find.mockResolvedValue([
				{ acq_refund_id: 'REF-1', status: 'REFUND_PENDING', amount: 1000, remaining_amnt: 1000 },
			]);
			axios.post
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9' } })
				.mockResolvedValueOnce({ data: { transactionStatus: 'DECLINED', transactionId: 'REF-1' } });

			const res = await client.statusCheck(
				reqId,
				{ ...order, temp_order_id: 'SESS-1', amount: 1000, refundCheck: true },
				credential
			);

			expect(res.data.status_code).toBe('REFUND_FAILED');
			expect(Refund.updateOne).toHaveBeenCalledWith({ acq_refund_id: 'REF-1' }, { status: 'REFUND_FAILED' });
		});
	});

	describe('webhook', () => {
		it('accepts a signed approval and rejects an unsigned one', async () => {
			const dmn = {
				totalAmount: '49.90',
				currency: 'USD',
				responseTimeStamp: '2026-08-20.05:04:03',
				PPP_TransactionID: 'PPP-1',
				Status: 'APPROVED',
				productId: 'PROD-1',
				TransactionID: 'NUV-9',
				clientUniqueId: 'TXN-1',
			};

			const signed = await client.webhook(
				reqId,
				{ body: { ...dmn, advanceResponseChecksum: sha256('SECRET49.90USD2026-08-20.05:04:03PPP-1APPROVEDPROD-1') } },
				credential
			);
			expect(signed.success).toBe(true);
			expect(signed.verified).toBe(true);
			expect(signed.data.payment_ref).toBe('TXN-1');

			const unsigned = await client.webhook(reqId, { body: dmn }, credential);
			expect(unsigned.verified).toBe(false);
			expect(unsigned.success).toBe(false);
		});
	});
});
