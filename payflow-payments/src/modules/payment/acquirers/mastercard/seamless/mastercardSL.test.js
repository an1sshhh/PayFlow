jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
	put: jest.fn(),
}));

jest.mock('../../../../../config.js', () => ({
	location: 'https://merchant.example',
	appUrl: 'https://merchant.example',
}));

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn().mockResolvedValue({}),
}));

// Mock the nonseamless client used by checkstatusTransaction
jest.mock('../nonseamless/index', () => {
	return {
		MastercardNonSeamlessClient: jest.fn().mockImplementation(() => ({
			statusCheck: jest.fn().mockResolvedValue({ success: true, status_code: 'SUCCESS' }),
		})),
	};
});

// --- Imports after mocks ---
const { MastercardSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

describe('MastercardSeamlessClient (SL)', () => {
	let client;
	const reqId = 'REQ-MC-1';

	const credential = {
		MID: 'MID123',
		PASSWORD: 'PASS',
		ORDER_URL: 'https://mc.example.com/checkout',
		STATUS_URL: 'https://mc.example.com/api/rest/version/66',
		URL: 'https://mc.example.com/',
		NAME: 'Mastercard',
		THREE_DS: 'YES',
	};

	const order = {
		_id: 'OID1',
		trans_id: 'TX123',
		amount: 250.75,
		curr_code: 'inr',
		payment_method_details: {
			card_details: {
				card_number: '4111111111111111',
				exp_date: '08/29',
				card_cvv: '123',
				card_holder_name: 'JOHN DOE',
			},
		},
	};

	beforeEach(() => {
		client = new MastercardSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------------- createOrder ----------------
	describe('createOrder', () => {
		it('initiates checkout, tokenizes card, pays, and returns REDIRECT to success URL', async () => {
			// Step 1: INITIATE_CHECKOUT
			axios.post
				.mockResolvedValueOnce({
					data: 'session.id=SID123&foo=bar', // parseOrder expects k=v pairs
				})
				// Step 2: tokenization
				.mockResolvedValueOnce({
					data: { response: { result: 'SUCCESS' }, token: 'tok-abc' },
				});

			// Step 3: PAY
			axios.put.mockResolvedValueOnce({ data: { result: 'SUCCESS' } });

			const res = await client.createOrder(reqId, order, {}, credential);

			// Verify first POST to ORDER_URL with form-encoded data
			expect(axios.post).toHaveBeenNthCalledWith(
				1,
				credential.ORDER_URL,
				expect.any(String),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					metadata: expect.objectContaining({
						reqId,
						name: expect.any(String),
						type: expect.any(String),
					}),
				})
			);

			// Verify tokenization POST
			expect(axios.post).toHaveBeenNthCalledWith(
				2,
				`${credential.STATUS_URL}/merchant/${credential.MID}/token`,
				expect.objectContaining({
					sourceOfFunds: expect.objectContaining({
						type: 'CARD',
						provided: expect.any(Object),
					}),
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: expect.stringContaining('Basic '),
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						steps: expect.any(String),
					}),
				})
			);

			// Verify PAY call
			expect(axios.put).toHaveBeenCalledWith(
				`${credential.STATUS_URL}/merchant/${credential.MID}/order/${order.trans_id}/transaction/${order.trans_id}`,
				expect.objectContaining({
					apiOperation: 'PAY',
					session: { id: 'SID123' },
					sourceOfFunds: expect.any(Object),
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: expect.stringContaining('Basic '),
						'Content-Type': 'application/json',
					}),
				})
			);

			expect(res).toEqual({
				status: true,
				type: viewTypes.REDIRECT,
				action_url: `https://merchant.example/core/payment/response/${order._id}`,
			});
		});

		it('returns RENDER error when tokenization fails', async () => {
			axios.post
				.mockResolvedValueOnce({ data: 'session.id=SID999' }) // checkout ok
				.mockResolvedValueOnce({ data: { response: { result: 'FAILURE' } } }); // tokenization fails

			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res).toEqual({
				success: false,
				message: 'Card tokenization failed',
				failure_source: 'ACQUIRER',
				failure_code: 'TOKENIZATION_FAILED',
				failure_message: 'Card tokenization failed',
				failure_action: null,
				failure_step: 'CREATE_ORDER',
				render_type: viewTypes.RENDER,
				render_data: expect.objectContaining({
					view_name: 'error',
					errormsg: 'Card Tokenization Failed',
				}),
			});
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'TOKENIZATION_FAILED',
						message: 'Card tokenization failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists an ACQUIRER failure_reason on a synchronous PAY decline and still redirects to retry', async () => {
			axios.post
				.mockResolvedValueOnce({ data: 'session.id=SID123' }) // checkout ok
				.mockResolvedValueOnce({ data: { response: { result: 'SUCCESS' }, token: 'tok-abc' } }); // tokenization ok
			axios.put.mockResolvedValueOnce({
				data: { result: 'FAILURE', response: { gatewayCode: 'DECLINED', acquirerCode: '51' } },
			});

			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.REDIRECT,
				action_url: `https://merchant.example/core/payment/retry/${order._id}`,
			});
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'DECLINED',
						message: expect.stringMatching(/Insufficient funds/i),
						step: 'AUTHORIZATION',
					}),
				}
			);
		});

		it('persists a 3DS failure_reason when the PAY decline is authentication-related', async () => {
			axios.post
				.mockResolvedValueOnce({ data: 'session.id=SID123' }) // checkout ok
				.mockResolvedValueOnce({ data: { response: { result: 'SUCCESS' }, token: 'tok-abc' } }); // tokenization ok
			axios.put.mockResolvedValueOnce({
				data: { result: 'FAILURE', response: { gatewayCode: 'AUTHENTICATION_FAILED' } },
			});

			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res.status).toBe(true);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'AUTHENTICATION_FAILED',
						step: '3DS',
					}),
				}
			);
		});

		it('does not write failure_reason on a successful PAY result', async () => {
			axios.post
				.mockResolvedValueOnce({ data: 'session.id=SID123' })
				.mockResolvedValueOnce({ data: { response: { result: 'SUCCESS' }, token: 'tok-abc' } });
			axios.put.mockResolvedValueOnce({ data: { result: 'SUCCESS' } });

			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res.status).toBe(true);
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('returns RENDER error on thrown error with API message', async () => {
			const err = new Error('boom');
			err.response = { data: { message: 'Oops' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.message).toBe('Oops');
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_message).toBe('Oops');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'Oops',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies an MPGS error body as ACQUIRER using error.cause/error.explanation', async () => {
			const err = new Error('Request failed with status code 400');
			err.response = {
				status: 400,
				data: { error: { cause: 'INVALID_REQUEST', explanation: 'Value order.id is already in use' } },
			};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('INVALID_REQUEST');
			expect(res.failure_message).toBe('Value order.id is already in use');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INVALID_REQUEST',
						message: 'Value order.id is already in use',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	// ---------------- checkstatusTransaction ----------------
	describe('checkstatusTransaction', () => {
		it('delegates to MastercardNonSeamlessClient.statusCheck', async () => {
			const merchantDetails = { STATUS_URL: 'x' };
			const out = await client.checkstatusTransaction(reqId, order, merchantDetails, {});
			expect(out).toEqual({ success: true, status_code: 'SUCCESS' });
		});
	});

	// ---------------- refund ----------------
	describe('refund', () => {
		it('returns success details when API includes order object', async () => {
			const refundData = {
				result: 'SUCCESS',
				order: { id: order.trans_id },
				transaction: { receipt: 'RCP-1' },
			};
			axios.put.mockResolvedValueOnce({ data: refundData });

			const res = await client.refund(
				reqId,
				{ ...order, acquirer_info: { MID: 'MID123', PASSWORD: 'PASS', URL: 'https://mc.example.com/' } },
				5000
			);

			expect(axios.put).toHaveBeenCalledWith(
				expect.stringMatching(/api\/rest\/version\/66\/merchant\/MID123\/order\/TX123\/transaction\/TX123\d{4}$/),
				expect.objectContaining({
					apiOperation: 'REFUND',
					transaction: { amount: 50, currency: 'INR' }, // 5000/100, uppercase currency
				}),
				expect.any(Object)
			);

			expect(res).toEqual({
				success: true,
				status_code: 'SUCCESS',
				payment_ref: 'RCP-1',
				payment_id: 'TX123',
				raw_response: refundData,
			});
		});

		it('returns failure when API body lacks order object', async () => {
			axios.put.mockResolvedValueOnce({ data: { error: 'no-order' } });
			const res = await client.refund(
				reqId,
				{ ...order, acquirer_info: { MID: 'MID123', PASSWORD: 'PASS', URL: 'https://mc.example.com/' } },
				5000
			);
			expect(res.success).toBe(false);
			expect(res.message).toEqual({ error: 'no-order' });
			expect(res.raw_response).toEqual({ error: 'no-order' });
		});

		it('returns failure on thrown error', async () => {
			const e = new Error('timeout');
			e.response = { data: { code: 'ETIMEDOUT' } };
			axios.put.mockRejectedValueOnce(e);

			const res = await client.refund(
				reqId,
				{ ...order, acquirer_info: { MID: 'MID123', PASSWORD: 'PASS', URL: 'https://mc.example.com/' } },
				1234
			);
			expect(res.success).toBe(false);
			expect(res.message).toBe('timeout');
			expect(res.raw_response).toEqual({ code: 'ETIMEDOUT' });
		});
	});
});
