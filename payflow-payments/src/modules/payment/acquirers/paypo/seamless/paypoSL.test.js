const { PaypoSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('PaypoSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PAYPO-SL';
	const credential = {
		CLIENT_ID: 'paypo_client_id',
		CLIENT_SECRET: 'paypo_client_secret',
		BASE_URL: 'https://sandbox.paypo.pl',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'PLN',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John Doe', email: 'jd@example.com', country: 'PL' },
		callbackdata: {},
	};
	const expectedAuth = 'Basic ' + Buffer.from('paypo_client_id:paypo_client_secret').toString('base64');

	beforeEach(() => {
		client = new PaypoSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('authenticates then creates a transaction and returns the redirectUrl seamless envelope', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'tok-1' } }).mockResolvedValueOnce({
				data: { id: 'tx-1', redirectUrl: 'https://sandbox.paypo.pl/checkout/tx-1', status: 'NEW' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toBe('');
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://sandbox.paypo.pl/checkout/tx-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'tx-1' });

			// 1st call: OAuth token exchange (Basic auth, secret never in body).
			const [tokenUrl, tokenBody, tokenConfig] = axios.post.mock.calls[0];
			expect(tokenUrl).toBe('https://sandbox.paypo.pl/api/v1/oauth/token');
			expect(tokenBody).toBe('grant_type=client_credentials');
			expect(tokenConfig.headers.Authorization).toBe(expectedAuth);

			// 2nd call: transaction create with minor-unit amount + PLN currency.
			const [txUrl, txPayload, txConfig] = axios.post.mock.calls[1];
			expect(txUrl).toBe('https://sandbox.paypo.pl/api/v1/transactions');
			expect(txPayload.amount).toBe(49900);
			expect(txPayload.currency).toBe('PLN');
			expect(txPayload.externalId).toBe('TXN-1');
			expect(txPayload.order.items).toHaveLength(1);
			expect(txPayload.order.items[0].totalAmount).toBe(49900);
			expect(txPayload.customer.email).toBe('jd@example.com');
			expect(txPayload.returnUrl).toContain('https://merchant.example.com/core/payment/response/OID-1');
			expect(txPayload.notifyUrl).toContain('https://merchant.example.com/core/payment/response/OID-1');
			expect(txConfig.headers.Authorization).toBe('Bearer tok-1');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { CLIENT_ID: '', CLIENT_SECRET: '' });

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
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

		it('classifies a PayPo server error on transaction create as ACQUIRER', async () => {
			const err = new Error('Request failed with status code 502');
			err.response = { status: 502, data: { message: 'Gateway error' } };
			axios.post.mockResolvedValueOnce({ data: { access_token: 'tok-1' } }).mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: 'Gateway error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for an ACCEPTED transaction and persists the id', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'tok-1' } });
			axios.get.mockResolvedValueOnce({ data: { id: 'tx-1', status: 'ACCEPTED', externalId: 'TXN-1' } });
			const ord = { ...order, callbackdata: { transactionId: 'tx-1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('ACCEPTED');
			expect(res.data.payment_id).toBe('tx-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'tx-1' });
			expect(axios.get).toHaveBeenCalledWith(
				'https://sandbox.paypo.pl/api/v1/transactions/tx-1',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer tok-1' }) })
			);
		});

		it('classifies a REJECTED transaction as ACQUIRER with failure fields', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'tok-1' } });
			axios.get.mockResolvedValueOnce({ data: { id: 'tx-2', status: 'REJECTED' } });
			const ord = { ...order, acquirer_transaction_id: 'tx-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('REJECTED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('REJECTED');
			expect(res.data.failure_message).toBe('PayPo payment failed (REJECTED)');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling PayPo', async () => {
			const ord = { ...order, callbackdata: { paypo_status: 'cancel' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns OUR_END failure when no transaction reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds via the transaction refund endpoint with the converted amount', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'tok-1' } })
				.mockResolvedValueOnce({ data: { id: 'rf-1', status: 'REFUNDED' } });
			const ord = { ...order, acquirer_transaction_id: 'tx-1' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('tx-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'PAYPO', 'SL');
			expect(axios.post).toHaveBeenLastCalledWith(
				'https://sandbox.paypo.pl/api/v1/transactions/tx-1/refund',
				expect.objectContaining({ amount: 5000 }),
				expect.any(Object)
			);
		});

		it('fails when no PayPo transaction id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve PayPo transaction id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts an ACCEPTED transaction notification', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { transaction: { id: 'tx-1', status: 'ACCEPTED', externalId: 'TXN-1' } }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('tx-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a REJECTED notification as ACQUIRER with WEBHOOK step', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { transaction: { id: 'tx-2', status: 'REJECTED' } }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
