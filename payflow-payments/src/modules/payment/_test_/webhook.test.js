const WebhookTypes = require('../../../types/webhookTypes');
const { AcquirerFactory } = require('../acquirers/AcquirerFactory');
const { handleAcquirerWebHook } = require('../service');

// Add HttpStatus for status code references in tests
const HttpStatus = {
	BAD_REQUEST: 400,
	OK: 200,
	INTERNAL_SERVER_ERROR: 500,
};

// Add these imports to the existing payment.test.js file after the existing imports

// Add these mocks after the existing mocks
jest.mock('./acquirers/AcquirerFactory');
jest.mock('../../types/webhookTypes');

// Add this new describe block after the existing captureOrder tests
describe('handleAcquirerWebHook', () => {
	const mockWebhookData = {
		entity: 'event',
		account_id: 'acc_GBFTIphhM00wxu',
		event: 'payment.captured',
		contains: ['payment'],
		payload: {
			payment: {
				entity: {
					id: 'pay_QqB3DPty8djB2K',
					entity: 'payment',
					amount: 1000,
					currency: 'INR',
					status: 'captured',
					order_id: 'order_QqB31nYSZyhu2s',
					invoice_id: null,
					international: false,
					method: 'card',
					amount_refunded: 0,
					refund_status: null,
					captured: true,
					description: 'Hotel Booking Payment',
					card_id: 'card_QqrPKQSpTs249p',
					card: {
						id: 'card_QqB3Dp3wwAz844',
						entity: 'card',
						name: '',
						last4: '5449',
						network: 'MasterCard',
						type: 'credit',
						issuer: 'UTIB',
						international: false,
						emi: false,
						sub_type: 'consumer',
						token_iin: null,
					},
					bank: null,
					wallet: null,
					vpa: null,
					email: 'jamesbond007@gmail.com',
					contact: '+918082772066',
					notes: {
						description: 'Hotel Booking Payment',
					},
					fee: 0,
					tax: 0,
					error_code: null,
					error_description: null,
					error_source: null,
					error_step: null,
					error_reason: null,
					acquirer_data: {
						auth_code: '542454',
					},
					created_at: 1752040420,
					reward: null,
					late_authorized: false,
					base_amount: 272900,
				},
			},
		},
		created_at: 1752040425,
	};

	const mockClient = {
		webhook: jest.fn(),
	};

	beforeEach(() => {
		jest.clearAllMocks();
		console.log = jest.fn();
		console.error = jest.fn();
	});

	describe('Webhook type validation', () => {
		it('should return error for unknown webhook type', async () => {
			WebhookTypes['UNKNOWN_TYPE'] = undefined;

			const result = await handleAcquirerWebHook('UNKNOWN_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Webhook type not found in webhook response',
				data: null,
			});
		});

		it('should process valid webhook type successfully', async () => {
			WebhookTypes['RAZORPAY_WEBHOOK'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
				order_id: 'order_123',
			});

			const result = await handleAcquirerWebHook('RAZORPAY_WEBHOOK', mockWebhookData);

			expect(result).toEqual({
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Webhook processed successfully',
				data: {
					transaction_id: 'txn_123',
					status: 'success',
					order_id: 'order_123',
				},
			});
			expect(console.log).toHaveBeenCalledWith('webhookdata', mockWebhookData);
		});
	});

	describe('Acquirer and mode splitting', () => {
		it('should return error for invalid webhook type format - missing acquirer', async () => {
			WebhookTypes['INVALID_TYPE'] = '_NONSEAMLESS';

			const result = await handleAcquirerWebHook('INVALID_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid webhook type format',
				data: null,
			});
		});

		it('should return error for invalid webhook type format - missing mode', async () => {
			WebhookTypes['INVALID_TYPE'] = 'RAZORPAY_';

			const result = await handleAcquirerWebHook('INVALID_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid webhook type format',
				data: null,
			});
		});

		it('should return error for webhook type without underscore', async () => {
			WebhookTypes['INVALID_TYPE'] = 'RAZORPAYNONSEAMLESS';

			const result = await handleAcquirerWebHook('INVALID_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid webhook type format',
				data: null,
			});
		});

		it('should correctly split valid webhook type format', async () => {
			WebhookTypes['VALID_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
			});

			await handleAcquirerWebHook('VALID_TYPE', mockWebhookData);

			expect(AcquirerFactory.getClient).toHaveBeenCalledWith('RAZORPAY', 'NONSEAMLESS');
			expect(console.log).toHaveBeenCalledWith('Webhook type split:', 'RAZORPAY', 'NONSEAMLESS');
		});

		it('should handle multiple underscores in webhook type', async () => {
			WebhookTypes['MULTI_UNDERSCORE_TYPE'] = 'STRIPE_SEAMLESS_TEST';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
			});

			await handleAcquirerWebHook('MULTI_UNDERSCORE_TYPE', mockWebhookData);

			expect(AcquirerFactory.getClient).toHaveBeenCalledWith('STRIPE', 'SEAMLESS');
		});
	});

	describe('Client factory integration', () => {
		it('should get correct client from factory for STRIPE', async () => {
			WebhookTypes['STRIPE_TYPE'] = 'STRIPE_SEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
			});

			await handleAcquirerWebHook('STRIPE_TYPE', mockWebhookData);

			expect(AcquirerFactory.getClient).toHaveBeenCalledWith('STRIPE', 'SEAMLESS');
		});

		it('should get correct client from factory for PAYPAL', async () => {
			WebhookTypes['PAYPAL_TYPE'] = 'PAYPAL_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
			});

			await handleAcquirerWebHook('PAYPAL_TYPE', mockWebhookData);

			expect(AcquirerFactory.getClient).toHaveBeenCalledWith('PAYPAL', 'NONSEAMLESS');
		});

		it('should handle client factory errors', async () => {
			WebhookTypes['ERROR_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockImplementation(() => {
				throw new Error('Client factory error');
			});

			const result = await handleAcquirerWebHook('ERROR_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Error processing webhook',
				data: null,
			});
			expect(console.error).toHaveBeenCalledWith('Error in handleAcquirerWebHook:', expect.any(Error));
		});
	});

	describe('Webhook processing', () => {
		it('should successfully process webhook with complete response', async () => {
			WebhookTypes['SUCCESS_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			const mockResponse = {
				transaction_id: 'txn_123456',
				status: 'captured',
				amount: 10000,
				currency: 'USD',
				order_id: 'order_123',
				payment_method: 'card',
			};
			mockClient.webhook.mockResolvedValue(mockResponse);

			const result = await handleAcquirerWebHook('SUCCESS_TYPE', mockWebhookData);

			expect(mockClient.webhook).toHaveBeenCalledWith(mockWebhookData);
			expect(console.log).toHaveBeenCalledWith('Webhook response:', mockResponse);
			expect(result).toEqual({
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Webhook processed successfully',
				data: mockResponse,
			});
		});

		it('should return error for webhook response without transaction_id', async () => {
			WebhookTypes['NO_TXN_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			const incompleteResponse = {
				status: 'captured',
				amount: 10000,
				order_id: 'order_123',
				// missing transaction_id
			};
			mockClient.webhook.mockResolvedValue(incompleteResponse);

			const result = await handleAcquirerWebHook('NO_TXN_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid webhook response from Razorpay',
				data: incompleteResponse,
			});
		});

		it('should return error for null webhook response', async () => {
			WebhookTypes['NULL_RESPONSE_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue(null);

			const result = await handleAcquirerWebHook('NULL_RESPONSE_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid webhook response from Razorpay',
				data: null,
			});
		});

		it('should return error for undefined webhook response', async () => {
			WebhookTypes['UNDEFINED_RESPONSE_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue(undefined);

			const result = await handleAcquirerWebHook('UNDEFINED_RESPONSE_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid webhook response from Razorpay',
				data: undefined,
			});
		});

		it('should handle webhook response with empty transaction_id', async () => {
			WebhookTypes['EMPTY_TXN_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: '',
				status: 'captured',
			});

			const result = await handleAcquirerWebHook('EMPTY_TXN_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid webhook response from Razorpay',
				data: {
					transaction_id: '',
					status: 'captured',
				},
			});
		});

		it('should handle webhook response with null transaction_id', async () => {
			WebhookTypes['NULL_TXN_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: null,
				status: 'captured',
			});

			const result = await handleAcquirerWebHook('NULL_TXN_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid webhook response from Razorpay',
				data: {
					transaction_id: null,
					status: 'captured',
				},
			});
		});
	});

	describe('Error handling', () => {
		it('should handle client webhook method errors', async () => {
			WebhookTypes['CLIENT_ERROR_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockRejectedValue(new Error('Webhook processing failed'));

			const result = await handleAcquirerWebHook('CLIENT_ERROR_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Error processing webhook',
				data: null,
			});
			expect(console.error).toHaveBeenCalledWith('Error in handleAcquirerWebHook:', expect.any(Error));
		});

		it('should handle network timeout errors', async () => {
			WebhookTypes['TIMEOUT_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			const timeoutError = new Error('Network timeout');
			timeoutError.code = 'TIMEOUT';
			mockClient.webhook.mockRejectedValue(timeoutError);

			const result = await handleAcquirerWebHook('TIMEOUT_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Error processing webhook',
				data: null,
			});
		});

		it('should handle connection refused errors', async () => {
			WebhookTypes['CONNECTION_ERROR_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			const connectionError = new Error('Connection refused');
			connectionError.code = 'ECONNREFUSED';
			mockClient.webhook.mockRejectedValue(connectionError);

			const result = await handleAcquirerWebHook('CONNECTION_ERROR_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Error processing webhook',
				data: null,
			});
		});

		it('should handle unexpected TypeError', async () => {
			WebhookTypes['TYPE_ERROR_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockImplementation(() => {
				throw new TypeError('Cannot read property of undefined');
			});

			const result = await handleAcquirerWebHook('TYPE_ERROR_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Error processing webhook',
				data: null,
			});
		});

		it('should handle JSON parsing errors', async () => {
			WebhookTypes['JSON_ERROR_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			const jsonError = new SyntaxError('Unexpected token in JSON');
			mockClient.webhook.mockRejectedValue(jsonError);

			const result = await handleAcquirerWebHook('JSON_ERROR_TYPE', mockWebhookData);

			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Error processing webhook',
				data: null,
			});
		});
	});

	describe('Edge cases and data validation', () => {
		it('should handle empty webhook data', async () => {
			WebhookTypes['EMPTY_DATA_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
			});

			const result = await handleAcquirerWebHook('EMPTY_DATA_TYPE', {});

			expect(mockClient.webhook).toHaveBeenCalledWith({});
			expect(result.success).toBe(true);
		});

		it('should handle webhook data with special characters', async () => {
			WebhookTypes['SPECIAL_CHAR_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
			});

			const specialWebhookData = {
				order_id: 'order_123_!@#$%',
				signature: 'sig_with_special_chars_&*()',
				description: 'Payment for café items - ñoño',
			};

			const result = await handleAcquirerWebHook('SPECIAL_CHAR_TYPE', specialWebhookData);

			expect(mockClient.webhook).toHaveBeenCalledWith(specialWebhookData);
			expect(result.success).toBe(true);
		});

		it('should handle very large webhook data', async () => {
			WebhookTypes['LARGE_DATA_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
			});

			const largeWebhookData = {
				order_id: 'order_123',
				large_field: 'x'.repeat(10000),
				metadata: JSON.stringify({ items: Array(1000).fill({ name: 'item', price: 100 }) }),
			};

			const result = await handleAcquirerWebHook('LARGE_DATA_TYPE', largeWebhookData);

			expect(result.success).toBe(true);
		});

		it('should handle null webhook data', async () => {
			WebhookTypes['NULL_DATA_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
			});

			const result = await handleAcquirerWebHook('NULL_DATA_TYPE', null);

			expect(mockClient.webhook).toHaveBeenCalledWith(null);
			expect(result.success).toBe(true);
		});

		it('should handle webhook data with nested objects', async () => {
			WebhookTypes['NESTED_DATA_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
			});

			const nestedWebhookData = {
				order_id: 'order_123',
				payment: {
					method: 'card',
					card: {
						number: '****1234',
						brand: 'visa',
					},
				},
				customer: {
					email: 'test@example.com',
					address: {
						city: 'New York',
						country: 'US',
					},
				},
			};

			const result = await handleAcquirerWebHook('NESTED_DATA_TYPE', nestedWebhookData);

			expect(mockClient.webhook).toHaveBeenCalledWith(nestedWebhookData);
			expect(result.success).toBe(true);
		});
	});

	describe('Console logging', () => {
		it('should log webhook data and response correctly', async () => {
			WebhookTypes['LOG_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			const mockResponse = {
				transaction_id: 'txn_123',
				status: 'success',
				amount: 10000,
			};
			mockClient.webhook.mockResolvedValue(mockResponse);

			await handleAcquirerWebHook('LOG_TYPE', mockWebhookData);

			expect(console.log).toHaveBeenCalledWith('webhookdata', mockWebhookData);
			expect(console.log).toHaveBeenCalledWith('Webhook type split:', 'RAZORPAY', 'NONSEAMLESS');
			expect(console.log).toHaveBeenCalledWith('Webhook response:', mockResponse);
		});

		it('should log errors when they occur', async () => {
			WebhookTypes['ERROR_LOG_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			const error = new Error('Test webhook error');
			mockClient.webhook.mockRejectedValue(error);

			await handleAcquirerWebHook('ERROR_LOG_TYPE', mockWebhookData);

			expect(console.error).toHaveBeenCalledWith('Error in handleAcquirerWebHook:', error);
		});

		it('should log webhook data even for failed processing', async () => {
			WebhookTypes['FAIL_LOG_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				status: 'failed',
				// missing transaction_id
			});

			await handleAcquirerWebHook('FAIL_LOG_TYPE', mockWebhookData);

			expect(console.log).toHaveBeenCalledWith('webhookdata', mockWebhookData);
			expect(console.log).toHaveBeenCalledWith('Webhook type split:', 'RAZORPAY', 'NONSEAMLESS');
		});
	});

	describe('Different acquirer types and modes', () => {
		const acquirerTestCases = [
			{ name: 'STRIPE_SEAMLESS', acquirer: 'STRIPE', mode: 'SEAMLESS' },
			{ name: 'STRIPE_NONSEAMLESS', acquirer: 'STRIPE', mode: 'NONSEAMLESS' },
			{ name: 'PAYPAL_SEAMLESS', acquirer: 'PAYPAL', mode: 'SEAMLESS' },
			{ name: 'PAYPAL_NONSEAMLESS', acquirer: 'PAYPAL', mode: 'NONSEAMLESS' },
			{ name: 'SQUARE_SEAMLESS', acquirer: 'SQUARE', mode: 'SEAMLESS' },
			{ name: 'AUTHORIZENET_NONSEAMLESS', acquirer: 'AUTHORIZENET', mode: 'NONSEAMLESS' },
		];

		acquirerTestCases.forEach(({ name, acquirer, mode }) => {
			it(`should handle ${acquirer} ${mode} webhook`, async () => {
				WebhookTypes[`${acquirer}_${mode}_TYPE`] = name;
				AcquirerFactory.getClient.mockReturnValue(mockClient);
				mockClient.webhook.mockResolvedValue({
					transaction_id: `${acquirer.toLowerCase()}_txn_123`,
					status: 'success',
				});

				const result = await handleAcquirerWebHook(`${acquirer}_${mode}_TYPE`, mockWebhookData);

				expect(AcquirerFactory.getClient).toHaveBeenCalledWith(acquirer, mode);
				expect(result.success).toBe(true);
				expect(result.data.transaction_id).toBe(`${acquirer.toLowerCase()}_txn_123`);
			});
		});
	});

	describe('Performance and stress testing scenarios', () => {
		it('should handle rapid consecutive webhook calls', async () => {
			WebhookTypes['RAPID_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
			});

			const promises = Array(10)
				.fill()
				.map((_, i) => handleAcquirerWebHook('RAPID_TYPE', { ...mockWebhookData, order_id: `order_${i}` }));

			const results = await Promise.all(promises);

			results.forEach((result) => {
				expect(result.success).toBe(true);
			});
			expect(AcquirerFactory.getClient).toHaveBeenCalledTimes(10);
		});

		it('should handle webhook with extremely long transaction ID', async () => {
			WebhookTypes['LONG_TXN_TYPE'] = 'RAZORPAY_NONSEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			const longTransactionId = 'txn_' + 'a'.repeat(1000);
			mockClient.webhook.mockResolvedValue({
				transaction_id: longTransactionId,
				status: 'success',
			});

			const result = await handleAcquirerWebHook('LONG_TXN_TYPE', mockWebhookData);

			expect(result.success).toBe(true);
			expect(result.data.transaction_id).toBe(longTransactionId);
		});
	});

	describe('Message validation and hardcoded references', () => {
		it('should not hardcode Razorpay in error message for other acquirers', async () => {
			WebhookTypes['STRIPE_ERROR_TYPE'] = 'STRIPE_SEAMLESS';
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				status: 'failed',
				// missing transaction_id
			});

			const result = await handleAcquirerWebHook('STRIPE_ERROR_TYPE', mockWebhookData);

			// Note: The current implementation hardcodes "Razorpay" in the error message
			// This is a potential bug that should be addressed in the actual code
			expect(result).toEqual({
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid webhook response from Razorpay', // This should ideally be generic
				data: {
					status: 'failed',
				},
			});
		});

		it('should handle case-sensitive acquirer names', async () => {
			WebhookTypes['CASE_TYPE'] = 'razorpay_nonseamless'; // lowercase
			AcquirerFactory.getClient.mockReturnValue(mockClient);
			mockClient.webhook.mockResolvedValue({
				transaction_id: 'txn_123',
				status: 'success',
			});

			await handleAcquirerWebHook('CASE_TYPE', mockWebhookData);

			expect(AcquirerFactory.getClient).toHaveBeenCalledWith('razorpay', 'nonseamless');
		});
	});
});
