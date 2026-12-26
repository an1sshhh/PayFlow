const { MamoNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('MamoNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-MAMO-NSL';
	const credential = {
		API_KEY: 'mamo_test_key',
		BASE_URL: 'https://sandbox.dev.business.mamopay.com/manage_api/v1',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'AED',
		amount: 150.5,
		ord_title: 'Order title',
		desc: 'desc',
		temp_order_id: '',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new MamoNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to payment_url and saves the link id when the payment link is created', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'MAMO-LINK-1', payment_url: 'https://business.mamopay.com/pay/MAMO-LINK-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://business.mamopay.com/pay/MAMO-LINK-1');
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('MAMO_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'MAMO-LINK-1' });

			const payload = axios.post.mock.calls[0][1];
			expect(payload.amount).toBe(150.5); // major units — no conversion
			expect(payload.amount_currency).toBe('AED');
			expect(payload.external_id).toBe('TXN-1');
			expect(payload.return_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(payload.failure_return_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(payload.enable_message).toBe(false);
			expect(payload.enable_tips).toBe(false);
		});

		it('fails with OUR_END failure_reason when credentials are missing and never calls the API', async () => {
			const res = await client.createOrder(reqId, order, null, { API_KEY: '' });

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

		it('classifies an acquirer rejection as ACQUIRER when the link response has no payment_url', async () => {
			axios.post.mockResolvedValueOnce({ data: { error_code: 'INVALID_AMOUNT', message: 'Amount is invalid' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INVALID_AMOUNT',
						message: 'Amount is invalid',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a captured charge and records the charge id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { data: [{ id: 'CHG-1', status: 'captured', external_id: 'TXN-1' }] },
			});
			const ord = { ...order, temp_order_id: 'MAMO-LINK-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('captured');
			expect(res.data.payment_id).toBe('CHG-1');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'CHG-1' });
			expect(axios.get.mock.calls[0][0]).toBe(
				'https://sandbox.dev.business.mamopay.com/manage_api/v1/charges?payment_link_id=MAMO-LINK-1'
			);
		});

		it('classifies a failed charge as ACQUIRER with the failure reason', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					data: [{ id: 'CHG-2', status: 'failed', failure_reason: 'Card declined by issuer', failure_code: '05' }],
				},
			});
			const ord = { ...order, temp_order_id: 'MAMO-LINK-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('05');
			expect(res.data.failure_message).toBe('Card declined by issuer');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a cancelled charge as USER', async () => {
			axios.get.mockResolvedValueOnce({ data: { data: [{ id: 'CHG-3', status: 'cancelled' }] } });
			const ord = { ...order, temp_order_id: 'MAMO-LINK-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Payment cancelled by customer on Mamo page');
		});

		it('returns OUR_END failure when no payment link reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, temp_order_id: '', callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('refunds by charge_id in major units', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'RFND-1', status: 'refunded' } });
			const ord = { ...order, acquirer_transaction_id: 'CHG-1' };

			const res = await client.refund(reqId, ord, credential, 50.25);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('refunded');
			expect(res.payment_ref).toBe('RFND-1');
			expect(res.payment_id).toBe('CHG-1');
			expect(axios.post.mock.calls[0][1]).toEqual({ charge_id: 'CHG-1', amount: 50.25 });
		});

		it('fails when no charge id is stored on the order', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 50);

			expect(res.success).toBe(false);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		const crypto = require('crypto');
		const webhookCredential = { ...credential, WEBHOOK_SECRET: 'whsec_test' };

		it('verifies a valid signature and reports a captured charge as success', async () => {
			const body = { data: { id: 'CHG-1', status: 'captured', external_id: 'TXN-1' } };
			const rawBody = JSON.stringify(body);
			const signature = crypto.createHmac('sha256', webhookCredential.WEBHOOK_SECRET).update(rawBody).digest('hex');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-mamo-signature': signature }, rawBody, body },
				webhookCredential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('CHG-1');
		});

		it('rejects a tampered signature', async () => {
			const body = { data: { id: 'CHG-1', status: 'captured' } };

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-mamo-signature': 'deadbeef' }, rawBody: JSON.stringify(body), body },
				webhookCredential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
