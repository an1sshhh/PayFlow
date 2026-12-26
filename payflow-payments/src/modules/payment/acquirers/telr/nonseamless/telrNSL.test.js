jest.mock('../../../../../shared/loggers/AppLogger.js', () => {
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
	return { AppLogger: () => logger, getLogger: () => logger };
});

// 2) Mock the axios wrapper AS AN OBJECT with .post/.get being jest.fn()
jest.mock('../../../../../shared/axios/axiosLogger.js', () => {
	const post = jest.fn();
	const get = jest.fn();
	const create = jest.fn(() => ({ post: jest.fn(), get: jest.fn() }));
	return { post, get, create };
});

// 3) Stable appUrl for deterministic assertions (if needed)
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://app.example' }));

// 4) Mock the Order model so direct failure_reason writes can be asserted
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));

// Now safe to import SUT and other mocked modules
const { TelrNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

describe('TelrNonSeamlessClient', () => {
	let client;

	const credential = {
		MID: 'MID123',
		PASSWORD: 'pw456',
		ORDER_URL: 'https://api.telr.example/orders',
		PAYMENT_URL: 'https://pay.telr.example/checkout',
	};

	const merchantInfo = {
		services: {
			banks: {
				methods: {
					HDFC: { mopcode: 'HDFC-NB' },
				},
			},
		},
	};

	const baseOrder = {
		_id: 'OID-1',
		trans_id: 'TXN-9',
		amount: 12.34,
		curr_code: 'inr',
		desc: 'Test purchase',
		merchant: { name: 'My Shop' },
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		customer_mobile: '9999999999',
		customer_email: 'ada@example.com',
		payment_method_details: {},
	};

	beforeEach(() => {
		client = new TelrNonSeamlessClient();
		jest.clearAllMocks();
	});

	test('creates Telr order with correct auth & payload; WL/other returns POST_FORM', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'WL' } };
		axios.post.mockResolvedValueOnce({ data: { id: 'ord_123' } });

		const res = await client.createOrder('REQ1', order, merchantInfo, credential);

		const authHeader = 'Basic ' + Buffer.from(`${credential.MID}:${credential.PASSWORD}`).toString('base64');
		expect(axios.post).toHaveBeenCalledWith(
			credential.ORDER_URL,
			expect.objectContaining({
				amount: Math.round(order.amount * 100),
				currency: order.curr_code.toUpperCase(),
				receipt: order.trans_id,
				notes: { description: order.desc },
			}),
			expect.objectContaining({
				headers: { Authorization: authHeader },
				metadata: expect.any(Object),
			})
		);

		expect(res.success).toBe(true);
		expect(res.render_type).toBe(viewTypes.RENDER);
		expect(res.render_data.view_name).toBe('post_form');
		expect(res.render_data.type).toBe('POST_FORM');
		expect(res.render_data.action_url).toBe(credential.PAYMENT_URL);

		expect(res.render_data.form).toEqual(
			expect.objectContaining({
				key_id: credential.MID,
				amount: Math.round(order.amount * 100),
				order_id: 'ord_123',
				name: order.merchant.name,
				description: order.desc,
				'prefill[name]': order.customer_first_name + order.customer_last_name,
				'prefill[contact]': order.customer_mobile,
				'prefill[email]': order.customer_email,
				callback_url: `https://app.example/core/payment/response/${order._id}`,
				cancel_url: `https://app.example/core/payment/response/${order._id}`,
				method: 'wallet',
			})
		);
	});

	test('UPI path calls upi_vpa and upi_init, returns wait page', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
		axios.post.mockResolvedValueOnce({ data: { id: 'ord_upi' } });

		const upiVpaSpy = jest.spyOn(client, 'upi_vpa').mockResolvedValue(undefined);
		const upiInitSpy = jest.spyOn(client, 'upi_init').mockResolvedValue(undefined);

		const res = await client.createOrder('REQ2', order, merchantInfo, credential);

		expect(upiVpaSpy).toHaveBeenCalledWith(order, credential);
		expect(upiInitSpy).toHaveBeenCalledWith(
			order,
			expect.objectContaining({
				key_id: credential.MID,
				amount: Math.round(order.amount * 100),
				order_id: 'ord_upi',
				method: 'upi',
			}),
			'https://app.example'
		);

		expect(res.success).toBe(true);
		expect(res.render_type).toBe(viewTypes.RENDER);
		expect(res.render_data.view_name).toBe('wait_page');
		expect(res.render_data.type).toBe('WAIT_PAGE');
	});

	test('NETBANKING path calls netbanking with MOP_TYPE and returns its result', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'NETBANKING', bank_code: 'HDFC' } };
		axios.post.mockResolvedValueOnce({ data: { id: 'ord_nb' } });

		const nbResult = { success: true, render_type: viewTypes.RENDER, render_data: { view_name: 'nb' } };
		const nbSpy = jest.spyOn(client, 'netbanking').mockResolvedValue(nbResult);

		const res = await client.createOrder('REQ3', order, merchantInfo, credential);

		expect(nbSpy).toHaveBeenCalledWith(
			order,
			expect.objectContaining({
				key_id: credential.MID,
				amount: Math.round(order.amount * 100),
				order_id: 'ord_nb',
				method: 'netbanking',
				MOP_TYPE: 'HDFC-NB',
				callback_url: `https://app.example/core/payment/response/${order._id}`,
				cancel_url: `https://app.example/core/payment/response/${order._id}`,
			}),
			'https://app.example'
		);
		expect(res).toBe(nbResult);
	});

	test('CARD path calls cardpayment and returns its result', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'CARD' } };
		axios.post.mockResolvedValueOnce({ data: { id: 'ord_card' } });

		const cardResult = { success: true, render_type: viewTypes.REDIRECT, render_data: { view_name: 'card' } };
		const cardSpy = jest.spyOn(client, 'cardpayment').mockResolvedValue(cardResult);

		const res = await client.createOrder('REQ4', order, merchantInfo, credential);

		expect(cardSpy).toHaveBeenCalledWith(
			order,
			expect.objectContaining({
				key_id: credential.MID,
				amount: Math.round(order.amount * 100),
				order_id: 'ord_card',
				method: 'card',
			}),
			'https://app.example'
		);
		expect(res).toBe(cardResult);
	});

	test('uses credential.redirection_url when provided', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'WL' } };
		const creds = { ...credential, redirection_url: 'https://merchant.example' };

		axios.post.mockResolvedValueOnce({ data: { id: 'ord_r' } });

		const res = await client.createOrder('REQ5', order, merchantInfo, creds);

		expect(res.render_data.form.callback_url).toBe(`https://merchant.example/core/payment/response/${order._id}`);
		expect(res.render_data.form.cancel_url).toBe(`https://merchant.example/core/payment/response/${order._id}`);
	});

	test('returns error render with acquirer_down on axios/network failure', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'WL' } };
		const err = new Error('Network down');
		err.isAxiosError = true; // axios error without response => acquirerDown
		axios.post.mockRejectedValueOnce(err);

		const res = await client.createOrder('REQ6', order, merchantInfo, credential);

		expect(res.success).toBe(false);
		expect(res.acquirer_down).toBe(true);
		expect(res.message).toBe('Network down');
		expect(res.render_type).toBe(viewTypes.RENDER);
		expect(res.render_data.view_name).toBe('error');
		expect(res.render_data.errormsg).toBe('Process Transaction Failed');
	});

	test('network failure return carries OUR_END failure_* fields', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'WL' } };
		const err = new Error('Network down');
		err.isAxiosError = true; // no response => our end / network
		axios.post.mockRejectedValueOnce(err);

		const res = await client.createOrder('REQ7', order, merchantInfo, credential);

		expect(res.success).toBe(false);
		expect(res.failure_source).toBe('OUR_END');
		expect(res.failure_code).toBeNull();
		expect(res.failure_message).toBe('Network down');
		expect(res.failure_step).toBe('CREATE_ORDER');
		expect(Order.updateOne).toHaveBeenCalledWith(
			{ _id: order._id },
			{
				failure_reason: expect.objectContaining({
					source: 'OUR_END',
					code: null,
					message: 'Network down',
					step: 'CREATE_ORDER',
				}),
			}
		);
	});

	test('acquirer error response carries ACQUIRER failure_* fields', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'WL' } };
		const err = new Error('Request failed with status code 400');
		err.isAxiosError = true;
		err.response = {
			status: 400,
			data: {
				message: 'Order creation failed',
				error: { code: 'BAD_REQUEST_ERROR', message: 'Amount is invalid' },
			},
		};
		axios.post.mockRejectedValueOnce(err);

		const res = await client.createOrder('REQ8', order, merchantInfo, credential);

		expect(res.success).toBe(false);
		expect(res.failure_source).toBe('ACQUIRER');
		expect(res.failure_code).toBe('BAD_REQUEST_ERROR');
		expect(res.failure_message).toBe('Amount is invalid');
		expect(res.failure_step).toBe('CREATE_ORDER');
		expect(Order.updateOne).toHaveBeenCalledWith(
			{ _id: order._id },
			{
				failure_reason: expect.objectContaining({
					source: 'ACQUIRER',
					code: 'BAD_REQUEST_ERROR',
					message: 'Amount is invalid',
					step: 'CREATE_ORDER',
				}),
			}
		);
	});
});
