const { AffirmSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('AffirmSeamlessClient', () => {
	let client;
	const reqId = 'REQ-AF-SL';
	const credential = {
		PUBLIC_API_KEY: 'pub_key_123',
		PRIVATE_API_KEY: 'priv_key_456',
		BASE_URL: 'https://sandbox.affirm.com',
		MERCHANT_NAME: 'PayFlow Store',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'USD',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com', country: 'US', city: 'NYC', zip: '10001' },
		callbackdata: {},
	};
	const expectedAuth = 'Basic ' + Buffer.from('pub_key_123:priv_key_456').toString('base64');

	beforeEach(() => {
		client = new AffirmSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the checkout S2S and returns the Affirm redirect_url in the seamless envelope', async () => {
			axios.post.mockResolvedValueOnce({
				data: { redirect_url: 'https://sandbox.affirm.com/checkout/abc', checkout_token: 'chk-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.method).toBe('get');
			expect(res.form).toBe('');
			expect(res.action_url).toBe('https://sandbox.affirm.com/checkout/abc');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'chk-1' });

			const [checkoutUrl, payload, config] = axios.post.mock.calls[0];
			expect(checkoutUrl).toBe('https://sandbox.affirm.com/api/v2/checkout/store');
			expect(payload.total).toBe(49900);
			expect(payload.currency).toBe('USD');
			expect(payload.items).toHaveLength(1);
			expect(payload.items[0].unit_price).toBe(49900);
			expect(payload.merchant.user_confirmation_url).toContain(
				'https://merchant.example.com/core/payment/response/OID-1'
			);
			expect(payload.merchant.user_confirmation_url).toContain('checkout_token={CHECKOUT_TOKEN}');
			expect(config.headers.Authorization).toBe(expectedAuth);
			// Seamless (SL) metadata is carried on the acquirer call.
			expect(config.metadata.type).toBe('SL');
			expect(`${config.metadata.name}_${config.metadata.type}`).toBe('AFFIRM_SL');
		});

		it('fails with OUR_END failure_reason and a seamless error render when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { PUBLIC_API_KEY: '', PRIVATE_API_KEY: '' });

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

		it('classifies an Affirm error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 402');
			err.response = { status: 402, data: { type: 'checkout_declined', message: 'Checkout declined' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'checkout_declined',
						message: 'Checkout declined',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for an authorized transaction via transaction GET', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'txn-1', status: 'authorized', order_id: 'TXN-1' },
			});
			const ord = { ...order, acquirer_transaction_id: 'txn-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('authorized');
			expect(res.data.payment_id).toBe('txn-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://sandbox.affirm.com/api/v1/transactions/txn-1',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: expectedAuth }) })
			);
		});

		it('exchanges the checkout_token for a transaction and persists the transaction id', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'txn-2', status: 'authorized' } });
			const ord = { ...order, callbackdata: { checkout_token: 'chk-1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('txn-2');
			expect(axios.post).toHaveBeenCalledWith(
				'https://sandbox.affirm.com/api/v1/transactions',
				{ transaction_id: 'chk-1', order_id: 'TXN-1' },
				expect.any(Object)
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'txn-2' });
		});

		it('classifies a declined transaction as ACQUIRER with failure fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'txn-3', status: 'declined' } });
			const ord = { ...order, acquirer_transaction_id: 'txn-3' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('declined');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('declined');
			expect(res.data.failure_message).toBe('Affirm payment failed (declined)');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling Affirm', async () => {
			const ord = { ...order, callbackdata: { affirm_status: 'cancel' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns OUR_END failure when no payment reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds with the converted minor-unit amount using the SL type key', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'rf-1', amount: 5000 } });
			const ord = { ...order, acquirer_transaction_id: 'txn-1' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('txn-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'AFFIRM', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://sandbox.affirm.com/api/v1/transactions/txn-1/refund',
				expect.objectContaining({ amount: 5000 }),
				expect.any(Object)
			);
		});

		it('fails when no Affirm transaction id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Affirm transaction id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts an authorized transaction push', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { type: 'authorized', transaction: { id: 'txn-1', order_id: 'TXN-1' } }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('txn-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a declined transaction push as ACQUIRER with WEBHOOK step', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { type: 'declined', transaction: { id: 'txn-2' } }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
