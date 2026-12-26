const { SpreedlySeamlessClient } = require('./index.js');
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

describe('SpreedlySeamlessClient', () => {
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
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4242424242424242',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	const vaultResponse = {
		data: { transaction: { state: 'succeeded', payment_method: { token: 'pm_tok_1' } } },
	};

	beforeEach(() => {
		client = new SpreedlySeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('vaults the card then purchases via the gateway token; succeeded -> success redirect', async () => {
			axios.post
				.mockResolvedValueOnce(vaultResponse)
				.mockResolvedValueOnce({ data: { transaction: { token: 'txn_1', succeeded: true, state: 'succeeded' } } });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			// Step 1 — vault.
			const [vaultUrl, vaultBody, vaultCfg] = axios.post.mock.calls[0];
			expect(vaultUrl).toBe('https://core.spreedly.com/v1/payment_methods.json');
			expect(vaultBody.payment_method.credit_card).toEqual(
				expect.objectContaining({
					full_name: 'A B',
					number: '4242424242424242',
					verification_value: '123',
					month: 12,
					year: 2030,
				})
			);
			expect(vaultCfg.headers).toEqual(
				expect.objectContaining({ Authorization: expectedAuth, 'Content-Type': 'application/json' })
			);
			expect(vaultCfg.metadata).toEqual(expect.objectContaining({ steps: Steps.generateCardToken }));

			// Step 2 — purchase against the downstream gateway (minor units).
			const [purchaseUrl, purchaseBody, purchaseCfg] = axios.post.mock.calls[1];
			expect(purchaseUrl).toBe('https://core.spreedly.com/v1/gateways/gw_tok_1/purchase.json');
			expect(purchaseBody.transaction).toEqual(
				expect.objectContaining({
					payment_method_token: 'pm_tok_1',
					amount: 12345,
					currency_code: 'INR',
				})
			);
			expect(purchaseCfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'txn_1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://merchant.example.com/core/payment/response/OID_1',
			});
		});

		it('3DS/SCA pending -> redirects to the Spreedly checkout_url', async () => {
			axios.post.mockResolvedValueOnce(vaultResponse).mockResolvedValueOnce({
				data: {
					transaction: {
						token: 'txn_3ds',
						succeeded: false,
						state: 'pending',
						required_action: 'redirect',
						checkout_url: 'https://core.spreedly.com/sca/txn_3ds',
					},
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ2', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'txn_3ds' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://core.spreedly.com/sca/txn_3ds',
			});
		});

		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };
			const res = await client.createOrder('REQ3', order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('missing credentials -> OUR_END failure_reason persisted, no acquirer call', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, { ENVIRONMENT_KEY: 'env_key_1' });

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(axios.post).not.toHaveBeenCalled();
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

		it('persists ACQUIRER failure_reason on a gateway decline', async () => {
			axios.post.mockResolvedValueOnce(vaultResponse).mockResolvedValueOnce({
				data: {
					transaction: {
						token: 'txn_2',
						succeeded: false,
						state: 'gateway_processing_failed',
						message: 'Unable to process the purchase transaction.',
						response: { error_code: 'declined', message: 'Insufficient funds' },
					},
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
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

		it('persists OUR_END failure_reason when the vault rejects the card (validation errors)', async () => {
			const err = new Error('Request failed with status code 422');
			err.response = {
				status: 422,
				data: { errors: [{ key: 'errors.invalid_credit_card', message: 'Credit card number is not valid' }] },
			};
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ6', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'errors.invalid_credit_card',
						message: 'Credit card number is not valid',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on a network exception without a Spreedly body', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network Error'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ7', baseOrder, {}, credential);

			expect(res.status).toBe(false);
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

		it('classifies an authentication-related decline with the 3DS step', async () => {
			axios.post.mockResolvedValueOnce(vaultResponse).mockResolvedValueOnce({
				data: {
					transaction: {
						token: 'txn_4',
						succeeded: false,
						state: 'gateway_processing_failed',
						response: { error_code: 'sca_authentication_failed', message: '3DS authentication failed' },
					},
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ8', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'sca_authentication_failed',
						step: '3DS',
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

			const res = await client.statusCheck('REQ9', order, credential);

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

		it('fails when temp_order_id is missing', async () => {
			const res = await client.statusCheck('REQ10', { ...baseOrder }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
		});

		it('returns flat ACQUIRER failure_* fields on a gateway_processing_failed transaction', async () => {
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

			const res = await client.statusCheck('REQ11', order, credential);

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

			const res = await client.statusCheck('REQ12', order, credential);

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

			const res = await client.refund('REQ13', order, credential, 55.55);

			expect(convertRefundAmount).toHaveBeenCalledWith(55.55, 'SPREEDLY', 'SL');
			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://core.spreedly.com/v1/transactions/txn_200/credit.json');
			expect(body).toEqual({ transaction: { amount: 5555 } });
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));
			expect(res).toEqual({
				success: true,
				status_code: 'succeeded',
				refundid: 'rf_1',
				raw_response: { transaction: { token: 'rf_1', succeeded: true, state: 'succeeded' } },
			});
		});

		it('returns normalized error on an API failure', async () => {
			const order = { ...baseOrder, temp_order_id: 'txn_201' };
			const err = new Error('Bad');
			err.response = { status: 422, data: { errors: [{ key: 'errors.bad', message: 'Cannot credit' }] } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund('REQ14', order, credential, 10);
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

		it('adds ACQUIRER failure_* fields on a gateway_processing_failed transaction', async () => {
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
