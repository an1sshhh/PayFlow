const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { HyperpaySeamlessClient } = require('./index.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');
jest.mock('../../../../../shared/utils/logger.js');

describe('HyperpaySeamlessClient', () => {
	let client;
	const reqId = 'REQ-HYPERPAY-SL-1';

	const baseOrder = {
		_id: 'OID-HPS-1',
		amount: 10050,
		curr_code: 'AED',
		trans_id: 'TXN-HPS-001',
		acquirer_transaction_id: 'PAY-1',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				card_holder_name: 'Ada L',
				card_cvv: '123',
				exp_date: '12/28',
				card_type: 'VISA',
			},
		},
	};

	const credential = {
		entityId: 'ENTITY-1',
		HYPERPAY_ACCESS_TOKEN: 'ACCESS-TOKEN-1',
		HYPERPAY_URL: 'https://eu-test.oppwa.com/',
	};

	const statusResponse = (result, extra = {}) => ({
		data: {
			id: 'PAY-1',
			merchantTransactionId: 'OID-HPS-1',
			paymentBrand: 'VISA',
			result,
			...extra,
		},
	});

	beforeEach(() => {
		client = new HyperpaySeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({});
	});

	describe('statusCheck failure classification', () => {
		it('rejected result code returns flat failure_* fields with source ACQUIRER', async () => {
			axios.get.mockResolvedValueOnce(
				statusResponse({ code: '800.100.151', description: 'transaction declined (invalid card)' })
			);

			const res = await client.statusCheck(reqId, baseOrder, credential, {});

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('800.100.151');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('800.100.151');
			expect(res.data.failure_message).toBe('transaction declined (invalid card)');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
			expect(res.data.failure_action).toBeNull();
		});

		it('3DS authentication failure is classified with step 3DS', async () => {
			axios.get.mockResolvedValueOnce(
				statusResponse({ code: '100.380.401', description: 'User Authentication Failed' })
			);

			const res = await client.statusCheck(reqId, baseOrder, credential, {});

			expect(res.success).toBe(false);
			expect(res.data.failure_step).toBe('3DS');
			expect(res.data.failure_source).toBe('ACQUIRER');
		});

		it('shopper cancellation is classified with source USER', async () => {
			axios.get.mockResolvedValueOnce(statusResponse({ code: '100.396.101', description: 'Cancelled by user' }));

			const res = await client.statusCheck(reqId, baseOrder, credential, {});

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('100.396.101');
		});

		it('pending result code (000.200.*) carries no failure_* fields', async () => {
			axios.get.mockResolvedValueOnce(
				statusResponse({ code: '000.200.000', description: 'transaction pending' })
			);

			const res = await client.statusCheck(reqId, baseOrder, credential, {});

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('successful result code carries no failure_* fields', async () => {
			axios.get.mockResolvedValueOnce(
				statusResponse({ code: '000.100.110', description: 'Request successfully processed' })
			);

			const res = await client.statusCheck(reqId, baseOrder, credential, {});

			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBeUndefined();
		});
	});

	describe('createOrder failure classification', () => {
		it('synchronous decline persists an ACQUIRER failure_reason with step CREATE_ORDER', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'PAY-9', result: { code: '800.100.151', description: 'transaction declined (invalid card)' } },
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('800.100.151');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '800.100.151',
						message: 'transaction declined (invalid card)',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});

		it('synchronous 3DS failure is classified with step 3DS', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'PAY-9', result: { code: '100.380.401', description: 'User Authentication Failed' } },
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '100.380.401',
						step: '3DS',
					}),
				})
			);
		});

		it('network error persists an OUR_END failure_reason with step CREATE_ORDER', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true;
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'timeout',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});

		it('HTTP error carrying a HyperPay result persists an ACQUIRER failure_reason', async () => {
			const err = new Error('Request failed with status code 400');
			err.isAxiosError = true;
			err.response = {
				status: 400,
				data: { result: { code: '800.100.153', description: 'transaction declined (invalid CVV)' } },
			};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '800.100.153',
						message: 'transaction declined (invalid CVV)',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});

		it('successful payment does not write a failure_reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'PAY-OK', result: { code: '000.100.110', description: 'Request successfully processed' } },
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(true);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ acquirer_transaction_id: 'PAY-OK', temp_order_id: 'PAY-OK' }
			);
			expect(Order.updateOne).toHaveBeenCalledTimes(1);
		});
	});

	describe('webhook failure classification', () => {
		const declinedHook = {
			type: 'PAYMENT',
			payload: {
				id: 'PAY-1',
				merchantTransactionId: 'TXN-HPS-001',
				amount: '100.50',
				currency: 'AED',
				result: { code: '100.100.101', description: 'invalid creditcard, bank account number or bank name' },
			},
		};

		beforeEach(() => {
			Order.findOne.mockReturnValue({
				lean: jest
					.fn()
					.mockResolvedValue({ _id: 'OID-HPS-1', trans_id: 'TXN-HPS-001', acquirer_transaction_id: 'PAY-1' }),
			});
			Order.findOneAndUpdate.mockResolvedValue({
				_id: 'OID-HPS-1',
				trans_id: 'TXN-HPS-001',
				acquirer_transaction_id: 'PAY-1',
				amount: 10050,
				curr_code: 'AED',
			});
		});

		it('rejected webhook persists failure_reason in the update and returns flat failure_* fields', async () => {
			const res = await client.webhook(declinedHook);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ _id: 'OID-HPS-1' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '100.100.101',
						message: 'invalid creditcard, bank account number or bank name',
						step: 'AUTHORIZATION',
					}),
				}),
				{ new: true, lean: true }
			);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('100.100.101');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('user-cancelled webhook is classified with source USER', async () => {
			const res = await client.webhook({
				...declinedHook,
				payload: {
					...declinedHook.payload,
					result: { code: '100.396.101', description: 'Cancelled by user' },
				},
			});

			expect(res.success).toBe(true);
			expect(res.failure_source).toBe('USER');
			expect(res.failure_code).toBe('100.396.101');
		});

		it('successful webhook does not add failure_reason to the update', async () => {
			const res = await client.webhook({
				...declinedHook,
				payload: {
					...declinedHook.payload,
					result: { code: '000.000.000', description: 'Transaction succeeded' },
				},
			});

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ _id: 'OID-HPS-1' },
				{ status: 'CAPTURED' },
				{ new: true, lean: true }
			);
			expect(res.success).toBe(true);
			expect(res.failure_source).toBeUndefined();
		});
	});
});
