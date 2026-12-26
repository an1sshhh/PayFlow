const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { PayTabsNonSeamlessClient } = require('./index.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('PayTabsNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PAYTABS-1';

	const baseOrder = {
		_id: 'OID-PT-1',
		amount: 150.5,
		curr_code: 'AED',
		desc: 'Payment for order',
		trans_id: 'TXN-PT-001',
		customer_email: 'ada@calc.example',
		customer_mobile: '9999999999',
		pg_cancel_url: 'https://merchant.example/cancel',
		acquirer_transaction_id: 'TST-REF-1',
		additional_info: {},
	};

	const credential = {
		PROFILE_ID: 'PROFILE-1',
		SERVER_KEY: 'SERVER-KEY-1',
		DOMAIN: 'secure.paytabs.com',
	};

	const statusResponse = (paymentResult, extra = {}) => ({
		data: {
			tran_ref: 'TST-REF-1',
			payment_result: paymentResult,
			payment_info: { card_type: 'Visa' },
			...extra,
		},
	});

	beforeEach(() => {
		client = new PayTabsNonSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({});
	});

	describe('statusCheck failure classification', () => {
		it('declined (D) returns FAILED with flat failure_* fields from payment_result', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					response_status: 'D',
					response_code: '05',
					response_message: 'Declined by issuing bank',
					transaction_id: 'PT-TXN-1',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('05');
			expect(res.data.failure_message).toBe('Declined by issuing bank');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
			expect(res.data.failure_action).toBeNull();
		});

		it('error (E) without a PayTabs message backfills from the shared ISO 8583 map', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					response_status: 'E',
					response_code: '51',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toMatch(/Insufficient funds/);
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('authentication decline is classified with step 3DS', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					response_status: 'D',
					response_code: 'T0',
					response_message: 'Unable to authenticate the cardholder',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_step).toBe('3DS');
			expect(res.data.failure_message).toBe('Unable to authenticate the cardholder');
		});

		it('voided (V) maps to CANCELLED and still carries failure_* fields', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					response_status: 'V',
					response_code: '200',
					response_message: 'Transaction voided',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELLED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Transaction voided');
		});

		it('authorised/captured (A/100) carries no failure_* fields', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					response_status: 'A',
					response_code: '100',
					response_message: 'Approved',
					transaction_id: 'PT-TXN-OK',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
		});
	});

	describe('createOrder failure classification', () => {
		it('missing tran_ref persists an ACQUIRER failure_reason with step CREATE_ORDER', async () => {
			axios.post.mockResolvedValueOnce({ data: { code: 4025, message: 'Invalid currency' } });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '4025',
						message: 'Invalid currency',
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

		it('HTTP error carrying a payment_result persists an ACQUIRER failure_reason', async () => {
			const err = new Error('Request failed with status code 400');
			err.isAxiosError = true;
			err.response = {
				status: 400,
				data: {
					payment_result: {
						response_status: 'D',
						response_code: '54',
						response_message: 'Expired card',
					},
				},
			};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '54',
						message: 'Expired card',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});

		it('success path does not write a failure_reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: { tran_ref: 'TST-NEW-1', redirect_url: 'https://secure.paytabs.com/payment/page/TST-NEW-1' },
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(true);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ acquirer_transaction_id: 'TST-NEW-1', temp_order_id: 'TST-NEW-1' }
			);
			expect(Order.updateOne).toHaveBeenCalledTimes(1);
		});
	});

	describe('webhook failure classification', () => {
		const declinedHook = {
			tran_ref: 'TST-REF-1',
			cart_id: 'TXN-PT-001',
			cart_currency: 'AED',
			cart_amount: '150.50',
			payment_result: {
				response_status: 'D',
				response_code: '51',
				response_message: 'Insufficient funds',
				transaction_id: 'PT-TXN-9',
			},
			payment_info: { card_scheme: 'Visa', payment_method: 'CreditCard' },
		};

		it('declined webhook persists failure_reason in the $set and returns flat failure_* fields', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-PT-1', amount: 150.5, curr_code: 'AED' });

			const res = await client.webhook(declinedHook);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ $or: [{ trans_id: 'TXN-PT-001' }, { acquirer_transaction_id: 'TST-REF-1' }] },
				{
					$set: expect.objectContaining({
						status: 'FAILED',
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							code: '51',
							message: 'Insufficient funds',
							step: 'AUTHORIZATION',
						}),
					}),
				},
				{ new: true, lean: true }
			);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('FAILED');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('51');
			expect(res.failure_message).toBe('Insufficient funds');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('successful webhook does not add failure_reason to the update', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-PT-1' });

			const res = await client.webhook({
				...declinedHook,
				payment_result: {
					response_status: 'A',
					response_code: '100',
					response_message: 'Approved',
					transaction_id: 'PT-TXN-OK',
				},
			});

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				expect.any(Object),
				{ $set: { status: 'CAPTURED' } },
				{ new: true, lean: true }
			);
			expect(res.success).toBe(true);
			expect(res.failure_source).toBeUndefined();
		});
	});
});
