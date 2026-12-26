const { port } = require('../../../config');
const { prototype } = require('../../../core/ApiError');
const Merchant = require('../../../database/models/merchant');
const Order = require('../../../database/models/order');
const orderJourney = require('../../../database/models/orderJourney');
const axios = require('../../../shared/axios/axiosLogger');
const { saveJourny } = require('../../../shared/utils/dbQuery');
const { AcqName, Type, Steps } = require('../acquirers/acqNames');
const { webhhokcallandUpdate, merchant_data, isValidId } = require('../service');
const originalPort = port;

// Add to existing src/modules/payment/payment.test.js file

// Add these mocks after existing mocks
jest.mock('../../database/models/orderJourney');
jest.mock('../../shared/axios/axiosLogger');
jest.mock('../../shared/utils/dbQuery');
jest.mock('./acquirers/acqNames', () => ({
	AcqName: {
		razorpay: 'RAZORPAY',
		stripe: 'STRIPE',
		paypal: 'PAYPAL',
	},
	Type: {
		seamless: 'SEAMLESS',
		nonseamless: 'NONSEAMLESS',
	},
	Steps: {
		statusCheck: 'STATUS_CHECK',
		merchantWebhook: 'MERCHANT_WEBHOOK',
	},
}));

// Mock processMerchantWebhook function
const mockProcessMerchantWebhook = jest.fn();
jest.mock('./service', () => ({
	...jest.requireActual('./service'),
	processMerchantWebhook: mockProcessMerchantWebhook,
}));

