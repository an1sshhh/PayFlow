const { KlarnaNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('KlarnaNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-KL-NSL';
	const credential = {
		USERNAME: 'PK12345_abcdef',
		PASSWORD: 'shared_secret',
		BASE_URL: 'https://api.playground.klarna.com',
		PURCHASE_COUNTRY: 'DE',
		LOCALE: 'en-DE',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'EUR',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com', country: 'DE' },
		callbackdata: {},
	};
	const expectedAuth = 'Basic ' + Buffer.from('PK12345_abcdef:shared_secret').toString('base64');

	beforeEach(() => {
		client = new KlarnaNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates the payment session then the HPP session and redirects to redirect_url', async () => {
			axios.post.mockResolvedValueOnce({ data: { session_id: 'ps-1', client_token: 'ct-1' } }).mockResolvedValueOnce({
				data: { session_id: 'hpp-1', redirect_url: 'https://pay.playground.klarna.com/eu/hpp/payments/abc' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://pay.playground.klarna.com/eu/hpp/payments/abc');
			expect(res.acquirer_type).toBe('KLARNA_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'ps-1', temp_hpp_id: 'hpp-1' });

			// 1st call: payment session with minor-unit amount + order_lines.
			const [sessionUrl, sessionPayload, sessionConfig] = axios.post.mock.calls[0];
			expect(sessionUrl).toBe('https://api.playground.klarna.com/payments/v1/sessions');
			expect(sessionPayload.order_amount).toBe(49900);
			expect(sessionPayload.purchase_currency).toBe('EUR');
			expect(sessionPayload.order_lines).toHaveLength(1);
			expect(sessionPayload.order_lines[0].total_amount).toBe(49900);
			expect(sessionConfig.headers.Authorization).toBe(expectedAuth);

			// 2nd call: HPP session pointing at the payment session.
			const [hppUrl, hppPayload] = axios.post.mock.calls[1];
			expect(hppUrl).toBe('https://api.playground.klarna.com/hpp/v1/sessions');
			expect(hppPayload.payment_session_url).toBe('https://api.playground.klarna.com/payments/v1/sessions/ps-1');
			expect(hppPayload.merchant_urls.success).toContain('https://merchant.example.com/core/payment/response/OID-1');
			expect(hppPayload.merchant_urls.success).toContain('sid=ps-1');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { USERNAME: '', PASSWORD: '' });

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

		it('classifies a Klarna error response as ACQUIRER on create failure', async () => {
			const err = new Error('Request failed with status code 403');
			err.response = { status: 403, data: { error_code: 'NOT_ALLOWED', error_messages: ['Not allowed'] } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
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
		it('returns success for a CAPTURED order via Order Management', async () => {
			axios.get.mockResolvedValueOnce({
				data: { order_id: 'ko-1', status: 'CAPTURED', merchant_reference1: 'TXN-1' },
			});
			const ord = { ...order, acquirer_transaction_id: 'ko-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_id).toBe('ko-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.playground.klarna.com/ordermanagement/v1/orders/ko-1',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: expectedAuth }) })
			);
		});

		it('exchanges the authorization_token for a Klarna order and persists the order id', async () => {
			axios.post.mockResolvedValueOnce({ data: { order_id: 'ko-2', fraud_status: 'ACCEPTED' } });
			const ord = { ...order, callbackdata: { sid: 'ps-1', authorization_token: 'auth-tok-1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('ko-2');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.playground.klarna.com/payments/v1/authorizations/auth-tok-1/order',
				expect.objectContaining({ order_amount: 49900 }),
				expect.any(Object)
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'ko-2' });
		});

		it('classifies a rejected HPP session as ACQUIRER with failure fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { session_id: 'hpp-1', status: 'FAILED' } });
			const ord = { ...order, callbackdata: { sid: 'ps-1', hpp_sid: 'hpp-1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('FAILED');
			expect(res.data.failure_message).toBe('Klarna payment failed (FAILED)');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a customer cancel return to USER without calling Klarna', async () => {
			const ord = { ...order, callbackdata: { sid: 'ps-1', klarna_status: 'cancel' } };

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
		it('refunds via Order Management with the converted minor-unit amount', async () => {
			axios.post.mockResolvedValueOnce({ data: '', headers: { 'refund-id': 'rf-1' } });
			const ord = { ...order, acquirer_transaction_id: 'ko-1' };

			const res = await client.refund(reqId, ord, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('rf-1');
			expect(res.payment_id).toBe('ko-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'KLARNA', 'NSL');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.playground.klarna.com/ordermanagement/v1/orders/ko-1/refunds',
				expect.objectContaining({ refunded_amount: 5000 }),
				expect.any(Object)
			);
		});

		it('fails when no Klarna order id is available', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Unable to resolve Klarna order id for refund');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('accepts a FRAUD_RISK_ACCEPTED push', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { event_type: 'FRAUD_RISK_ACCEPTED', order_id: 'ko-1' }, query: {} },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('ko-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a FRAUD_RISK_REJECTED push as RISK', async () => {
			const res = await client.webhook(
				reqId,
				{ body: { event_type: 'FRAUD_RISK_REJECTED', order_id: 'ko-2' }, query: {} },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('RISK');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
