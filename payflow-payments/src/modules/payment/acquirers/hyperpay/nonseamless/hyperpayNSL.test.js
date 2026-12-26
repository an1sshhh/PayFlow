const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { HyperpayNonSeamlessClient } = require('./index.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');
jest.mock('../../../../../shared/utils/logger.js');

describe('HyperpayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-HYPERPAY-NSL-1';

	const baseOrder = {
		_id: 'OID-HP-1',
		amount: 100.5,
		curr_code: 'AED',
		country_code: 'AE',
		trans_id: 'TXN-HP-001',
		acquirer_transaction_id: 'PAYOLD1',
		customer_info: { email: 'ada@calc.example', first_name: 'Ada', last_name: 'L' },
	};

	const credential = {
		entityId: 'ENTITY-1',
		HYPERPAY_ACCESS_TOKEN: 'ACCESS-TOKEN-1',
		HYPERPAY_URL: 'https://eu-test.oppwa.com/',
	};

	const statusResponse = (result, extra = {}) => ({
		data: {
			id: 'PAY-1',
			merchantTransactionId: 'OID-HP-1',
			paymentBrand: 'VISA',
			result,
			...extra,
		},
	});

	beforeEach(() => {
		client = new HyperpayNonSeamlessClient();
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
			expect(res.data.failure_message).toBe('User Authentication Failed');
		});

		it('shopper cancellation is classified with source USER', async () => {
			axios.get.mockResolvedValueOnce(statusResponse({ code: '100.396.101', description: 'Cancelled by user' }));

			const res = await client.statusCheck(reqId, baseOrder, credential, {});

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('100.396.101');
			expect(res.data.failure_message).toBe('Cancelled by user');
		});

		it('pending result code (000.200.*) carries no failure_* fields', async () => {
			axios.get.mockResolvedValueOnce(
				statusResponse({ code: '000.200.000', description: 'transaction pending' })
			);

			const res = await client.statusCheck(reqId, baseOrder, credential, {});

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('000.200.000');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
		});

		it('successful result code carries no failure_* fields', async () => {
			axios.get.mockResolvedValueOnce(
				statusResponse({ code: '000.100.110', description: 'Request successfully processed' })
			);

			const res = await client.statusCheck(reqId, baseOrder, credential, {});

			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});
	});

	describe('createOrder failure classification', () => {
		it('checkout creation reject persists an ACQUIRER failure_reason with step CREATE_ORDER', async () => {
			axios.post.mockResolvedValueOnce({
				data: { result: { code: '200.300.404', description: 'invalid or missing parameter' } },
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '200.300.404',
						message: 'invalid or missing parameter',
						step: 'CREATE_ORDER',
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

		it('success path does not write a failure_reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'CHK.1', integrity: 'sha384-abc', result: { code: '000.200.100' } },
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(true);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ acquirer_transaction_id: 'CHK.1', temp_order_id: 'CHK.1' }
			);
			expect(Order.updateOne).toHaveBeenCalledTimes(1);
		});
	});

	describe('webhook failure classification', () => {
		const declinedHook = {
			type: 'PAYMENT',
			payload: {
				id: 'PAYOLD1',
				merchantTransactionId: 'TXN-HP-001',
				amount: '100.50',
				currency: 'AED',
				result: { code: '100.100.101', description: 'invalid creditcard, bank account number or bank name' },
			},
		};

		beforeEach(() => {
			Order.findOne.mockReturnValue({
				lean: jest
					.fn()
					.mockResolvedValue({ _id: 'OID-HP-1', trans_id: 'TXN-HP-001', acquirer_transaction_id: 'PAYOLD1' }),
			});
			Order.findOneAndUpdate.mockResolvedValue({
				_id: 'OID-HP-1',
				trans_id: 'TXN-HP-001',
				acquirer_transaction_id: 'PAYOLD1',
				amount: 100.5,
				curr_code: 'AED',
			});
		});

		it('rejected webhook persists failure_reason in the update and returns flat failure_* fields', async () => {
			const res = await client.webhook(declinedHook);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ _id: 'OID-HP-1' },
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
			expect(res.failure_message).toBe('invalid creditcard, bank account number or bank name');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('3DS failure webhook is classified with step 3DS', async () => {
			const res = await client.webhook({
				...declinedHook,
				payload: {
					...declinedHook.payload,
					result: { code: '100.390.103', description: 'PARes Validation Failed' },
				},
			});

			expect(res.success).toBe(true);
			expect(res.failure_step).toBe('3DS');
			expect(res.failure_source).toBe('ACQUIRER');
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
				{ _id: 'OID-HP-1' },
				{ status: 'CAPTURED' },
				{ new: true, lean: true }
			);
			expect(res.success).toBe(true);
			expect(res.failure_source).toBeUndefined();
		});
	});
});
