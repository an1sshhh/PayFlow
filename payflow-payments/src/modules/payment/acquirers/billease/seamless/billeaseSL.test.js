const { BilleaseSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount / 100) }));

describe('BilleaseSeamlessClient', () => {
	let client;
	const reqId = 'REQ-BE-SL';
	const credential = {
		API_TOKEN: 'be_test_token',
		MERCHANT_ID: 'MID-123',
		BASE_URL: 'https://api.sandbox.billease.ph',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'PHP',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { email: 'jd@example.com', mobile: '09171234567', first_name: 'John', last_name: 'D' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new BilleaseSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the checkout and returns the checkout_url via the seamless envelope with a decimal PHP amount', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'chk-1', checkout_url: 'https://checkout.sandbox.billease.ph/c/chk-1', status: 'PENDING' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toBe('');
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://checkout.sandbox.billease.ph/c/chk-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'chk-1' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.sandbox.billease.ph/v1/checkout');
			expect(payload.reference_id).toBe('TXN-1');
			expect(payload.amount).toBe('499.00'); // DECIMAL PHP — NOT minor units
			expect(payload.currency).toBe('PHP');
			expect(payload.items[0].amount).toBe('499.00');
			expect(payload.customer.email).toBe('jd@example.com');
			expect(payload.redirect_url).toContain('https://merchant.example.com/core/payment/response/OID-1');
			expect(config.headers.Authorization).toBe('Bearer be_test_token');
			expect(config.headers['X-Merchant-Id']).toBe('MID-123');
			expect(config.metadata.type).toBe('SL');
		});

		it('fails with OUR_END failure_reason and a render envelope when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { API_TOKEN: '', MERCHANT_ID: '' });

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

		it('classifies a BillEase error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 403');
			err.response = { status: 403, data: { error_code: 'NOT_ALLOWED', message: 'Not allowed' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'NOT_ALLOWED',
						message: 'Not allowed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a PAID checkout and persists the checkout id', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'chk-1', status: 'PAID', reference_id: 'TXN-1' } });
			const ord = { ...order, acquirer_transaction_id: 'chk-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PAID');
			expect(res.data.payment_id).toBe('chk-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'chk-1' });
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.sandbox.billease.ph/v1/checkout/chk-1',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer be_test_token' }) })
			);
		});

		it('classifies a DECLINED checkout as ACQUIRER with failure fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'chk-2', status: 'DECLINED' } });
			const ord = { ...order, acquirer_transaction_id: 'chk-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('DECLINED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('DECLINED');
			expect(res.data.failure_message).toBe('BillEase payment failed (DECLINED)');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling BillEase', async () => {
			const ord = { ...order, callbackdata: { billease_status: 'cancel' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.get).not.toHaveBeenCalled();
		});

		it('returns OUR_END failure when no checkout reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds via the checkout refund endpoint with the converted decimal amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'rf-1', status: 'REFUNDED' } });
			const ord = { ...order, acquirer_transaction_id: 'chk-1' };

			const res = await client.refund(reqId, ord, credential, 49900);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('chk-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(49900, 'BILLEASE', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.sandbox.billease.ph/v1/checkout/chk-1/refund',
				expect.objectContaining({ amount: '499', currency: 'PHP' }),
				expect.any(Object)
			);
		});

		it('fails when no BillEase checkout id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 49900);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve BillEase checkout id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts a PAID notification', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { id: 'chk-1', status: 'PAID', reference_id: 'TXN-1' }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('chk-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a DECLINED notification as ACQUIRER with step WEBHOOK', async () => {
			const res = await client.webhook(reqId, { body: { id: 'chk-2', status: 'DECLINED' }, query: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
