const { SpreedlyNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => Math.round(amt * 100)),
}));

describe('SpreedlyNonSeamlessClient', () => {
	let client;

	const credential = {
		ENVIRONMENT_KEY: 'env_key_1',
		ACCESS_SECRET: 'access_secret_1',
		GATEWAY_TOKEN: 'gw_tok_1',
	};

	const expectedAuth = 'Basic ' + Buffer.from('env_key_1:access_secret_1').toString('base64');

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 123.45,
		curr_code: 'INR',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		desc: 'Test Pay',
		payment_method_details: { type: 'CARD', token: 'pm_tok_1' },
	};

	beforeEach(() => {
		client = new SpreedlyNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('purchase returns a checkout_url -> otto-style REDIRECT and temp_order_id saved', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					transaction: {
						token: 'txn_1',
						succeeded: false,
						state: 'pending',
						required_action: 'redirect',
						checkout_url: 'https://core.spreedly.com/sca/txn_1',
					},
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://core.spreedly.com/v1/gateways/gw_tok_1/purchase.json');
			expect(body.transaction).toEqual(
				expect.objectContaining({
					payment_method_token: 'pm_tok_1',
					amount: 12345,
					currency_code: 'INR',
				})
			);
			expect(cfg.headers).toEqual(
				expect.objectContaining({ Authorization: expectedAuth, 'Content-Type': 'application/json' })
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'txn_1' });
			expect(res).toEqual({
				success: true,
				orderCreated: true,
				render_type: viewTypes.REDIRECT,
				render_data: {
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: 'https://core.spreedly.com/sca/txn_1',
					form_fields: { transaction_token: 'txn_1' },
					method: 'GET',
				},
				acquirer_type: 'SPREEDLY_NSL',
			});
		});

		it('synchronous success -> REDIRECT to our own response handler', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transaction: { token: 'txn_2', succeeded: true, state: 'succeeded' } },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ2', baseOrder, {}, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
		});

		it('no payment-method token -> vault-first error render, OUR_END persisted, no acquirer call', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'CARD' } };
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', order, {}, credential);

			expect(axios.post).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.errormsg).toMatch(/iFrame\/Express/);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'PAYMENT_METHOD_TOKEN_REQUIRED',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('missing credentials -> OUR_END failure_reason persisted, no acquirer call', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, { ENVIRONMENT_KEY: 'env_key_1' });

			expect(axios.post).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('synchronous gateway decline -> ACQUIRER failure_reason persisted + error render', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					transaction: {
						token: 'txn_3',
						succeeded: false,
						state: 'gateway_processing_failed',
						message: 'Unable to process the purchase transaction.',
						response: { error_code: 'declined', message: 'Insufficient funds' },
					},
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			// First updateOne saves temp_order_id, second persists failure_reason.
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'declined',
						message: 'Insufficient funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('API validation error body -> OUR_END failure_reason persisted', async () => {
			const err = new Error('Request failed with status code 422');
			err.response = {
				status: 422,
				data: { errors: [{ key: 'errors.payment_method_token_invalid', message: 'Payment method token is invalid' }] },
			};
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ6', baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'errors.payment_method_token_invalid',
						message: 'Payment method token is invalid',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('network exception without a Spreedly body -> OUR_END CREATE_ORDER_EXCEPTION', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network Error'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ7', baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'Network Error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload without failure_* fields', async () => {
			const order = { ...baseOrder, temp_order_id: 'txn_100' };
			const body = { transaction: { token: 'txn_100', state: 'succeeded', order_id: 'TXN_001' } };
			axios.get.mockResolvedValueOnce({ data: body });

			const res = await client.statusCheck('REQ8', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://core.spreedly.com/v1/transactions/txn_100.json',
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: expectedAuth }),
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.data).toEqual({
				status_code: 'succeeded',
				payment_ref: 'TXN_001',
				payment_id: 'txn_100',
				raw_response: body,
			});
		});

		it('missing temp_order_id -> OUR_END failure fields, no acquirer call', async () => {
			const res = await client.statusCheck('REQ9', { ...baseOrder }, credential);

			expect(axios.get).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'OUR_END',
					failure_code: 'MISSING_TRANSACTION_TOKEN',
					failure_step: 'STATUS_CHECK',
				})
			);
		});

		it('returns flat ACQUIRER failure_* fields on a failed transaction', async () => {
			const order = { ...baseOrder, temp_order_id: 'txn_101' };
			axios.get.mockResolvedValueOnce({
				data: {
					transaction: {
						token: 'txn_101',
						state: 'gateway_processing_failed',
						succeeded: false,
						response: { error_code: 'declined', message: 'Do not honor' },
					},
				},
			});

			const res = await client.statusCheck('REQ10', order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('gateway_processing_failed');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'declined',
					failure_message: 'Do not honor',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields on a pending transaction', async () => {
			const order = { ...baseOrder, temp_order_id: 'txn_102' };
			axios.get.mockResolvedValueOnce({
				data: { transaction: { token: 'txn_102', state: 'pending', succeeded: false } },
			});

			const res = await client.statusCheck('REQ11', order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});
	});

	describe('refund', () => {
		it('credits the transaction with the converted (minor-unit) amount', async () => {
			const order = { ...baseOrder, temp_order_id: 'txn_200' };
			convertRefundAmount.mockReturnValueOnce(5555);
			axios.post.mockResolvedValueOnce({
				data: { transaction: { token: 'rf_1', succeeded: true, state: 'succeeded' } },
			});

			const res = await client.refund('REQ12', order, credential, 55.55);

			expect(convertRefundAmount).toHaveBeenCalledWith(55.55, 'SPREEDLY', 'NSL');
			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://core.spreedly.com/v1/transactions/txn_200/credit.json');
			expect(body).toEqual({ transaction: { amount: 5555 } });
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));
			expect(res).toEqual({
				success: true,
				status_code: 'succeeded',
				payment_ref: 'rf_1',
				payment_id: 'txn_200',
				raw_response: { transaction: { token: 'rf_1', succeeded: true, state: 'succeeded' } },
			});
		});

		it('returns normalized error on an API failure', async () => {
			const order = { ...baseOrder, temp_order_id: 'txn_201' };
			const err = new Error('Bad');
			err.response = { status: 422, data: { errors: [{ key: 'errors.bad', message: 'Cannot credit' }] } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund('REQ13', order, credential, 10);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Cannot credit');
			expect(res.error_code).toBe(422);
		});
	});

	describe('webhook', () => {
		it('normalizes a succeeded transaction payload without failure_* fields', async () => {
			const event = { transaction: { token: 'txn_300', state: 'succeeded', order_id: 'TXN_001' } };
			const res = await client.webhook({ body: event });

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('succeeded');
			expect(res.data.payment_id).toBe('txn_300');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on a failed transaction', async () => {
			const event = {
				transaction: {
					token: 'txn_301',
					state: 'gateway_processing_failed',
					succeeded: false,
					order_id: 'TXN_001',
					response: { error_code: 'declined', message: 'Insufficient funds' },
				},
			};

			const res = await client.webhook({ body: event });

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'declined',
					failure_message: 'Insufficient funds',
					failure_step: 'WEBHOOK',
				})
			);
		});
	});
});
