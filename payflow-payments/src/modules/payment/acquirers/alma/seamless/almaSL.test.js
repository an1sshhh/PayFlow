const { AlmaSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('AlmaSeamlessClient', () => {
	let client;
	const reqId = 'REQ-ALMA-SL';
	const credential = {
		API_KEY: 'sk_test_abcdef123456',
		BASE_URL: 'https://api.sandbox.getalma.eu',
		INSTALLMENTS: 3,
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'EUR',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John Doe', email: 'jd@example.com', country: 'FR' },
		callbackdata: {},
	};
	const expectedAuth = 'Alma-Auth sk_test_abcdef123456';

	beforeEach(() => {
		client = new AlmaSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the payment with minor-unit purchase_amount and returns the Alma url via the seamless envelope', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'payment_xyz', url: 'https://pay.sandbox.getalma.eu/p/payment_xyz' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toBe('');
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://pay.sandbox.getalma.eu/p/payment_xyz');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'payment_xyz' });

			const [url, payload, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://api.sandbox.getalma.eu/v1/payments');
			expect(payload.payment.purchase_amount).toBe(49900);
			expect(payload.payment.installments_count).toBe(3);
			expect(payload.payment.custom_data.order_id).toBe('TXN-1');
			expect(payload.payment.return_url).toContain('https://merchant.example.com/core/payment/response/OID-1');
			expect(payload.customer.first_name).toBe('John');
			expect(payload.customer.last_name).toBe('Doe');
			expect(config.headers.Authorization).toBe(expectedAuth);
			expect(config.metadata.type).toBe('SL');
		});

		it('fails with OUR_END failure_reason and a render envelope when credentials are missing', async () => {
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

		it('classifies an Alma error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 403');
			err.response = { status: 403, data: { error_code: 'forbidden', message: 'Not allowed' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'forbidden',
						message: 'Not allowed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a paid payment and persists the payment id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'payment_xyz', state: 'paid', custom_data: { order_id: 'TXN-1' } },
			});
			const ord = { ...order, callbackdata: { alma_status: 'return', pid: 'payment_xyz' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('paid');
			expect(res.data.payment_id).toBe('payment_xyz');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'payment_xyz' });
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.sandbox.getalma.eu/v1/payments/payment_xyz',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: expectedAuth }) })
			);
		});

		it('classifies a declined payment state as ACQUIRER with failure fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'payment_xyz', state: 'scored_no' } });
			const ord = { ...order, acquirer_transaction_id: 'payment_xyz', callbackdata: { alma_status: 'return' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('scored_no');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('scored_no');
			expect(res.data.failure_message).toBe('Alma payment failed (scored_no)');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling Alma', async () => {
			const ord = { ...order, callbackdata: { alma_status: 'cancel' } };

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
		it('refunds via the Alma refund endpoint with the converted minor-unit amount', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'refund_1' } });
			const ord = { ...order, acquirer_transaction_id: 'payment_xyz' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('refund_1');
			expect(res.payment_id).toBe('payment_xyz');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'ALMA', 'SL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.sandbox.getalma.eu/v1/payments/payment_xyz/refund',
				expect.objectContaining({ amount: 5000 }),
				expect.any(Object)
			);
		});

		it('fails when no Alma payment id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Alma payment id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts a paid IPN push', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { payment: { id: 'payment_xyz', state: 'paid', custom_data: { order_id: 'TXN-1' } } }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('payment_xyz');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a cancelled IPN push as USER with WEBHOOK step', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { payment: { id: 'payment_xyz', state: 'cancelled' } }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
