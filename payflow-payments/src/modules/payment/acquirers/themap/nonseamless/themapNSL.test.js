const { ThemapNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

// Neutralize convertRefundAmount so tests don't depend on it
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: (x) => x,
}));

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('ThemapNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-MAP-1';

	const credential = {
		key: 'MAP_KEY_123',
		'Merchant password': 'MERCHANT_PWD', //NOSONAR
		'Terminal password': 'TERM_PWD',	//NOSONAR
		'Server URL': 'https://map.example.com/api/',
	};

	const orderBase = {
		_id: 'OID-123',
		trans_id: 'TXN-001',
		amount: 123.45,
		customer_email: 'user@example.com',
		customer_mobile: '9999999999',
	};

	beforeEach(() => {
		client = new ThemapNonSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------- createOrder ----------
	describe('createOrder', () => {
		it('calls Init, stores SessionGUID, and returns a post_form render', async () => {
			axios.post.mockResolvedValueOnce({
				data: { Success: true, SessionGUID: 'GUID-123' },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			// 1) Init call
			expect(axios.post).toHaveBeenCalledWith(
				credential['Server URL'] + 'Init',
				expect.objectContaining({
					key: credential.key,
					merchant_order_id: orderBase.trans_id,
					// convertRefundAmount is mocked as identity, so amount passes through
					amount: orderBase.amount,
				}),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({ steps: Steps.createOrder }),
				})
			);

			// 2) SessionGUID saved to order
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: orderBase._id }, { acquirer_transaction_id: 'GUID-123' });

			// 3) Render payload (case-insensitive type check)
			expect(res.success).toBe(true);
			expect(String(res.render_type).toLowerCase()).toBe('render');
			expect(res.render_data.view_name).toBe('post_form');
			expect(res.render_data.action_url).toBe(credential['Server URL'] + 'createPayment?');
			expect(res.render_data.method).toBe('GET');
			expect(res.render_data.form_fields).toEqual({ SessionID: 'GUID-123' });
		});

		it('returns error render when Init says Success=false', async () => {
			axios.post.mockResolvedValueOnce({ data: { Success: false } });

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(res.success).toBe(false);
			expect(String(res.render_type).toLowerCase()).toBe('render');
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/Create Order Failed/i);
		});

		it('handles network error and sets acquirer_down', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true;
			err.request = {};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true); // implementation ORs to true
			expect(String(res.render_type).toLowerCase()).toBe('render');
			expect(res.render_data.view_name).toBe('error');
		});

		it('Init Success=false → persists ACQUIRER failure_reason and returns flat failure fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: { Success: false, ErrCode: 'TERMINAL_BLOCKED', ErrorDescription: 'Terminal is blocked' },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'TERMINAL_BLOCKED',
						message: 'Terminal is blocked',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('TERMINAL_BLOCKED');
			expect(res.failure_message).toBe('Terminal is blocked');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('network error → persists OUR_END failure_reason and returns flat failure fields', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true;
			err.request = {};
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'timeout',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});
	});

	// ---------- statusCheck ----------
	describe('statusCheck', () => {
		it('returns mapped fields from getState', async () => {
			const txn = { ...orderBase, trans_id: 'SESSION-ORDER-ID-1' };

			axios.post.mockResolvedValueOnce({
				data: {
					State: 'AUTHORIZED',
					Amount: 9999,
					OrderId: 'ORDER-ABC',
					MerchantOrderId: 'M-123',
					ErrorDescription: '',
				},
			});

			const res = await client.statusCheck(reqId, txn, credential);

			// Endpoint + headers + metadata
			expect(axios.post).toHaveBeenCalledWith(
				credential['Server URL'] + 'getState',
				expect.any(String),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);

			// The encoded body should include Key and SessionOrderId
			const body = axios.post.mock.calls[0][1];
			expect(body).toContain('Key=' + encodeURIComponent(credential.key));
			expect(body).toContain('SessionOrderId=' + encodeURIComponent(txn.trans_id));

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('AUTHORIZED');
			expect(res.data.amount).toBe(9999);
			expect(res.data.payment_ref).toBe('ORDER-ABC');
			expect(res.data.acquirer_transaction_id).toBe('M-123');
			expect(res.data.payment_method).toBe('CARD');
			expect(res.data.message).toBe('AUTHORIZED');
			expect(res.data.raw_response).toEqual(expect.objectContaining({ State: 'AUTHORIZED' }));
		});

		it('handles error and marks acquirer_down for network issues', async () => {
			const txn = { ...orderBase, trans_id: 'SESSION-ERR' };
			const err = new Error('network down');
			err.isAxiosError = true;
			err.request = {};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, txn, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.message).toMatch(/network down/i);
		});

		it('does not emit failure fields on a success state', async () => {
			axios.post.mockResolvedValueOnce({
				data: { State: 'Charged', Amount: 100, OrderId: 'O-OK', MerchantOrderId: 'M-OK' },
			});

			const res = await client.statusCheck(reqId, orderBase, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Charged');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('State=Rejected → ACQUIRER failure fields with AUTHORIZATION step', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					State: 'Rejected',
					ErrCode: 'ISSUER_DECLINED',
					ErrorDescription: 'Do not honour',
					Amount: 100,
					OrderId: 'O-RJ',
					MerchantOrderId: 'M-RJ',
				},
			});

			const res = await client.statusCheck(reqId, orderBase, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Rejected'); // status mapping unchanged
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('ISSUER_DECLINED');
			expect(res.data.failure_message).toBe('Do not honour');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('State=Cancelled → USER failure source', async () => {
			axios.post.mockResolvedValueOnce({
				data: { State: 'Cancelled', ErrorDescription: 'Cancelled by customer', OrderId: 'O-CN' },
			});

			const res = await client.statusCheck(reqId, orderBase, credential);

			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Cancelled by customer');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('3DS-related decline → failure_step 3DS', async () => {
			axios.post.mockResolvedValueOnce({
				data: { State: 'Rejected', ErrCode: 'AUTH_FAIL', ErrorDescription: '3DS authentication failed' },
			});

			const res = await client.statusCheck(reqId, orderBase, credential);

			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('3DS');
		});
	});

	// ---------- refund ----------
	describe('refund', () => {
		const ord = { ...orderBase, acquirer_transaction_id: 'MAP-ORDER-1' };

		it('full refund → REFUNDED', async () => {
			axios.post.mockResolvedValueOnce({
				data: { Success: true, OrderId: 'RF-123' },
			});

			const res = await client.refund(reqId, ord, credential, orderBase.amount);

			expect(axios.post).toHaveBeenCalledWith(
				credential['Server URL'] + 'Refund',
				expect.objectContaining({
					key: credential.key,
					map_order_id: 'MAP-ORDER-1',
					amount: orderBase.amount, // convertRefundAmount is mocked as identity
				}),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({ steps: Steps.refundOrder }),
				})
			);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('RF-123');
			expect(res.refundid).toBe('RF-123');
			expect(res.payment_id).toBe(ord.trans_id);
		});

		it('partial refund → PARTIAL_REFUNDED', async () => {
			axios.post.mockResolvedValueOnce({
				data: { Success: true, OrderId: 'RF-200' },
			});

			const res = await client.refund(reqId, ord, credential, 10);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('PARTIAL_REFUNDED');
			expect(res.payment_ref).toBe('RF-200');
			expect(res.refundid).toBe('RF-200');
		});

		it('refund failed from API → REFUND_FAILED', async () => {
			axios.post.mockResolvedValueOnce({
				data: { Success: false, OrderId: 'RF-FAIL' },
			});

			const res = await client.refund(reqId, ord, credential, 10);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_FAILED');
			expect(res.payment_ref).toBe('RF-FAIL');
			expect(res.refundid).toBe('RF-FAIL');
		});

		it('handles axios error (network) → success:false with REFUND_PENDING status_code', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true;
			err.request = {}; // no response
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, ord, credential, 10);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_PENDING');
			expect(res.payment_id).toBe(ord.trans_id);
			expect(res.raw_response.acquirer_down).toBe(true);
			expect(res.raw_response.message).toMatch(/timeout/i);
		});

		it('handles axios error with response ErrCode → surfaces message', async () => {
			const err = new Error('bad');
			err.isAxiosError = true;
			err.response = { data: { ErrCode: 'Merchant blocked' }, status: 400 };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, ord, credential, 10);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_PENDING');
			expect(res.raw_response.message).toBe('Merchant blocked');
			expect(res.raw_response.acquirer_down).toBe(false);
		});
	});

	// ---------- webhook ----------
	describe('webhook', () => {
		it('returns static success since webhook is not implemented', async () => {
			const payload = { foo: 'bar' };
			const res = await client.webhook(payload, credential);
			expect(res).toEqual({ success: true, message: 'Webhook received; not implemented' });
		});
	});
});