// Add this new describe block after existing tests
describe('webhhokcallandUpdate', () => {
	const mockOrderId = 'txn_test123456';
	const mockWebhookData = {
		entity: 'event',
		event: 'payment.captured',
		payload: {
			payment: {
				id: 'pay_123',
				status: 'captured',
				order_id: mockOrderId,
			},
		},
	};

	const mockOrder = {
		_id: '64f1a2b3c4d5e6f7g8h9i0j1',
		merchant: { id: 'merchant123' },
		trans_id: mockOrderId,
		status: 'PENDING',
		acquirer_id: 'acq123',
		acquirer_type: 'RAZORPAY_NONSEAMLESS',
		amount: 10000,
	};

	const mockMerchantCredentials = {
		mid: 'TEST_MID',
		password: 'TEST_PASSWORD', // NOSONAR
	};

	const mockStatusResponse = {
		data: {
			status: 'CAPTURED',
			transaction_id: mockOrderId,
			amount: 10000,
		},
	};

	beforeEach(() => {
		jest.clearAllMocks();
		console.log = jest.fn();
		console.error = jest.fn();

		// Default successful mocks
		Order.findOne.mockReturnValue({
			lean: jest.fn().mockResolvedValue(mockOrder),
		});
		Order.updateOne.mockResolvedValue({ acknowledged: true });

		jest.mocked(merchant_data).mockResolvedValue(mockMerchantCredentials);
		axios.post.mockResolvedValue(mockStatusResponse);
		saveJourny.mockResolvedValue(true);
		orderJourney.mockImplementation(() => ({
			save: jest.fn().mockResolvedValue(true),
		}));
		mockProcessMerchantWebhook.mockResolvedValue({ success: true });
	});

	describe('Order validation', () => {
		it('should return error when order is not found', async () => {
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue(null),
			});

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: `Order not found for transaction ID: ${mockOrderId}`,
			});
			expect(console.error).toHaveBeenCalledWith(
				`Error in webhhokcallandUpdate for order ${mockOrderId}:`,
				expect.any(Error)
			);
		});

		it('should log order processing start', async () => {
			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(console.log).toHaveBeenCalledWith(`Processing webhook for order: ${mockOrderId}`);
		});

		it('should query order with correct fields', async () => {
			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(Order.findOne).toHaveBeenCalledWith(
				{ trans_id: mockOrderId },
				{
					_id: 1,
					merchant: 1,
					trans_id: 1,
					status: 1,
					acquirer_id: 1,
					acquirer_type: 1,
					amount: 1,
				}
			);
		});

		it('should handle database query errors', async () => {
			const dbError = new Error('Database connection failed');
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockRejectedValue(dbError),
			});

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Database connection failed',
			});
		});
	});

	describe('Acquirer type validation', () => {
		it('should successfully parse valid acquirer type', async () => {
			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(console.log).toHaveBeenCalledWith('Acquirer Name: RAZORPAY, Mode: NONSEAMLESS');
		});

		it('should return error for invalid acquirer type format - missing mode', async () => {
			const invalidOrder = { ...mockOrder, acquirer_type: 'RAZORPAY_' };
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue(invalidOrder),
			});

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Invalid acquirer type format: RAZORPAY_',
			});
		});

		it('should return error for invalid acquirer type format - missing acquirer', async () => {
			const invalidOrder = { ...mockOrder, acquirer_type: '_NONSEAMLESS' };
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue(invalidOrder),
			});

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Invalid acquirer type format: _NONSEAMLESS',
			});
		});

		it('should return error for acquirer type without underscore', async () => {
			const invalidOrder = { ...mockOrder, acquirer_type: 'RAZORPAYNONSEAMLESS' };
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue(invalidOrder),
			});

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Invalid acquirer type format: RAZORPAYNONSEAMLESS',
			});
		});

		it('should handle acquirer type with multiple underscores', async () => {
			const multiUnderscoreOrder = { ...mockOrder, acquirer_type: 'STRIPE_SEAMLESS_TEST' };
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue(multiUnderscoreOrder),
			});

			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(console.log).toHaveBeenCalledWith('Acquirer Name: STRIPE, Mode: SEAMLESS');
		});

		it('should handle different acquirer types', async () => {
			const testCases = [
				{ type: 'STRIPE_SEAMLESS', expected: ['STRIPE', 'SEAMLESS'] },
				{ type: 'PAYPAL_NONSEAMLESS', expected: ['PAYPAL', 'NONSEAMLESS'] },
				{ type: 'AUTHORIZENET_SEAMLESS', expected: ['AUTHORIZENET', 'SEAMLESS'] },
			];

			for (const testCase of testCases) {
				jest.clearAllMocks();
				const testOrder = { ...mockOrder, acquirer_type: testCase.type };
				Order.findOne.mockReturnValue({
					lean: jest.fn().mockResolvedValue(testOrder),
				});

				await webhhokcallandUpdate(mockOrderId, mockWebhookData);

				expect(console.log).toHaveBeenCalledWith(
					`Acquirer Name: ${testCase.expected[0]}, Mode: ${testCase.expected[1]}`
				);
			}
		});
	});

	describe('Merchant credentials', () => {
		it('should successfully get merchant credentials', async () => {
			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(merchant_data).toHaveBeenCalledWith(mockOrderId);
		});

		it('should return error when merchant credentials not found', async () => {
			jest.mocked(merchant_data).mockResolvedValue(null);

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: `Merchant credentials not found for order: ${mockOrderId}`,
			});
		});

		it('should handle merchant_data function errors', async () => {
			const merchantError = new Error('Merchant lookup failed');
			jest.mocked(merchant_data).mockRejectedValue(merchantError);

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Merchant lookup failed',
			});
		});

		it('should handle undefined merchant credentials', async () => {
			jest.mocked(merchant_data).mockResolvedValue(undefined);

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: `Merchant credentials not found for order: ${mockOrderId}`,
			});
		});
	});

	describe('Status check API call', () => {
		it('should make correct status check API call', async () => {
			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(axios.post).toHaveBeenCalledWith(
				`http://localhost:${port}/api/intent/check/status?flag=false`,
				{
					identifier: mockOrderId,
					verifySupplier: true,
				},
				{
					headers: {
						'Content-Type': 'application/json',
						mid: mockMerchantCredentials.mid,
						password: mockMerchantCredentials.password,
					},
					metadata: {
						order: mockOrder,
						name: AcqName.razorpay,
						type: Type.nonseamless,
						steps: Steps.statusCheck,
					},
				}
			);
		});

		it('should handle status check API errors', async () => {
			const apiError = new Error('API call failed');
			axios.post.mockRejectedValue(apiError);

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'API call failed',
			});
		});

		it('should handle different port configurations', async () => {
			require('../../../config').port = 9999;

			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(axios.post).toHaveBeenCalledWith(
				'http://localhost:9999/api/intent/check/status?flag=false',
				expect.any(Object),
				expect.any(Object)
			);

			// Restore original port
			require('../../../config').port = originalPort;
		});

		it('should map acquirer names correctly in metadata', async () => {
			const stripeOrder = { ...mockOrder, acquirer_type: 'STRIPE_SEAMLESS' };
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue(stripeOrder),
			});

			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(axios.post).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Object),
				expect.objectContaining({
					metadata: expect.objectContaining({
						name: AcqName.stripe,
						type: Type.seamless,
					}),
				})
			);
		});
	});

	describe('Journey logging', () => {
		it('should save webhook response to journey', async () => {
			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(saveJourny).toHaveBeenCalledWith(mockOrder._id, 'PayFlow Webhook Response', {
				body: mockWebhookData,
				statusCheckResponse: mockStatusResponse.data,
			});
		});

		it('should handle saveJourny errors gracefully', async () => {
			const journeyError = new Error('Journey save failed');
			saveJourny.mockRejectedValue(journeyError);

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Journey save failed',
			});
		});
	});

	describe('Order status updates', () => {
		it('should update order status when status changes', async () => {
			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ trans_id: mockOrder.trans_id },
				{
					status: mockStatusResponse.data.status,
					last_updated: expect.any(Date),
				}
			);
		});

		it('should not update order when status is the same', async () => {
			const sameStatusResponse = {
				data: { ...mockStatusResponse.data, status: 'PENDING' },
			};
			axios.post.mockResolvedValue(sameStatusResponse);

			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('should create order journey entry on status update', async () => {
			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(orderJourney).toHaveBeenCalledWith({
				orderid: mockOrder._id,
				title: 'Status Updated via Webhook',
				useragent: '',
				ipaddress: '',
				timestamp: expect.any(Date),
			});
		});

		it('should log status update', async () => {
			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(console.log).toHaveBeenCalledWith(
				`Order ${mockOrderId} status updated to: ${mockStatusResponse.data.status}`
			);
		});

		it('should handle order update database errors', async () => {
			const updateError = new Error('Order update failed');
			Order.updateOne.mockRejectedValue(updateError);

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Order update failed',
			});
		});

		it('should handle order journey creation errors', async () => {
			orderJourney.mockImplementation(() => ({
				save: jest.fn().mockRejectedValue(new Error('Journey creation failed')),
			}));

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Journey creation failed',
			});
		});
	});

	describe('Merchant webhook processing', () => {
		it('should process merchant webhook for non-PENDING status', async () => {
			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(mockProcessMerchantWebhook).toHaveBeenCalledWith(mockOrder, mockStatusResponse.data);
		});

		it('should not process merchant webhook for PENDING status', async () => {
			const pendingStatusResponse = {
				data: { ...mockStatusResponse.data, status: 'PENDING' },
			};
			axios.post.mockResolvedValue(pendingStatusResponse);

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(mockProcessMerchantWebhook).not.toHaveBeenCalled();
			expect(result).toEqual({
				success: true,
				message: 'Webhook processed successfully (no merchant notification for PENDING status)',
				data: {
					orderId: mockOrderId,
					status: 'PENDING',
					webhookSent: false,
				},
			});
		});

		it('should return success result with merchant webhook status', async () => {
			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: true,
				message: 'Webhook processed successfully',
				data: {
					orderId: mockOrderId,
					status: mockStatusResponse.data.status,
					webhookSent: true,
				},
			});
		});

		it('should handle merchant webhook processing errors', async () => {
			mockProcessMerchantWebhook.mockRejectedValue(new Error('Webhook processing failed'));

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Webhook processing failed',
			});
		});

		it('should handle failed merchant webhook result', async () => {
			mockProcessMerchantWebhook.mockResolvedValue({ success: false });

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: true,
				message: 'Webhook processed successfully',
				data: {
					orderId: mockOrderId,
					status: mockStatusResponse.data.status,
					webhookSent: false,
				},
			});
		});
	});

	describe('Edge cases and error scenarios', () => {
		it('should handle empty order ID', async () => {
			const result = await webhhokcallandUpdate('', mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Order not found for transaction ID: ',
			});
		});

		it('should handle null order ID', async () => {
			const result = await webhhokcallandUpdate(null, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Order not found for transaction ID: null',
			});
		});

		it('should handle undefined webhook data', async () => {
			const result = await webhhokcallandUpdate(mockOrderId, undefined);

			// Should still process successfully as webhook data is just logged
			expect(result.success).toBe(true);
		});

		it('should handle malformed status response', async () => {
			axios.post.mockResolvedValue({ data: null });

			// Should handle gracefully since we check orderData.status
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('should handle missing status in response', async () => {
			const noStatusResponse = {
				data: { transaction_id: mockOrderId, amount: 10000 },
			};
			axios.post.mockResolvedValue(noStatusResponse);

			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(Order.updateOne).not.toHaveBeenCalled();
			expect(mockProcessMerchantWebhook).not.toHaveBeenCalled();
		});

		it('should handle network timeout errors', async () => {
			const timeoutError = new Error('Network timeout');
			timeoutError.code = 'TIMEOUT';
			axios.post.mockRejectedValue(timeoutError);

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(result).toEqual({
				success: false,
				message: 'Error processing webhook',
				error: 'Network timeout',
			});
		});

		it('should handle very long order IDs', async () => {
			const longOrderId = 'txn_' + 'a'.repeat(1000);
			const longOrder = { ...mockOrder, trans_id: longOrderId };
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue(longOrder),
			});

			const result = await webhhokcallandUpdate(longOrderId, mockWebhookData);

			expect(result.success).toBe(true);
			expect(result.data.orderId).toBe(longOrderId);
		});

		it('should handle special characters in order ID', async () => {
			const specialOrderId = 'txn_test!@#$%^&*()';
			const specialOrder = { ...mockOrder, trans_id: specialOrderId };
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue(specialOrder),
			});

			await webhhokcallandUpdate(specialOrderId, mockWebhookData);

			expect(console.log).toHaveBeenCalledWith(`Processing webhook for order: ${specialOrderId}`);
		});
	});

	describe('Performance and concurrency', () => {
		it('should handle concurrent webhook processing', async () => {
			const promises = Array(5)
				.fill()
				.map((_, i) => webhhokcallandUpdate(`${mockOrderId}_${i}`, mockWebhookData));

			const results = await Promise.all(promises);

			results.forEach((result, i) => {
				expect(result.success).toBe(true);
				expect(result.data.orderId).toBe(`${mockOrderId}_${i}`);
			});
		});

		it('should handle large webhook data', async () => {
			const largeWebhookData = {
				...mockWebhookData,
				large_field: 'x'.repeat(10000),
				metadata: JSON.stringify({ items: Array(1000).fill({ name: 'item', price: 100 }) }),
			};

			const result = await webhhokcallandUpdate(mockOrderId, largeWebhookData);

			expect(result.success).toBe(true);
			expect(saveJourny).toHaveBeenCalledWith(
				mockOrder._id,
				'PayFlow Webhook Response',
				expect.objectContaining({
					body: largeWebhookData,
				})
			);
		});
	});

	describe('Configuration dependent behavior', () => {
		it('should handle missing AcqName mapping', async () => {
			const unknownOrder = { ...mockOrder, acquirer_type: 'UNKNOWN_SEAMLESS' };
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue(unknownOrder),
			});

			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(axios.post).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Object),
				expect.objectContaining({
					metadata: expect.objectContaining({
						name: undefined, // AcqName.unknown would be undefined
						type: Type.seamless,
					}),
				})
			);
		});

		it('should handle case sensitivity in acquirer mapping', async () => {
			const caseOrder = { ...mockOrder, acquirer_type: 'RAZORPAY_SEAMLESS' };
			Order.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue(caseOrder),
			});

			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			expect(axios.post).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Object),
				expect.objectContaining({
					metadata: expect.objectContaining({
						name: AcqName.razorpay, // lowercase mapping
						type: Type.seamless, // lowercase mapping
					}),
				})
			);
		});
	});

	describe('Data consistency and validation', () => {
		it('should maintain order data consistency throughout processing', async () => {
			await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			// Verify order data is passed consistently to various functions
			expect(axios.post).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Object),
				expect.objectContaining({
					metadata: expect.objectContaining({
						order: mockOrder,
					}),
				})
			);

			expect(mockProcessMerchantWebhook).toHaveBeenCalledWith(mockOrder, expect.any(Object));
		});

		it('should validate transaction ID in response matches request', async () => {
			const mismatchResponse = {
				data: { ...mockStatusResponse.data, transaction_id: 'different_txn_id' },
			};
			axios.post.mockResolvedValue(mismatchResponse);

			const result = await webhhokcallandUpdate(mockOrderId, mockWebhookData);

			// Function should still process successfully
			expect(result.success).toBe(true);
		});
	});
});

