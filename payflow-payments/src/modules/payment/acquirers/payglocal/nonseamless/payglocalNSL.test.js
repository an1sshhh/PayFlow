const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { PayglocalNonSeamlessClient } = require('./index.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');
jest.mock('../../../../../database/models/refundModel.js');
jest.mock('../utils/jwtHelper.js', () => ({
	generatePayglocalTokens: jest.fn(),
	generatePayglocalJWSOnly: jest.fn(),
	isJwtAuthEnabled: jest.fn(() => false),
	decodeGlToken: jest.fn(),
}));

describe('PayglocalNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PAYGLOCAL-1';

	const baseOrder = {
		_id: 'OID-PG-1',
		amount: 1500,
		curr_code: 'INR',
		trans_id: 'TXN-PG-001',
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		customer_email: 'ada@calc.example',
		customer_mobile: '9999999999',
		acquirer_transaction_id: 'gl_o-1',
		acquirer_status_url: 'https://api.payglocal.example/gl/v1/payments/gl_o-1/status?x-gl-token=tok',
	};

	const credential = {
		API_KEY: 'API-KEY-1',
		BASE_URL: 'https://api.payglocal.example',
	};

	const statusResponse = (txnData) => ({ data: { data: txnData } });

	beforeEach(() => {
		client = new PayglocalNonSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({});
	});

	describe('statusCheck failure classification', () => {
		it('FAILED status returns flat failure_* fields with the PayGlocal message', async () => {
			axios.get.mockResolvedValueOnce(
				statusResponse({
					status: 'FAILED',
					gid: 'gl_a-1',
					errorCode: 'GL-2001',
					message: 'Transaction declined by issuing bank',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('GL-2001');
			expect(res.data.failure_message).toBe('Transaction declined by issuing bank');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
			expect(res.data.failure_action).toBeNull();
		});

		it('CUSTOMER_CANCELLED is classified as USER', async () => {
			axios.get.mockResolvedValueOnce(statusResponse({ status: 'CUSTOMER_CANCELLED', gid: 'gl_a-2' }));

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('CUSTOMER_CANCELLED');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('AUTHENTICATION_FAILED is classified with step 3DS', async () => {
			axios.get.mockResolvedValueOnce(
				statusResponse({
					status: 'AUTHENTICATION_FAILED',
					gid: 'gl_a-3',
					detailedMessage: 'Cardholder authentication failed',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('3DS');
			expect(res.data.failure_message).toBe('Cardholder authentication failed');
		});

		it('SENT_FOR_CAPTURE carries no failure_* fields', async () => {
			axios.get.mockResolvedValueOnce(
				statusResponse({ status: 'SENT_FOR_CAPTURE', gid: 'gl_a-4', detailedMessage: 'Approved' })
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SENT_FOR_CAPTURE');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
		});

		it('pending INPROGRESS carries no failure_* fields', async () => {
			axios.get.mockResolvedValueOnce(statusResponse({ status: 'INPROGRESS', gid: 'gl_a-5' }));

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('INPROGRESS');
			expect(res.data.failure_source).toBeUndefined();
		});
	});

	describe('createOrder failure classification', () => {
		const orderWithoutStatusUrl = { ...baseOrder, acquirer_status_url: undefined };

		it('missing gid/redirectUrl persists an ACQUIRER failure_reason with step CREATE_ORDER', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'REQUEST_ERROR', message: 'Invalid request payload' } });

			const res = await client.createOrder(reqId, orderWithoutStatusUrl, {}, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('REQUEST_ERROR');
			expect(res.failure_message).toBe('Invalid request payload');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'REQUEST_ERROR',
						message: 'Invalid request payload',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});

		it('network error persists an OUR_END failure_reason with step CREATE_ORDER', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true;
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, orderWithoutStatusUrl, {}, credential);

			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_step).toBe('CREATE_ORDER');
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

		it('HTTP error carrying a PayGlocal error body persists an ACQUIRER failure_reason', async () => {
			const err = new Error('Request failed with status code 400');
			err.isAxiosError = true;
			err.response = {
				status: 400,
				data: { status: 'REQUEST_ERROR', errorCode: 'GL-400', message: 'Invalid card data' },
			};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, orderWithoutStatusUrl, {}, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('GL-400');
			expect(res.failure_message).toBe('Invalid card data');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'GL-400',
						message: 'Invalid card data',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});

		it('success path does not write a failure_reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					data: {
						gid: 'gl_o-9',
						redirectUrl: 'https://pay.payglocal.example/redirect/gl_o-9',
						statusUrl: 'https://api.payglocal.example/status/gl_o-9',
					},
				},
			});

			const res = await client.createOrder(reqId, orderWithoutStatusUrl, {}, credential);

			expect(res.success).toBe(true);
			expect(res.failure_source).toBeUndefined();
			expect(Order.updateOne).not.toHaveBeenCalled();
		});
	});

	describe('webhook failure classification', () => {
		it('FAILED webhook persists failure_reason in the $set and returns flat failure_* fields', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-PG-1', trans_id: 'TXN-PG-001' });

			const res = await client.webhook({
				gid: 'gl_a-9',
				merchantTxnId: 'TXN-PG-001',
				status: 'FAILED',
				errorCode: 'GL-05',
				message: 'Insufficient funds',
				amount: '15.00',
			});

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{
					$or: [{ acquirer_transaction_id: 'gl_a-9' }, { temp_order_id: 'gl_a-9' }, { trans_id: 'TXN-PG-001' }],
				},
				{
					$set: expect.objectContaining({
						status: 'FAILED',
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							code: 'GL-05',
							message: 'Insufficient funds',
							step: 'AUTHORIZATION',
						}),
					}),
				},
				{ new: true, lean: true }
			);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAILED');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('GL-05');
			expect(res.failure_message).toBe('Insufficient funds');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('successful webhook does not add failure_reason to the update', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-PG-1', trans_id: 'TXN-PG-001' });

			const res = await client.webhook({
				gid: 'gl_a-9',
				merchantTxnId: 'TXN-PG-001',
				status: 'SENT_FOR_CAPTURE',
				amount: '15.00',
			});

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				expect.any(Object),
				{ $set: { status: 'SENT_FOR_CAPTURE' } },
				{ new: true, lean: true }
			);
			expect(res.status).toBe(true);
			expect(res.failure_source).toBeUndefined();
		});
	});
});
