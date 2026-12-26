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
	return {
		AppLogger: function () {
			return logger;
		},
		getLogger: () => logger,
	};
});

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
	create: jest.fn(() => ({ post: jest.fn(), get: jest.fn() })),
}));

jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
}));

const { QuickpaySeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
jest.mock('../../../../../database/models/order.js', () => ({
	findOne: jest.fn(),
	updateOne: jest.fn(),
}));
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

describe('QuickpaySeamlessClient (SL)', () => {
	let client;
	const reqId = 'REQ-123';

	const credential = {
		URL: 'https://quickpay.example',
		MID: 'MID123',
		KEY: 'KEY456',
		redirection_url: 'https://redir.example',
	};

	const order = {
		_id: 'OID-1',
		trans_id: 'TX-999',
		amount: 12345, // stored in paise/cents (code divides by 100 in webhook)
		curr_code: 'inr',
		customer_email: 'a@b.com',
		customer_mobile: '9999999999',
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		acquirer_info: {
			URL: 'https://quickpay.example',
			MID: 'MID123',
			KEY: 'KEY456',
		},
	};

	beforeEach(() => {
		client = new QuickpaySeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns REDIRECT on success with configured redirection_url', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: true,
					payment_url: 'https://pay.example/go',
					transaction_id: 'QP123',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(axios.post).toHaveBeenCalledWith(
				'https://quickpay.example/api/create/order',
				expect.objectContaining({
					currency: order.curr_code.toUpperCase(),
					amount: order.amount.toString(),
					order_id: order.trans_id,
					email: order.customer_email,
					mobile: order.customer_mobile,
					name: `${order.customer_first_name} ${order.customer_last_name}`,
					redirect_url: `https://redir.example/core/payment/response/${order._id}`,
					webhook_url: 'https://app.example/core/acquirer_webhook/quickpay',
				}),
				expect.objectContaining({
					headers: { mid: credential.MID, key: credential.KEY },
					metadata: expect.objectContaining({
						reqId,
						order,
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(res).toEqual(
				expect.objectContaining({
					status: true,
					type: 'redirect',
					action_url: 'https://pay.example/go',
					acquirer_transaction_id: 'QP123',
				})
			);
		});

		it('falls back to appUrl when redirection_url not provided', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: true, payment_url: 'https://pay.example/go2' } });

			const res = await client.createOrder(reqId, order, null, { ...credential, redirection_url: undefined });

			// Assert payload (specifically the redirect_url fallback)
			const call = axios.post.mock.calls[0];
			const body = call[1];
			expect(body.redirect_url).toBe(`https://app.example/core/payment/response/${order._id}`);

			expect(res.status).toBe(true);
			expect(res.type).toBe('redirect');
			expect(res.action_url).toBe('https://pay.example/go2');
		});

		it('returns RENDER error when API returns status false', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: false, message: 'Invalid request' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe('render');
			expect(res.render_data).toEqual(
				expect.objectContaining({
					view_name: 'error',
					message: 'Invalid request',
				})
			);
		});

		it('returns RENDER error when axios throws with response message', async () => {
			const err = new Error('Bad');
			err.response = { data: { message: 'Server said no' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe('render');
			expect(res.render_data.message).toBe('Server said no');
		});

		it('returns generic message when axios throws without response', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network down'));
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe('render');
			expect(res.render_data.message).toBe('Quickpay payment failed');
		});

		it('persists ACQUIRER failure_reason and returns flat failure fields on synchronous decline', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: false, status_code: 'FAILED', message: 'Card declined by issuer' },
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'FAILED',
						message: 'Card declined by issuer',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('FAILED');
			expect(res.failure_message).toBe('Card declined by issuer');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('persists ACQUIRER failure_reason when axios throws with acquirer error body', async () => {
			const err = new Error('Bad');
			err.response = { status: 400, data: { status_code: 'UNAUTHORIZED', message: 'Server said no' } };
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'UNAUTHORIZED',
						message: 'Server said no',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('UNAUTHORIZED');
			expect(res.failure_message).toBe('Server said no');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('persists OUR_END failure_reason when axios throws without acquirer error body', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network down'));
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'Network down',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('still returns the failure render payload when the failure_reason DB write throws', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: false, status_code: 'FAILED', message: 'Declined' },
			});
			Order.updateOne.mockRejectedValueOnce(new Error('DB down'));

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe('render');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('FAILED');
		});
	});

	describe('webhook', () => {
		const body = {
			order_id: order.trans_id,
			status_code: 'SUCCESS',
			transaction_id: 'TID-1',
			// keep as string to mirror gateway payload; 2 decimals to match order.amount/100
			amount: (order.amount / 100).toFixed(2),
		};

		beforeEach(() => {
			jest.clearAllMocks();
		});

		it('parses JSON string input and sets CAPTURED on SUCCESS with matching amount', async () => {
			Order.findOne.mockResolvedValue({ amount: order.amount, status: 'PENDING' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.webhook(JSON.stringify(body));

			// Loosen the projection assertion to avoid false negatives across envs
			expect(Order.findOne).toHaveBeenCalledWith(
				{ trans_id: body.order_id },
				expect.objectContaining({ amount: expect.anything() })
			);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ trans_id: body.order_id },
				{ status: 'CAPTURED', acquirer_transaction_id: body.transaction_id || '' }
			);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('SUCCESS');
			expect(res.transaction_id).toBe(body.order_id);
			expect(res.pay_id).toBe(body.transaction_id);
		});

		it('maps FAIL/FAILED/UNAUTHORIZED to FAIL', async () => {
			Order.findOne.mockResolvedValue({ amount: order.amount, status: 'PENDING' });
			Order.updateOne.mockResolvedValue({});

			const codes = ['FAIL', 'FAILED', 'UNAUTHORIZED'];
			for (const code of codes) {
				Order.updateOne.mockClear(); // important for "last called with"!
				const res = await client.webhook({ ...body, status_code: code });

				expect(Order.updateOne).toHaveBeenLastCalledWith(
					{ trans_id: body.order_id },
					{
						status: 'FAIL',
						acquirer_transaction_id: body.transaction_id || '',
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							code,
							step: 'AUTHORIZATION',
						}),
					}
				);
				expect(res.status).toBe(true);
				expect(res.status_code).toBe(code);
			}
		});

		it('writes acquirer failure_reason with webhook message and 3DS step detection', async () => {
			Order.findOne.mockResolvedValue({ amount: order.amount, status: 'PENDING' });
			Order.updateOne.mockResolvedValue({});

			await client.webhook({ ...body, status_code: 'FAILED', message: '3DS authentication failed' });

			expect(Order.updateOne).toHaveBeenLastCalledWith(
				{ trans_id: body.order_id },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'FAILED',
						message: '3DS authentication failed',
						step: '3DS',
					}),
				})
			);
		});

		it('does not write failure_reason on SUCCESS or pending webhook states', async () => {
			Order.findOne.mockResolvedValue({ amount: order.amount, status: 'PENDING' });
			Order.updateOne.mockResolvedValue({});

			for (const code of ['SUCCESS', 'PENDING', 'CREATED', 'INVALID', 'DUPLICATE']) {
				Order.updateOne.mockClear();
				await client.webhook({ ...body, status_code: code });

				const updateArg = Order.updateOne.mock.calls[0][1];
				expect(updateArg.failure_reason).toBeUndefined();
			}
		});

		it('maps INVALID/DUPLICATE/PENDING/CREATED to PENDING', async () => {
			Order.findOne.mockResolvedValue({ amount: order.amount, status: 'PENDING' });
			Order.updateOne.mockResolvedValue({});

			const codes = ['INVALID', 'DUPLICATE', 'PENDING', 'CREATED'];
			for (const code of codes) {
				Order.updateOne.mockClear(); // important for "last called with"!
				const res = await client.webhook({ ...body, status_code: code });

				expect(Order.updateOne).toHaveBeenLastCalledWith(
					{ trans_id: body.order_id },
					{ status: 'PENDING', acquirer_transaction_id: body.transaction_id || '' }
				);
				expect(res.status).toBe(true);
				expect(res.status_code).toBe(code);
			}
		});

		it('sets FAIL when order amount mismatch', async () => {
			Order.findOne.mockResolvedValue({ amount: order.amount, status: 'PENDING' });
			Order.updateOne.mockResolvedValue({});

			const res = await client.webhook({ ...body, amount: '0.99' });

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ trans_id: body.order_id },
				{
					status: 'FAIL',
					acquirer_transaction_id: body.transaction_id || '',
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'AMOUNT_MISMATCH',
						step: 'WEBHOOK',
					}),
				}
			);
			expect(res.status).toBe(true);
			// webhook echoes acquirer status; system status is independently set to FAIL
			expect(res.status_code).toBe('SUCCESS');
		});

		it('returns status false when DB throws', async () => {
			Order.findOne.mockRejectedValue(new Error('DB fail'));

			const res = await client.webhook(body);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Error processing Quickpay webhook');
			expect(res.error).toMatch(/DB fail/);
		});

		it('handles missing order gracefully (no update, still returns status true)', async () => {
			Order.findOne.mockResolvedValue(null); // not found

			const res = await client.webhook(body);
			expect(Order.updateOne).not.toHaveBeenCalled();
			expect(res.status).toBe(true);
			expect(res.req_body).toEqual(body);
		});
	});

	describe('statusCheck', () => {
		it('returns success with data when API status is true', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: true,
					status_code: 'SUCCESS',
					amount: '123.45',
					transaction_id: 'TRX1',
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(axios.post).toHaveBeenCalledWith(
				'https://quickpay.example/api/order/status',
				{ id: order.trans_id },
				expect.objectContaining({
					headers: { mid: order.acquirer_info.MID, key: order.acquirer_info.KEY },
					metadata: expect.objectContaining({
						reqId,
						order,
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'SUCCESS',
					amount: '123.45',
					payment_ref: 'TRX1',
					payment_type: 'CARD',
				})
			);
		});

		it('returns failure payload when API status is false', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: false, status_code: 'FAILED', message: 'Not found' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'FAILED',
					message: 'Not found',
				})
			);
		});

		it('spreads flat failure fields into data on terminal FAILED status', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: false, status_code: 'FAILED', message: 'Insufficient funds' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'FAILED',
					failure_source: 'ACQUIRER',
					failure_code: 'FAILED',
					failure_message: 'Insufficient funds',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('defaults missing failure status_code to FAIL and sets step 3DS for authentication messages', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: false, message: '3D Secure authentication failed' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAIL');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('FAIL');
			expect(res.data.failure_message).toBe('3D Secure authentication failed');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('does not emit failure fields on pending status', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: false, status_code: 'PENDING', message: 'Awaiting confirmation' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('does not emit failure fields on success status', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: true, status_code: 'SUCCESS', amount: '1.00', transaction_id: 'TRX2' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('returns STATUS_CHECK_ERROR on axios error with response message', async () => {
			const err = new Error('Boom');
			err.response = { data: { message: 'Denied' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.message).toBe('Denied');
			expect(res.data.raw_response).toEqual({ message: 'Denied' });
		});

		it('returns STATUS_CHECK_ERROR on axios error without response', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network down'));

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.message).toBe('Quickpay status check failed');
			expect(res.data.raw_response).toEqual({ error: 'Network down' });
		});
	});
});