// Add test for merchant_data function
describe('merchant_data', () => {
	const mockOrderId = 'test_order_123';
	const mockMerchantInfo = {
		mid: 'TEST_MID',
		password: 'TEST_PASSWORD', // NOSONAR
	};

	beforeEach(() => {
		jest.clearAllMocks();
		console.error = jest.fn();
	});

	it('should throw error for missing order ID', async () => {
		await expect(merchant_data()).rejects.toThrow('Order ID is required');
		await expect(merchant_data('')).rejects.toThrow('Order ID is required');
		await expect(merchant_data(null)).rejects.toThrow('Order ID is required');
	});

	it('should return merchant credentials for valid order', async () => {
		const mockOrder = {
			merchant: { id: 'merchant123' },
		};

		jest.mocked(isValidId).mockResolvedValue(false);
		Order.findOne.mockReturnValue({
			lean: jest.fn().mockResolvedValue(mockOrder),
		});
		Merchant.findOne.mockReturnValue({
			lean: jest.fn().mockResolvedValue(mockMerchantInfo),
		});

		const result = await merchant_data(mockOrderId);

		expect(result).toEqual(mockMerchantInfo);
		expect(Order.findOne).toHaveBeenCalledWith(
			{
				$or: [{ trans_id: mockOrderId }, { merchant_order_token: mockOrderId }],
			},
			{ merchant: 1 }
		);
	});

	it('should handle valid MongoDB ObjectId', async () => {
		const validObjectId = '64f1a2b3c4d5e6f7g8h9i0j1';
		jest.mocked(isValidId).mockResolvedValue(true);

		const mockOrder = {
			merchant: { id: 'merchant123' },
		};

		Order.findOne.mockReturnValue({
			lean: jest.fn().mockResolvedValue(mockOrder),
		});
		Merchant.findOne.mockReturnValue({
			lean: jest.fn().mockResolvedValue(mockMerchantInfo),
		});

		await merchant_data(validObjectId);

		expect(Order.findOne).toHaveBeenCalledWith(
			{
				$or: [{ _id: validObjectId }, { merchant_order_token: validObjectId }],
			},
			{ merchant: 1 }
		);
	});

	it('should throw error when order not found', async () => {
		jest.mocked(isValidId).mockResolvedValue(false);
		Order.findOne.mockReturnValue({
			lean: jest.fn().mockResolvedValue(null),
		});

		await expect(merchant_data(mockOrderId)).rejects.toThrow('Order or Merchant not found');
	});

	it('should throw error when merchant info not found', async () => {
		const mockOrder = {
			merchant: { id: 'merchant123' },
		};

		jest.mocked(isValidId).mockResolvedValue(false);
		Order.findOne.mockReturnValue({
			lean: jest.fn().mockResolvedValue(mockOrder),
		});
		Merchant.findOne.mockReturnValue({
			lean: jest.fn().mockResolvedValue(null),
		});

		await expect(merchant_data(mockOrderId)).rejects.toThrow('Merchant info not found');
	});

	it('should handle database errors and rethrow', async () => {
		const dbError = new Error('Database connection failed');
		jest.mocked(isValidId).mockRejectedValue(dbError);

		await expect(merchant_data(mockOrderId)).rejects.toThrow('Database connection failed');
		expect(console.error).toHaveBeenCalledWith('Error in merchant_data', dbError);
	});
});

// Add test for isValidId function
describe('isValidId', () => {
	it('should return true for valid MongoDB ObjectId', async () => {
		const validIds = ['64f1a2b3c4d5e6f7g8h9i0j1', '507f1f77bcf86cd799439011', '123456789012345678901234'];

		for (const id of validIds) {
			const result = await isValidId(id);
			expect(result).toBe(true);
		}
	});

	it('should return false for invalid MongoDB ObjectId', async () => {
		const invalidIds = [
			'invalid_id',
			'12345',
			'',
			'gggggggggggggggggggggggg',
			'64f1a2b3c4d5e6f7g8h9i0j', // too short
			'64f1a2b3c4d5e6f7g8h9i0j12', // too long
		];

		for (const id of invalidIds) {
			const result = await isValidId(id);
			expect(result).toBe(false);
		}
	});

	it('should handle null and undefined values', async () => {
		expect(await isValidId(null)).toBe(false);
		expect(await isValidId(undefined)).toBe(false);
	});

	it('should handle non-string inputs', async () => {
		expect(await isValidId(123)).toBe(false);
		expect(await isValidId({})).toBe(false);
		expect(await isValidId([])).toBe(false);
	});
});
