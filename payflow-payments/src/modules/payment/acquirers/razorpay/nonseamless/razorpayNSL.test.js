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

jest.mock('../../../../../shared/utils/logger.js', () => ({
	logWithEnrichment: jest.fn(),
	enrichLogWithOrder: jest.fn(),
	enrichLogWithOrderAxios: jest.fn(),
	getStep: jest.fn(),
	extraLogger: jest.fn(),
}));

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
	create: jest.fn(() => ({ post: jest.fn(), get: jest.fn() })),
}));

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOne: jest.fn(),
	findOneAndUpdate: jest.fn(),
}));

jest.mock('../../../../../database/models/refundModel.js', () => ({
	find: jest.fn(),
	updateOne: jest.fn(),
}));

jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount * 100),
}));

jest.mock('../../../util.js', () => ({
	extractMethods: jest.fn(() => ['card', 'netbanking']),
}));

jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://test.example.com',
}));

// ==== now import the modules under test ====
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const { RazorpayNonSeamlessClient } = require('./index.js');

describe('RazorpayNonSeamlessClient', () => {
	let client;
	let mockOrder;
	let mockMerchantInfo;
	let mockCredential;
	const reqId = 'req-test-1';

	beforeEach(() => {
		client = new RazorpayNonSeamlessClient();

		mockOrder = {
			_id: '507f1f77bcf86cd799439011',
			amount: 100,
			curr_code: 'INR',
			trans_id: 'TXN123456',
			desc: 'Test payment',
			customer_email: 'test@example.com',
			customer_mobile: '9876543210',
			merchant: { name: 'Test Merchant' },
			pg_cancel_url: 'https://merchant.com/cancel',
			payment_method: 'auto',
			temp_order_id: 'order_123456',
			acquirer_transaction_id: 'pay_123456',
		};

		mockMerchantInfo = {
			name: 'Test Merchant',
			services: ['card', 'netbanking'],
		};

		mockCredential = {
			MID: 'rzp_test_123',
			PASSWORD: 'test_secret',
			PAYMENT_URL: 'https://api.razorpay.com/v1/checkout/embedded',
			STATUS_URL: 'https://api.razorpay.com/v1/orders',
			CAPTURE_URL: 'https://api.razorpay.com/v1/payments',
		};

		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('should create order successfully with post form render', async () => {
			const mockRzOrder = {
				id: 'order_123456',
				status: 'created',
				amount: 10000,
				currency: 'INR',
			};

			axios.post.mockResolvedValue({ data: mockRzOrder });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const result = await client.createOrder(reqId, mockOrder, mockMerchantInfo, mockCredential);

			expect(axios.post).toHaveBeenCalledWith(
				'https://api.razorpay.com/v1/orders',
				expect.objectContaining({
					amount: 10000,
					currency: 'INR',
					receipt: 'TXN123456',
					notes: { description: 'Test payment' },
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: expect.stringContaining('Basic'),
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						reqId,
						order: mockOrder,
						name: AcqName.razorpay,
						type: Type.nonseamless,
						steps: Steps.createOrder,
					}),
				})
			);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: mockOrder._id },
				{ acquirer_transaction_id: 'order_123456', temp_order_id: 'order_123456' }
			);

			expect(result.success).toBe(true);
			expect(result.render_type).toBe(viewTypes.RENDER);
			expect(result.render_data).toEqual(
				expect.objectContaining({
					view_name: 'post_form',
					action_url: mockCredential.PAYMENT_URL,
					method: 'POST',
					form_fields: expect.objectContaining({
						key_id: mockCredential.MID,
						amount: 10000,
						order_id: 'order_123456',
					}),
				})
			);
			expect(result.failure_source).toBeUndefined();
		});

		it('should handle failed order creation without failure fields (no error body)', async () => {
			const mockRzOrder = { id: 'order_123456', status: 'failed' };

			axios.post.mockResolvedValue({ data: mockRzOrder });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const result = await client.createOrder(reqId, mockOrder, mockMerchantInfo, mockCredential);

			expect(result).toEqual({
				success: false,
				message: 'Unable to create order with Razorpay. Status: failed',
				acquirer_down: true,
			});
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: mockOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'failed',
						message: 'Unable to create order with Razorpay. Status: failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('should classify a Razorpay API error as ACQUIRER at CREATE_ORDER', async () => {
			const error = {
				response: {
					status: 400,
					data: {
						error: {
							code: 'BAD_REQUEST_ERROR',
							description: 'Invalid API key',
						},
					},
				},
			};

			axios.post.mockRejectedValue(error);

			const result = await client.createOrder(reqId, mockOrder, mockMerchantInfo, mockCredential);

			expect(result.success).toBe(false);
			expect(result.message).toBe('Invalid API key');
			expect(result.acquirer_down).toBe(false);
			expect(result.failure_source).toBe('ACQUIRER');
			expect(result.failure_code).toBe('BAD_REQUEST_ERROR');
			expect(result.failure_message).toBe('Invalid API key');
			expect(result.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: mockOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'BAD_REQUEST_ERROR',
						message: 'Invalid API key',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('should keep acquirer_down for downtime codes with ACQUIRER source', async () => {
			const error = {
				response: {
					status: 400,
					data: {
						error: {
							code: 'bank_downtime',
							description: 'Bank is facing downtime',
						},
					},
				},
			};

			axios.post.mockRejectedValue(error);

			const result = await client.createOrder(reqId, mockOrder, mockMerchantInfo, mockCredential);

			expect(result.success).toBe(false);
			expect(result.acquirer_down).toBe(true);
			expect(result.failure_source).toBe('ACQUIRER');
			expect(result.failure_code).toBe('bank_downtime');
			expect(result.failure_message).toBe('Bank is facing downtime');
			expect(result.failure_step).toBe('CREATE_ORDER');
		});

		it('should classify a network error (no error body) as OUR_END at CREATE_ORDER', async () => {
			const error = {
				isAxiosError: true,
				message: 'Network Error',
			};

			axios.post.mockRejectedValue(error);

			const result = await client.createOrder(reqId, mockOrder, mockMerchantInfo, mockCredential);

			expect(result.success).toBe(false);
			expect(result.message).toBe('Network Error');
			expect(result.failure_source).toBe('OUR_END');
			expect(result.failure_code).toBeNull();
			expect(result.failure_message).toBe('Network Error');
			expect(result.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: mockOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: null,
						message: 'Network Error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('should return captured status without failure fields', async () => {
			const mockPayment = {
				id: 'pay_123456',
				status: 'captured',
				method: 'card',
				created_at: 1700000000,
				error_description: null,
			};

			axios.get.mockResolvedValue({ data: { items: [mockPayment] } });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const result = await client.statusCheck(reqId, mockOrder, mockCredential);

			expect(axios.get).toHaveBeenCalledWith(
				`${mockCredential.STATUS_URL}/${mockOrder.temp_order_id}/payments`,
				expect.objectContaining({
					metadata: expect.objectContaining({
						reqId,
						order: mockOrder,
						name: AcqName.razorpay,
						type: Type.nonseamless,
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(result.success).toBe(true);
			expect(result.data.status_code).toBe('captured');
			expect(result.data.failure_source).toBeUndefined();
			expect(result.data.failure_code).toBeUndefined();
			expect(result.data.failure_message).toBeUndefined();
		});

		it('should classify a customer-side failed payment as USER at AUTHORIZATION', async () => {
			const mockPayment = {
				id: 'pay_123456',
				status: 'failed',
				method: 'card',
				created_at: 1700000000,
				error_code: 'BAD_REQUEST_ERROR',
				error_description: 'Payment declined by customer',
				error_source: 'customer',
				error_step: 'payment_authorization',
				error_reason: 'payment_cancelled',
			};

			axios.get.mockResolvedValue({ data: { items: [mockPayment] } });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const result = await client.statusCheck(reqId, mockOrder, mockCredential);

			expect(result.success).toBe(true);
			expect(result.data.status_code).toBe('failed');
			expect(result.data.failure_source).toBe('USER');
			expect(result.data.failure_code).toBe('payment_cancelled');
			expect(result.data.failure_message).toBe('Payment declined by customer');
			expect(result.data.failure_action).toBeNull();
			expect(result.data.failure_step).toBe('AUTHORIZATION');
		});

		it('should classify an issuer_bank failed payment as ACQUIRER with 3DS step for authentication', async () => {
			const mockPayment = {
				id: 'pay_123456',
				status: 'failed',
				method: 'card',
				created_at: 1700000000,
				error_code: 'BAD_REQUEST_ERROR',
				error_description: 'Card authentication failed at issuer',
				error_source: 'issuer_bank',
				error_step: 'payment_authentication',
				error_reason: 'card_declined',
			};

			axios.get.mockResolvedValue({ data: { items: [mockPayment] } });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const result = await client.statusCheck(reqId, mockOrder, mockCredential);

			expect(result.success).toBe(true);
			expect(result.data.status_code).toBe('failed');
			expect(result.data.failure_source).toBe('ACQUIRER');
			expect(result.data.failure_code).toBe('card_declined');
			expect(result.data.failure_message).toBe('Card authentication failed at issuer');
			expect(result.data.failure_step).toBe('3DS');
		});

		it('should fall back to error_code when error_reason is missing', async () => {
			const mockPayment = {
				id: 'pay_123456',
				status: 'failed',
				method: 'card',
				created_at: 1700000000,
				error_code: 'GATEWAY_ERROR',
				error_description: 'Gateway error occurred',
				error_source: 'gateway',
				error_step: 'payment_authorization',
				error_reason: null,
			};

			axios.get.mockResolvedValue({ data: { items: [mockPayment] } });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const result = await client.statusCheck(reqId, mockOrder, mockCredential);

			expect(result.data.failure_source).toBe('ACQUIRER');
			expect(result.data.failure_code).toBe('GATEWAY_ERROR');
			expect(result.data.failure_step).toBe('AUTHORIZATION');
		});

		it('should handle missing order ID', async () => {
			const orderWithoutId = { ...mockOrder, temp_order_id: null };

			const result = await client.statusCheck(reqId, orderWithoutId, mockCredential);

			expect(result).toEqual({
				success: false,
				message: 'Razorpay Order ID not found in transaction details.',
				acquirer_down: false,
			});
		});

		it('should handle no payments found without failure fields', async () => {
			axios.get.mockResolvedValue({ data: { items: [] } });

			const result = await client.statusCheck(reqId, mockOrder, mockCredential);

			expect(result.success).toBe(true);
			expect(result.data.status_code).toBe(mockOrder.status);
			expect(result.data.failure_source).toBeUndefined();
		});

		it('should handle network errors in status check', async () => {
			const error = {
				request: {},
				message: 'Network timeout',
			};

			axios.get.mockRejectedValue(error);

			const result = await client.statusCheck(reqId, mockOrder, mockCredential);

			expect(result).toEqual({
				success: false,
				message: 'No response from Razorpay status check. Possible network issue or Razorpay is down.',
				acquirer_down: true,
				raw_response: null,
			});
		});
	});

	describe('webhook', () => {
		it('should persist failure_reason on payment.failed events', async () => {
			const webhookData = {
				event: 'payment.failed',
				payload: {
					payment: {
						entity: {
							id: 'pay_123456',
							order_id: 'order_123456',
							amount: 10000,
							status: 'failed',
							error_code: 'BAD_REQUEST_ERROR',
							error_description: 'Card issuer declined the transaction',
							error_source: 'issuer_bank',
							error_step: 'payment_authorization',
							error_reason: 'card_declined',
						},
					},
				},
			};

			Order.findOneAndUpdate.mockResolvedValue({ _id: mockOrder._id, trans_id: 'TXN123456' });

			const result = await client.webhook(webhookData);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{
					$or: [{ acquirer_transaction_id: 'order_123456' }, { temp_order_id: 'order_123456' }],
				},
				{
					$set: {
						status: 'FAIL',
						failure_reason: {
							source: 'ACQUIRER',
							code: 'card_declined',
							message: 'Card issuer declined the transaction',
							action: null,
							step: 'WEBHOOK',
							raw: null,
						},
					},
				},
				{ new: true, lean: true }
			);

			expect(result.status).toBe(true);
			expect(result.status_code).toBe('FAIL');
		});

		it('should classify customer-sourced webhook failures as USER', async () => {
			const webhookData = {
				event: 'payment.failed',
				payload: {
					payment: {
						entity: {
							id: 'pay_123456',
							order_id: 'order_123456',
							amount: 10000,
							status: 'failed',
							error_code: 'BAD_REQUEST_ERROR',
							error_description: 'Payment was cancelled by the customer',
							error_source: 'customer',
							error_step: 'payment_authentication',
							error_reason: 'payment_cancelled',
						},
					},
				},
			};

			Order.findOneAndUpdate.mockResolvedValue({ _id: mockOrder._id, trans_id: 'TXN123456' });

			await client.webhook(webhookData);

			const updateArg = Order.findOneAndUpdate.mock.calls[0][1];
			expect(updateArg.$set.status).toBe('FAIL');
			expect(updateArg.$set.failure_reason).toEqual({
				source: 'USER',
				code: 'payment_cancelled',
				message: 'Payment was cancelled by the customer',
				action: null,
				step: 'WEBHOOK',
				raw: null,
			});
		});

		it('should not write failure_reason for payment.captured events', async () => {
			const webhookData = {
				event: 'payment.captured',
				payload: {
					payment: {
						entity: {
							id: 'pay_123456',
							order_id: 'order_123456',
							amount: 10000,
							status: 'captured',
						},
					},
				},
			};

			Order.findOneAndUpdate.mockResolvedValue({ _id: mockOrder._id, trans_id: 'TXN123456' });

			const result = await client.webhook(webhookData);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				expect.any(Object),
				{ $set: { status: 'CAPTURED' } },
				{ new: true, lean: true }
			);
			expect(result.status).toBe(true);
			expect(result.status_code).toBe('CAPTURED');
		});

		it('should reject invalid webhook data', async () => {
			const result = await client.webhook({ some: 'garbage' });

			expect(result.status).toBe(false);
			expect(result.message).toBe('Invalid webhook data received');
			expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		const mockAcquirerInfo = {
			MID: 'rzp_test_123',
			PASSWORD: 'test_secret',
			CAPTURE_URL: 'https://api.razorpay.com/v1/payments',
		};

		it('should process successful refund', async () => {
			const mockRefundResponse = {
				id: 'rfnd_123456',
				status: 'processed',
				payment_id: 'pay_123456',
				created_at: 1234567890,
			};

			axios.post.mockResolvedValue({ data: mockRefundResponse });

			const result = await client.refund(reqId, mockOrder, mockAcquirerInfo, 50);

			expect(axios.post).toHaveBeenCalledWith(
				`${mockAcquirerInfo.CAPTURE_URL}/${mockOrder.acquirer_transaction_id}/refund`,
				{ amount: 5000 }, // convertRefundAmount mocked to multiply by 100
				expect.objectContaining({
					metadata: expect.objectContaining({
						reqId,
						order: mockOrder,
						name: AcqName.razorpay,
						type: Type.nonseamless,
						steps: Steps.refundOrder,
					}),
				})
			);

			expect(result.success).toBe(true);
			expect(result.status_code).toBe('REFUNDED');
			expect(result.refundid).toBe('rfnd_123456');
		});

		it('should handle already processed refund error', async () => {
			const error = {
				response: {
					status: 400,
					data: {
						error: {
							description: 'Refund has already been processed for this transaction',
						},
					},
				},
			};

			axios.post.mockRejectedValue(error);

			const result = await client.refund(reqId, mockOrder, mockAcquirerInfo, 50);

			expect(result.success).toBe(false);
			expect(result.message).toBe('Razorpay Error: Refund has already been processed for this transaction');
		});
	});

	describe('helper methods', () => {
		describe('mapRazorpayErrorSource', () => {
			it('should map customer to USER', () => {
				expect(client.mapRazorpayErrorSource('customer')).toBe('USER');
			});

			it('should map gateway, issuer_bank and bank to ACQUIRER', () => {
				expect(client.mapRazorpayErrorSource('gateway')).toBe('ACQUIRER');
				expect(client.mapRazorpayErrorSource('issuer_bank')).toBe('ACQUIRER');
				expect(client.mapRazorpayErrorSource('bank')).toBe('ACQUIRER');
			});

			it('should default unknown or missing sources to ACQUIRER', () => {
				expect(client.mapRazorpayErrorSource('internal')).toBe('ACQUIRER');
				expect(client.mapRazorpayErrorSource(undefined)).toBe('ACQUIRER');
			});
		});

		describe('mapRazorpayStatusToDbCode', () => {
			it('should map known statuses', () => {
				expect(client.mapRazorpayStatusToDbCode({ status: 'captured' })).toBe('captured');
				expect(client.mapRazorpayStatusToDbCode({ status: 'authorized' })).toBe('authorized');
				expect(client.mapRazorpayStatusToDbCode({ status: 'failed' })).toBe('failed');
				expect(client.mapRazorpayStatusToDbCode({ status: 'created' })).toBe('created');
			});

			it('should map refunded status by refund_status', () => {
				expect(client.mapRazorpayStatusToDbCode({ status: 'refunded', refund_status: 'partial' })).toBe(
					'PARTIAL_REFUNDED'
				);
				expect(client.mapRazorpayStatusToDbCode({ status: 'refunded', refund_status: 'full' })).toBe('processed');
			});
		});

		describe('mapStatus', () => {
			it('should map refund statuses correctly', () => {
				expect(client.mapStatus('failed')).toBe('REFUND_FAILED');
				expect(client.mapStatus('pending')).toBe('REFUND_PENDING');
				expect(client.mapStatus('processed')).toBe('REFUNDED');
				expect(client.mapStatus('unknown')).toBe('unknown');
			});
		});
	});
});
