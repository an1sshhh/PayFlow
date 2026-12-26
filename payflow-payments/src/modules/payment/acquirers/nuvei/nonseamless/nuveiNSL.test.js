const crypto = require('crypto');

const { NuveiNonSeamlessClient } = require('./index.js');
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

describe('NuveiNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-NUVEI-NSL';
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
		ord_title: 'Loyalty top-up',
		customer_email: 'buyer@example.com',
	};

	beforeEach(() => {
		client = new NuveiNonSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({});
		Refund.find.mockResolvedValue([]);
		Refund.updateOne.mockResolvedValue({ modifiedCount: 1 });
	});

	describe('createOrder', () => {
		it('redirects to the Cashier with a checksum over the values it sends', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.action_url.startsWith('https://ppp-test.nuvei.com/ppp/purchase.do?')).toBe(true);

			const params = new URL(res.action_url).searchParams;
			expect(params.get('merchant_id')).toBe('MID-1');
			expect(params.get('merchant_site_id')).toBe('SITE-1');
			expect(params.get('total_amount')).toBe('49.90');
			expect(params.get('currency')).toBe('USD');
			expect(params.get('merchant_unique_id')).toBe('TXN-1');
			expect(params.get('success_url')).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(params.get('notify_url')).toBe('https://merchant.example.com/core/acquirer_webhook/nuveinsl');

			// The checksum must be sha256(secret + every other value, in order).
			const sent = [...params.entries()].filter(([key]) => key !== 'checksum');
			expect(params.get('checksum')).toBe(sha256(`SECRET${sent.map(([, value]) => value).join('')}`));

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: 'OID-1' }, { temp_order_id: 'TXN-1' });
		});

		it('renders the error view and persists a failure when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { MERCHANT_ID: 'MID-1' });

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID-1' },
				expect.objectContaining({
					failure_reason: expect.objectContaining({ code: 'MISSING_CREDENTIALS', step: 'CREATE_ORDER' }),
				})
			);
		});
	});

	describe('statusCheck', () => {
		it('looks the transaction up and persists the resolved id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9', clientUniqueId: 'TXN-1' },
			});

			const res = await client.statusCheck(reqId, { ...order, callbackdata: { TransactionID: 'NUV-9' } }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('APPROVED');
			expect(res.data.payment_id).toBe('NUV-9');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: 'OID-1' }, { acquirer_transaction_id: 'NUV-9' });
		});

		it('falls back to the persisted DMN when the lookup is unavailable', async () => {
			axios.post.mockRejectedValueOnce(new Error('404 not found'));

			const res = await client.statusCheck(
				reqId,
				{ ...order, callbackdata: { TransactionID: 'NUV-9', Status: 'APPROVED' } },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('APPROVED');
			expect(res.data.raw_response).toEqual({ TransactionID: 'NUV-9', Status: 'APPROVED' });
		});

		it('classifies a declined transaction', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					transactionStatus: 'DECLINED',
					transactionId: 'NUV-9',
					gwErrorCode: -1,
					gwErrorReason: 'Do not honour',
				},
			});

			const res = await client.statusCheck(reqId, { ...order, acquirer_transaction_id: 'NUV-9' }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Do not honour');
		});

		it('reports a failure when no reference exists at all', async () => {
			const res = await client.statusCheck(reqId, { ...order }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.failure_code).toBe('NO_TRANSACTION_REFERENCE');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts refundTransaction in major units with the documented checksum order', async () => {
			convertRefundAmount.mockReturnValue(10);
			axios.post.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'REF-1' } });

			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: 'NUV-9' }, credential, 1000);

			expect(convertRefundAmount).toHaveBeenCalledWith(1000, 'NUVEI', 'NSL');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://ppp-test.nuvei.com/ppp/api/v1/refundTransaction.do');
			expect(payload.amount).toBe('10.00');
			expect(payload.relatedTransactionId).toBe('NUV-9');
			expect(payload.checksum).toBe(
				sha256(`MID-1SITE-1${payload.clientRequestId}TXN-110.00USDNUV-9${payload.timeStamp}SECRET`)
			);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.refundid).toBe('REF-1');
		});

		it('reports a declined refund as unsuccessful', async () => {
			convertRefundAmount.mockReturnValue(10);
			axios.post.mockResolvedValueOnce({
				data: { transactionStatus: 'DECLINED', gwErrorCode: -1, gwErrorReason: 'Refund window closed' },
			});

			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: 'NUV-9' }, credential, 1000);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_FAILED');
			expect(res.message).toBe('Refund window closed');
		});

		it('fails closed when there is no transaction to refund', async () => {
			const res = await client.refund(reqId, { ...order }, credential, 1000);

			expect(res.success).toBe(false);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund status check', () => {
		const refundOrder = { ...order, acquirer_transaction_id: 'NUV-9', amount: 1000, refundCheck: true };

		it('settles a pending refund and increments the order exactly once', async () => {
			Refund.find.mockResolvedValue([
				{ acq_refund_id: 'REF-1', status: 'REFUND_PENDING', amount: 1000, remaining_amnt: 1000 },
			]);
			// 1st post = payment lookup, 2nd = refund transaction lookup.
			axios.post
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9' } })
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'REF-1' } });

			const res = await client.statusCheck(reqId, refundOrder, credential);

			expect(res.data.status_code).toBe('REFUNDED');
			expect(Refund.updateOne).toHaveBeenCalledWith(
				{ acq_refund_id: 'REF-1', status: { $in: ['REFUND_PENDING', 'REFUND_FAILED'] } },
				{ status: 'REFUNDED', remaining_amnt: 0 }
			);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID-1' },
				{ status: 'REFUNDED', $inc: { refunded_amount: 1000 } }
			);
		});

		it('does not increment refunded_amount when another poll already flipped the record', async () => {
			Refund.find.mockResolvedValue([
				{ acq_refund_id: 'REF-1', status: 'REFUND_PENDING', amount: 1000, remaining_amnt: 1000 },
			]);
			Refund.updateOne.mockResolvedValue({ modifiedCount: 0 });
			axios.post
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9' } })
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'REF-1' } });

			await client.statusCheck(reqId, refundOrder, credential);

			expect(Order.updateOne).not.toHaveBeenCalledWith(
				{ _id: 'OID-1' },
				expect.objectContaining({ $inc: expect.anything() })
			);
		});

		it('reports a partial refund when only part of the order was returned', async () => {
			Refund.find.mockResolvedValue([
				{ acq_refund_id: 'REF-1', status: 'REFUND_PENDING', amount: 400, remaining_amnt: 1000 },
			]);
			axios.post
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9' } })
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'REF-1' } });

			const res = await client.statusCheck(reqId, refundOrder, credential);

			expect(res.data.status_code).toBe('PARTIAL_REFUNDED');
		});

		it('leaves a refund pending when Nuvei cannot be asked about it', async () => {
			Refund.find.mockResolvedValue([
				{ acq_refund_id: 'REF-1', status: 'REFUND_PENDING', amount: 1000, remaining_amnt: 1000 },
			]);
			axios.post
				.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9' } })
				.mockRejectedValueOnce(new Error('lookup unavailable'));

			const res = await client.statusCheck(reqId, refundOrder, credential);

			expect(res.data.status_code).toBe('REFUND_PENDING');
		});

		it('does not reconcile when the caller is not polling a refund', async () => {
			axios.post.mockResolvedValueOnce({ data: { transactionStatus: 'APPROVED', transactionId: 'NUV-9' } });

			const res = await client.statusCheck(reqId, { ...order, acquirer_transaction_id: 'NUV-9' }, credential);

			expect(res.data.status_code).toBe('APPROVED');
			expect(Refund.find).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		const dmn = {
			totalAmount: '49.90',
			currency: 'USD',
			responseTimeStamp: '2026-08-20.05:04:03',
			PPP_TransactionID: 'PPP-1',
			Status: 'APPROVED',
			productId: 'PROD-1',
			TransactionID: 'NUV-9',
			merchant_unique_id: 'TXN-1',
			transactionType: 'Sale',
		};
		const signed = {
			...dmn,
			advanceResponseChecksum: sha256('SECRET49.90USD2026-08-20.05:04:03PPP-1APPROVEDPROD-1'),
		};

		it('accepts a signed approval', async () => {
			const res = await client.webhook(reqId, { body: signed }, credential);

			expect(res.success).toBe(true);
			expect(res.verified).toBe(true);
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('NUV-9');
			expect(res.data.status_code).toBe('APPROVED');
		});

		it('refuses to mark an unsigned notification successful', async () => {
			const res = await client.webhook(reqId, { body: dmn }, credential);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('APPROVED');
		});

		it('classifies a declined notification', async () => {
			const declined = { ...dmn, Status: 'DECLINED', Reason: 'Insufficient funds' };
			const res = await client.webhook(
				reqId,
				{
					body: {
						...declined,
						advanceResponseChecksum: sha256('SECRET49.90USD2026-08-20.05:04:03PPP-1DECLINEDPROD-1'),
					},
				},
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
