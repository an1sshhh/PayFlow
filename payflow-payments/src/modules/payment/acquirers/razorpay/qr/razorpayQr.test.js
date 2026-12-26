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

jest.mock('../../../../../database/models/order.js', () => {
	return {
		updateOne: jest.fn(),
		findOne: jest.fn(),
		findOneAndUpdate: jest.fn(),
	};
});

jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
}));

// ==== now import the modules under test ====
const { RazorpayQRClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');

describe('RazorpayQRClient (QR)', () => {
	let client;

	const credential = {
		MID: 'rzp_test_key',
		PASSWORD: 'rzp_test_secret',
	};

	const order = {
		_id: 'OID-1',
		trans_id: 'TX-999',
		amount: 123.45,
		pg_cancel_url: 'https://merchant.example/cancel',
		success_url: 'https://merchant.example/success',
		fail_url: 'https://merchant.example/fail',
		acquirer_transaction_id: 'qr_ABC123', // used by statusCheck
	};

	const authHeaderBase64 = 'Basic ' + Buffer.from(`${credential.MID}:${credential.PASSWORD}`).toString('base64');

	beforeEach(() => {
		client = new RazorpayQRClient();
		jest.clearAllMocks();
	});

	// -----------------------------
	// createOrder
	// -----------------------------
	describe('createOrder', () => {
		it('creates QR successfully and returns RENDER payload with QR details', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'qr_123',
					image_url: 'https://rzp.io/i/qr_123.png',
				},
			});

			Order.updateOne.mockResolvedValueOnce({ acknowledged: true, modifiedCount: 1 });

			const res = await client.createOrder('REQ1', order, null, credential);

			// Ensure correct API call + headers + body
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.razorpay.com/v1/payments/qr_codes',
				expect.objectContaining({
					type: 'upi_qr',
					usage: 'single_use',
					fixed_amount: true,
					payment_amount: Math.round(order.amount * 100),
					description: order.trans_id,
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: authHeaderBase64,
						'Content-Type': 'application/json',
					}),
					// metadata is also sent but we don't need to assert exact content
				})
			);

			// Should persist acquirer_transaction_id = QR id
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'qr_123' });

			// Response shape
			expect(res).toEqual(
				expect.objectContaining({
					success: true,
					render_type: 'render',
					render_data: expect.objectContaining({
						view_name: 'post_form',
						isQRFlow: true,
						qrImageUrl: 'https://rzp.io/i/qr_123.png',
						qrId: 'qr_123',
						orderId: order._id.toString(),
						pg_cancel_url: order.pg_cancel_url,
						success_url: order.success_url,
						fail_url: order.fail_url,
					}),
				})
			);
		});

		it('returns failure if QR response is missing id/image_url', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'qr_only' } }); // no image_url

			const res = await client.createOrder('REQ2', order, null, credential);

			expect(res).toEqual(
				expect.objectContaining({
					success: false,
					message: 'Failed to create QR code',
					acquirer_down: false,
					failure_source: 'ACQUIRER',
					failure_message: 'Failed to create QR code',
					failure_step: 'CREATE_ORDER',
				})
			);
			// Persists failure_reason directly (no acquirer_transaction_id write)
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: 'Failed to create QR code',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('maps axios error response message and classifies as ACQUIRER', async () => {
			const err = new Error('Bad');
			err.isAxiosError = true;
			err.response = { data: { error: { code: 'BAD_REQUEST_ERROR', description: 'Razorpay says no' } } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder('REQ3', order, null, credential);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Razorpay says no');
			expect(res.acquirer_down).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('BAD_REQUEST_ERROR');
			expect(res.failure_message).toBe('Razorpay says no');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'BAD_REQUEST_ERROR',
						message: 'Razorpay says no',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('marks acquirer_down when network error (no response) and classifies as OUR_END', async () => {
			const err = new Error('Network');
			err.isAxiosError = true; // no response field -> network / down
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder('REQ4', order, null, credential);

			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.message).toBe('Network');
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBeNull();
			expect(res.failure_message).toBe('Network');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: null,
						message: 'Network',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	// -----------------------------
	// statusCheck
	// -----------------------------
	describe('statusCheck', () => {
		it('returns error when no QR id on the order', async () => {
			const res = await client.statusCheck('REQ5', { ...order, acquirer_transaction_id: '' }, credential);
			expect(res).toEqual({
				success: false,
				message: 'QR Code ID not found',
				acquirer_down: false,
			});
			expect(axios.get).not.toHaveBeenCalled();
		});

		it('returns success=true and updates order when first payment is captured', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					items: [
						{
							id: 'pay_123',
							status: 'captured',
							method: 'upi',
							vpa: 'test@upi',
						},
					],
				},
			});

			Order.updateOne.mockResolvedValueOnce({ acknowledged: true, modifiedCount: 1 });

			const res = await client.statusCheck('REQ6', order, credential);

			// Correct URL + Authorization header
			const expectedUrl = `https://api.razorpay.com/v1/payments/qr_codes/${order.acquirer_transaction_id}/payments?count=1&skip=0`;
			expect(axios.get).toHaveBeenCalledWith(
				expectedUrl,
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: authHeaderBase64,
					}),
				})
			);

			// Should mark CAPTURED with method details
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					status: 'CAPTURED',
					payment_method_details: {
						type: 'upi',
						upi: { vpa: 'test@upi' },
					},
				}
			);

			// Response shape: success true + redirect url
			expect(res).toEqual({
				success: true,
				data: {
					status: true,
					status_code: 'captured',
					url: `https://app.example/core/payment/response/${order._id}`,
				},
			});
		});

		it('returns success=false PENDING when no payments found', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					items: [],
				},
			});

			const res = await client.statusCheck('REQ7', order, credential);
			expect(res).toEqual({ success: false, data: { status: false, status_code: 'PENDING' } });
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('returns success=true but no update when first payment not captured', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					items: [
						{
							id: 'pay_234',
							status: 'authorized', // not captured yet
							method: 'upi',
							vpa: 'u@upi',
						},
					],
				},
			});

			const res = await client.statusCheck('REQ8', order, credential);

			// Should not update order status (since not captured)
			expect(Order.updateOne).not.toHaveBeenCalled();

			expect(res).toEqual({
				success: true,
				data: {
					status: false, // paid flag
					status_code: 'authorized', // echoed from gateway
					url: `https://app.example/core/payment/response/${order._id}`,
				},
			});
		});

		it('classifies a failed payment from issuer_bank as ACQUIRER at AUTHORIZATION', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					items: [
						{
							id: 'pay_345',
							status: 'failed',
							method: 'upi',
							error_code: 'BAD_REQUEST_ERROR',
							error_description: 'Payment declined by the bank',
							error_source: 'issuer_bank',
							error_step: 'payment_authorization',
							error_reason: 'payment_failed',
						},
					],
				},
			});

			const res = await client.statusCheck('REQ11', order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status).toBe(false);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('payment_failed');
			expect(res.data.failure_message).toBe('Payment declined by the bank');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
			// Failed payment must not flip the order to CAPTURED
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('classifies a customer-sourced authentication failure as USER at 3DS', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					items: [
						{
							id: 'pay_456',
							status: 'failed',
							method: 'upi',
							error_code: 'BAD_REQUEST_ERROR',
							error_description: 'Customer failed to complete authentication',
							error_source: 'customer',
							error_step: 'payment_authentication',
							error_reason: 'payment_cancelled',
						},
					],
				},
			});

			const res = await client.statusCheck('REQ12', order, credential);

			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('payment_cancelled');
			expect(res.data.failure_message).toBe('Customer failed to complete authentication');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('falls back to error_code and a generic message when reason/description are absent', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					items: [
						{
							id: 'pay_567',
							status: 'failed',
							method: 'upi',
							error_code: 'GATEWAY_ERROR',
							error_description: null,
							error_source: 'gateway',
							error_step: 'payment_authorization',
							error_reason: null,
						},
					],
				},
			});

			const res = await client.statusCheck('REQ13', order, credential);

			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('GATEWAY_ERROR');
			expect(res.data.failure_message).toBe('Razorpay QR payment failed');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('handles axios error with response', async () => {
			const err = new Error('Err');
			err.isAxiosError = true;
			err.response = { data: { error: 'bad request' } };
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck('REQ9', order, credential);

			expect(res.success).toBe(false);
			expect(res.message).toEqual({ error: 'bad request' });
			expect(res.acquirer_down).toBe(false);
		});

		it('marks acquirer_down on network error (no response)', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true;
			// no response -> network/down
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck('REQ10', order, credential);

			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.message).toBe('timeout');
		});
	});
});
