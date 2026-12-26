const { ZipSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('ZipSeamlessClient', () => {
	let client;
	const reqId = 'REQ-ZIP-SL';
	const credential = {
		API_KEY: 'zip_test_key',
		API_VERSION: '2020-03-01',
		BASE_URL: 'https://api.sandbox.us.zip.co',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'USD',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John Doe', email: 'jd@example.com', country: 'US' },
		callbackdata: {},
	};
	const expectedAuth = 'Bearer zip_test_key';

	beforeEach(() => {
		client = new ZipSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a Zip checkout and returns the checkout uri via the seamless envelope', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'co-1', uri: 'https://checkout.sandbox.us.zip.co/co-1', state: 'created' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toBe('');
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://checkout.sandbox.us.zip.co/co-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'co-1' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.sandbox.us.zip.co/checkouts');
			expect(payload.type).toBe('standard');
			// Amount modelled as a DECIMAL string (see amount-unit TODO(go-live)).
			expect(payload.order.amount).toBe('499.00');
			expect(payload.order.currency).toBe('USD');
			expect(payload.order.items).toHaveLength(1);
			expect(payload.order.items[0].amount).toBe('499.00');
			expect(payload.order.items[0].quantity).toBe(1);
			expect(payload.shopper).toEqual({ first_name: 'John', last_name: 'Doe', email: 'jd@example.com' });
			expect(payload.config.redirect_uri).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(payload.metadata.order_id).toBe('TXN-1');
			expect(config.headers.Authorization).toBe(expectedAuth);
			expect(config.headers['Zip-Version']).toBe('2020-03-01');
			expect(config.metadata.type).toBe('SL');
		});

		it('fails with OUR_END failure_reason and an error render when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { API_KEY: '' });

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

		it('classifies a Zip error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 403');
			err.response = { status: 403, data: { code: 'not_allowed', message: 'Not allowed' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'not_allowed',
						message: 'Not allowed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('captures the checkout by checkoutId, persists the charge id and returns success', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'ch-1', state: 'captured' } });
			const ord = { ...order, callbackdata: { checkoutId: 'co-1', result: 'approved' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('captured');
			expect(res.data.payment_id).toBe('ch-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'ch-1' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.sandbox.us.zip.co/charges');
			expect(payload.authority).toEqual({ type: 'checkout_id', value: 'co-1' });
			expect(payload.capture).toBe(true);
			expect(payload.amount).toBe('499.00');
			expect(payload.reference).toBe('TXN-1');
			expect(config.headers.Authorization).toBe(expectedAuth);
			expect(config.metadata.type).toBe('SL');
		});

		it('reads an existing charge by acquirer_transaction_id', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'ch-1', state: 'authorised' } });
			const ord = { ...order, acquirer_transaction_id: 'ch-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('authorised');
			expect(res.data.payment_id).toBe('ch-1');
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.sandbox.us.zip.co/charges/ch-1',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: expectedAuth }) })
			);
		});

		it('classifies a declined charge as ACQUIRER with failure fields', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'ch-2', state: 'declined' } });
			const ord = { ...order, callbackdata: { checkoutId: 'co-2' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('declined');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('declined');
			expect(res.data.failure_message).toBe('Zip payment failed (declined)');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return marker to USER without calling Zip', async () => {
			const ord = { ...order, callbackdata: { result: 'cancelled' } };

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
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds via /refunds with the converted amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'rf-1', state: 'refunded' } });
			const ord = { ...order, acquirer_transaction_id: 'ch-1' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('refunded');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('ch-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'ZIP', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.sandbox.us.zip.co/refunds',
				expect.objectContaining({ charge_id: 'ch-1', reason: 'requested_by_customer', amount: 5000 }),
				expect.any(Object)
			);
		});

		it('fails when no Zip charge id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Zip charge id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts a captured charge push', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { charge: { id: 'ch-1', state: 'captured', reference: 'TXN-1' } }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('ch-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a declined charge push as ACQUIRER with step WEBHOOK', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { charge: { id: 'ch-2', state: 'declined' } }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
