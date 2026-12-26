const { CellpointNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://secure.vernostpay.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn(() => 100.0) }));

describe('CellpointNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-CPD-NSL';
	const credential = {
		BASE_URL: 'https://api.cellpointdigital.com',
		CLIENT_ID: 'cpd_client',
		CLIENT_SECRET: 'cpd_secret',
		MERCHANT_ID: 'MER-1',
		WEBHOOK_SECRET: 'whsec_cpd',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'usd',
		amount: 499.0,
		billing_details: { name: 'John D', email: 'jd@example.com', phone: '9999999999' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new CellpointNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('authenticates, initialises the payment, and redirects to the hosted page', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } }) // token
				.mockResolvedValueOnce({
					data: { redirect_url: 'https://pay.cellpointdigital.com/hosted/abc', transaction_id: 'cpd_txn_1' },
				}); // init

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://pay.cellpointdigital.com/hosted/abc');
			expect(res.acquirer_type).toBe('CELLPOINT_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'cpd_txn_1' });

			const initPayload = axios.post.mock.calls[1][1];
			expect(initPayload.order_id).toBe('TXN-1');
			expect(initPayload.amount).toBe(499.0);
			expect(initPayload.currency).toBe('USD');
			expect(initPayload.return_url).toBe('https://secure.vernostpay.com/core/payment/response/OID-1');
			expect(initPayload.callback_url).toBe('https://secure.vernostpay.com/core/acquirer_webhook/cellpoint');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { BASE_URL: 'https://api.cellpointdigital.com' });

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

		it('classifies an init rejection without a redirect URL as ACQUIRER', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } })
				.mockResolvedValueOnce({ data: { error_code: 'invalid_amount', error_message: 'Amount too small' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: 'invalid_amount', step: 'CREATE_ORDER' }),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a success status and records the transaction id', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({ data: { status: 'success', transaction_id: 'cpd_txn_1', order_id: 'TXN-1' } });
			const ord = { ...order, temp_order_id: 'cpd_txn_1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('success');
			expect(res.data.payment_id).toBe('cpd_txn_1');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.cellpointdigital.com/api/payment/status/cpd_txn_1',
				expect.any(Object)
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'cpd_txn_1' });
		});

		it('classifies a failed status as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({
				data: { status: 'failed', transaction_id: 'cpd_txn_2', error_code: '51', error_message: 'Insufficient funds' },
			});
			const ord = { ...order, temp_order_id: 'cpd_txn_2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a cancelled status as USER', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({ data: { status: 'cancelled', transaction_id: 'cpd_txn_3' } });
			const ord = { ...order, temp_order_id: 'cpd_txn_3' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
		});

		it('returns OUR_END failure when no transaction reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, temp_order_id: undefined, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('converts the amount and posts the refund', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } }) // token
				.mockResolvedValueOnce({ data: { status: 'success', refund_id: 'cpd_rfnd_1' } }); // refund
			const ord = { ...order, acquirer_transaction_id: 'cpd_txn_1' };

			const res = await client.refund(reqId, ord, credential, 10000);

			expect(convertRefundAmount).toHaveBeenCalledWith(10000, 'CELLPOINT', 'NSL');
			expect(res.success).toBe(true);
			expect(res.payment_ref).toBe('cpd_rfnd_1');
			const refundPayload = axios.post.mock.calls[1][1];
			expect(refundPayload.transaction_id).toBe('cpd_txn_1');
			expect(refundPayload.amount).toBe(100.0);
		});

		it('fails when no transaction reference exists', async () => {
			const res = await client.refund(reqId, { ...order }, credential, 10000);
			expect(res.success).toBe(false);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		const crypto = require('crypto');

		it('verifies a valid signature and classifies a failed payment', async () => {
			const rawBody = JSON.stringify({
				status: 'declined',
				transaction_id: 'cpd_txn_9',
				order_id: 'TXN-9',
				error_message: 'Card declined by issuer',
			});
			const signature = crypto.createHmac('sha256', credential.WEBHOOK_SECRET).update(rawBody).digest('hex');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-signature': signature }, rawBody, body: JSON.parse(rawBody) },
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects a tampered signature', async () => {
			const rawBody = JSON.stringify({ status: 'success', transaction_id: 'cpd_txn_9' });
			const res = await client.webhook(
				reqId,
				{ headers: { 'x-signature': 'deadbeef' }, rawBody, body: JSON.parse(rawBody) },
				credential
			);
			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
