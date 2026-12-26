jest.mock('../../../../../shared/loggers/AppLogger.js', () => {
	// No-op logger instance
	return function AppLogger() {
		return {
			info: jest.fn(),
			error: jest.fn(),
			warn: jest.fn(),
			debug: jest.fn(),
			child: jest.fn(function () {
				return this;
			}),
		};
	};
});

jest.mock('../../../../../shared/utils/logger.js', () => {
	const logger = {
		info: jest.fn(),
		error: jest.fn(),
		warn: jest.fn(),
		debug: jest.fn(),
		child: jest.fn(function () {
			return this;
		}),
	};
	return {
		AppLogger: function () {
			return logger;
		},
		getLogger: () => logger,
	};
});

// --- Mock axios wrapper used by the client ---
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
}));

// --- Stable appUrl for deterministic assertions ---
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
}));

// --- Mock the orders model so failure_reason writes can be asserted ---
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn().mockResolvedValue({}),
}));

const { TelrSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');

describe('TelrSeamlessClient (SL)', () => {
	let client;

	const credential = {
		URL: 'https://secure.telr.com/gateway/order.json',
		STORE_ID: 'STORE123',
		AUTH_KEY: 'AUTH456',
		TEST: 1,
	};

	const order = {
		_id: 'OID-777',
		amount: 123.45,
		curr_code: 'INR',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@b.com',
		customer_mobile: '9999999999',
		payment_method_details: {
			// token is hardcoded in implementation; sdk card details not used here
		},
		billing_details: {
			email: 'a@b.com',
			phone: '9999999999',
			address: {
				line1: 'L1',
				line2: 'L2',
				city: 'Mumbai',
				state: 'MH',
				postal_code: '400000',
				country: 'IN',
			},
		},
	};

	beforeEach(() => {
		client = new TelrSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns REDIRECT with trimmed ref+url on success', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: true,
					order: {
						ref: '  REF-123  ',
						url: '  https://telr.example/redirect  ',
					},
				},
			});

			const res = await client.createOrder('REQ1', order, null, credential);

			// API called with correct URL and headers
			expect(axios.post).toHaveBeenCalledWith(
				credential.URL,
				expect.objectContaining({
					ivp_method: 'create',
					ivp_store: credential.STORE_ID,
					ivp_authkey: credential.AUTH_KEY,
					ivp_test: credential.TEST,
					ivp_amount: order.amount,
					ivp_currency: order.curr_code,
					bill_fname: order.customer_first_name,
					bill_sname: order.customer_last_name,
					bill_email: order.billing_details.email,
					bill_tel: order.billing_details.phone,
					bill_addr1: order.billing_details.address.line1,
					bill_city: order.billing_details.address.city,
					bill_country: order.billing_details.address.country,
					return_auth: `https://app.example/core/payment/response/${order._id}`,
					return_can: `https://app.example/core/payment/response/${order._id}`,
					return_decl: `https://app.example/core/payment/response/${order._id}`,
					ivp_paymethod: 'card',
				}),
				expect.objectContaining({
					headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
					metadata: expect.objectContaining({
						reqId: 'REQ1',
						name: expect.any(String),
						type: expect.any(String),
						steps: expect.any(String),
					}),
				})
			);

			expect(res).toEqual({
				status: true,
				type: 'redirect',
				acquirer_transaction_id: 'REF-123',
				action_url: 'https://telr.example/redirect',
			});
		});

		it('returns RENDER error when API returns malformed order payload', async () => {
			// Missing url/ref
			axios.post.mockResolvedValueOnce({
				data: { status: true, order: { ref: null, url: '' } },
			});

			const res = await client.createOrder('REQ2', order, null, credential);

			expect(res).toEqual(
				expect.objectContaining({
					status: false,
					type: 'render',
					render_data: expect.objectContaining({
						view_name: 'error',
						message: 'Error Occurred in processing transaction',
					}),
				})
			);
		});

		it('returns RENDER error when axios throws', async () => {
			axios.post.mockRejectedValueOnce(new Error('network down'));

			const res = await client.createOrder('REQ3', order, null, credential);

			expect(res).toEqual(
				expect.objectContaining({
					status: false,
					type: 'render',
					render_data: expect.objectContaining({
						view_name: 'error',
						message: 'Telr payment failed',
					}),
				})
			);
		});

		it('returns RENDER error when outer block throws (e.g., missing billing_details)', async () => {
			const badOrder = { ...order, billing_details: null }; // will throw when building request body
			const res = await client.createOrder('REQ4', badOrder, null, credential);

			expect(res).toEqual(
				expect.objectContaining({
					status: false,
					type: 'render',
					render_data: expect.objectContaining({
						view_name: 'error',
						message: 'Telr payment initialization failed',
					}),
				})
			);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('createOrder failure_reason classification', () => {
		it('persists ACQUIRER failure_reason when Telr answers with an error body and no order ref/url', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: false,
					error: { message: 'E04:Invalid store ID', note: 'Check store details' },
				},
			});

			const res = await client.createOrder('REQ5', order, null, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: null,
						message: 'E04:Invalid store ID',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason when the response is malformed with no error body', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: true, order: { ref: null, url: '' } },
			});

			const res = await client.createOrder('REQ6', order, null, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: null,
						message: 'Error Occurred in processing transaction',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on a network error (no acquirer response)', async () => {
			axios.post.mockRejectedValueOnce(new Error('network down'));

			await client.createOrder('REQ7', order, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'network down',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists ACQUIRER failure_reason when a Telr HTTP error carries an error body', async () => {
			const httpErr = new Error('Request failed with status code 400');
			httpErr.isAxiosError = true;
			httpErr.response = { status: 400, data: { error: { message: 'E12:Invalid amount' } } };
			axios.post.mockRejectedValueOnce(httpErr);

			await client.createOrder('REQ8', order, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '400',
						message: 'E12:Invalid amount',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason when the outer block throws', async () => {
			const badOrder = { ...order, billing_details: null };

			await client.createOrder('REQ9', badOrder, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: badOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('still returns the error render when the failure_reason DB write itself fails', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: false, error: { message: 'E04:Invalid store ID' } },
			});
			Order.updateOne.mockRejectedValueOnce(new Error('db down'));

			const res = await client.createOrder('REQ10', order, null, credential);

			expect(res).toEqual(
				expect.objectContaining({
					status: false,
					type: 'render',
					render_data: expect.objectContaining({ view_name: 'error' }),
				})
			);
		});
	});
});
