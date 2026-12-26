const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { decodeGlToken } = require('../utils/jwtHelper.js');
const { PayglocalSeamlessClient } = require('./index.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');
jest.mock('../../../../../database/models/refundModel.js');
jest.mock('../utils/jwtHelper.js', () => ({
	generatePayglocalV2JWS: jest.fn(),
	generatePayglocalJWSOnly: jest.fn(),
	isV2JwsEnabled: jest.fn(() => false),
	decodeGlToken: jest.fn(),
}));

describe('PayglocalSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PAYGLOCAL-SL-1';

	const baseOrder = {
		_id: 'OID-PGSL-1',
		amount: 150000,
		curr_code: 'INR',
		trans_id: 'TXN-PGSL-001',
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		customer_email: 'ada@calc.example',
		customer_mobile: '9999999999',
		acquirer_transaction_id: 'gl_o-1',
		payment_method_details: {
			card_details: {
				card_number: '4111 1111 1111 1111',
				exp_date: '12/28',
				card_cvv: '123',
				card_holder_name: 'Ada Lovelace',
			},
		},
	};

	const credential = {
		API_KEY: 'API-KEY-1',
		BASE_URL: 'https://api.payglocal.example',
	};

	beforeEach(() => {
		client = new PayglocalSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({});
	});

	describe('createOrder failure classification', () => {
		it('missing gid persists an ACQUIRER failure_reason with step CREATE_ORDER', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'REQUEST_ERROR', message: 'Invalid request payload' } });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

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

		it('synchronous decline (no redirect) persists an ACQUIRER failure_reason and returns flat fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: { data: { gid: 'gl_o-2', status: 'FAILED', message: 'Card declined by issuer' } },
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(res.orderCreated).toBe(true);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('FAILED');
			expect(res.failure_message).toBe('Card declined by issuer');
			expect(res.failure_step).toBe('AUTHORIZATION');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'FAILED',
						message: 'Card declined by issuer',
						step: 'AUTHORIZATION',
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

		it('frictionless capture success does not write a failure_reason', async () => {
			axios.post.mockResolvedValueOnce({ data: { data: { gid: 'gl_o-3', status: 'SENT_FOR_CAPTURE' } } });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(true);
			expect(res.failure_source).toBeUndefined();
			// Only the gid/statusUrl persistence update — no failure_reason write.
			expect(Order.updateOne).toHaveBeenCalledTimes(1);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ $set: { acquirer_transaction_id: 'gl_o-3', temp_order_id: 'gl_o-3' } }
			);
		});
	});

	describe('statusCheck failure classification', () => {
		it('CUSTOMER_CANCELLED from callback token is classified as USER', async () => {
			decodeGlToken.mockReturnValueOnce({ status: 'CUSTOMER_CANCELLED', 'x-gl-gid': 'gl_a-7' });
			const order = { ...baseOrder, callbackdata: { 'x-gl-token': 'tok' } };

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CUSTOMER_CANCELLED');
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('CUSTOMER_CANCELLED');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('AUTHENTICATION_FAILED from stored status URL is classified with step 3DS', async () => {
			axios.get.mockResolvedValueOnce({
				data: { data: { status: 'AUTHENTICATION_FAILED', gid: 'gl_a-8', detailedMessage: 'Cardholder authentication failed' } },
			});
			const order = {
				...baseOrder,
				payment_method_details: {
					...baseOrder.payment_method_details,
					status_url: 'https://api.payglocal.example/status?x-gl-token=tok',
				},
			};

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('3DS');
			expect(res.data.failure_message).toBe('Cardholder authentication failed');
		});

		it('SENT_FOR_CAPTURE from callback token carries no failure_* fields', async () => {
			decodeGlToken.mockReturnValueOnce({ status: 'SENT_FOR_CAPTURE', 'x-gl-gid': 'gl_a-9' });
			const order = { ...baseOrder, callbackdata: { 'x-gl-token': 'tok' } };

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('pending INPROGRESS carries no failure_* fields', async () => {
			axios.get.mockResolvedValueOnce({ data: { data: { status: 'INPROGRESS', gid: 'gl_a-10' } } });
			const order = {
				...baseOrder,
				payment_method_details: {
					...baseOrder.payment_method_details,
					status_url: 'https://api.payglocal.example/status?x-gl-token=tok',
				},
			};

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('INPROGRESS');
			expect(res.data.failure_source).toBeUndefined();
		});
	});

	describe('webhook failure classification', () => {
		it('ISSUER_DECLINE webhook persists failure_reason in the $set and returns flat failure_* fields', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-PGSL-1', trans_id: 'TXN-PGSL-001' });

			const res = await client.webhook({
				data: {
					gid: 'gl_a-11',
					merchantTxnId: 'TXN-PGSL-001',
					status: 'ISSUER_DECLINE',
					message: 'Declined by issuer',
					amount: '1500.00',
				},
			});

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{
					$or: [{ acquirer_transaction_id: 'gl_a-11' }, { temp_order_id: 'gl_a-11' }, { trans_id: 'TXN-PGSL-001' }],
				},
				{
					$set: expect.objectContaining({
						status: 'FAIL',
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							code: 'ISSUER_DECLINE',
							message: 'Declined by issuer',
							step: 'AUTHORIZATION',
						}),
					}),
				},
				{ new: true, lean: true }
			);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('ISSUER_DECLINE');
			expect(res.failure_message).toBe('Declined by issuer');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('ABANDONED webhook is classified as USER', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-PGSL-1', trans_id: 'TXN-PGSL-001' });

			const res = await client.webhook({
				data: { gid: 'gl_a-12', merchantTxnId: 'TXN-PGSL-001', status: 'ABANDONED' },
			});

			expect(res.status).toBe(true);
			expect(res.failure_source).toBe('USER');
			expect(res.failure_code).toBe('ABANDONED');
		});

		it('successful webhook does not add failure_reason to the update', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-PGSL-1', trans_id: 'TXN-PGSL-001' });

			const res = await client.webhook({
				data: { gid: 'gl_a-13', merchantTxnId: 'TXN-PGSL-001', status: 'SENT_FOR_CAPTURE', amount: '1500.00' },
			});

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				expect.any(Object),
				{ $set: { status: 'CAPTURED' } },
				{ new: true, lean: true }
			);
			expect(res.status).toBe(true);
			expect(res.failure_source).toBeUndefined();
		});
	});
});
