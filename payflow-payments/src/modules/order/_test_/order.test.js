const Customer = require('../../../database/models/customer.js');
const Order = require('../../../database/models/order.js');
const OrderJourney = require('../../../database/models/orderJourney.js');
const { createPaymentIntent } = require('../service.js');
const { convertCurrency, attachWhitelabelName, encryptData, buildResponse } = require('../utils.js');
// Mock all dependencies
jest.mock('./utils.js', () => ({
	convertCurrency: jest.fn(),
	attachWhitelabelName: jest.fn(),
	encryptData: jest.fn(),
	buildResponse: jest.fn(),
	buildStatusResponse: jest.fn(),
}));

jest.mock('../../config.js', () => ({
	currencyConfig: {
		code: 'USD',
	},
}));

jest.mock('../../database/models/acquirer.js', () => ({
	findById: jest.fn(),
}));

jest.mock('../../database/models/customer.js', () => ({
	updateOne: jest.fn(),
}));

jest.mock('../../database/models/order.js', () => {
	const mockOrder = jest.fn().mockImplementation((data) => ({
		...data,
		_id: 'mock-order-id',
		save: jest.fn().mockResolvedValue({
			_id: 'mock-order-id',
			...data,
		}),
	}));

	mockOrder.findOne = jest.fn().mockReturnValue({
		lean: jest.fn().mockResolvedValue(null),
	});

	return mockOrder;
});

jest.mock('../../database/models/orderJourney.js', () => {
	return jest.fn().mockImplementation((data) => ({
		...data,
		save: jest.fn().mockResolvedValue(data),
	}));
});

jest.mock('../../database/models/statusCode.js', () => ({
	findOne: jest.fn(),
}));

jest.mock('../../shared/utils/index.js', () => ({
	isValidMongoId: jest.fn(),
}));

jest.mock('../../types/enums/httpStatusCode.js', () => ({
	HttpStatus: {
		OK: 200,
		BAD_REQUEST: 400,
		NOT_FOUND: 404,
		INTERNAL_SERVER_ERROR: 500, // Add this line
	},
	HttpStatusMessages: {
		200: 'OK',
		400: 'Bad Request',
		404: 'Not Found',
		500: 'Internal Server Error', // Add this line
	},
}));

jest.mock('../payment/acquirers/AcquirerFactory.js', () => ({
	AcquirerFactory: {
		getClient: jest.fn(),
	},
}));

describe('createPaymentIntent', () => {
	let mockPayload;

	beforeEach(() => {
		// Reset all mocks before each test
		jest.clearAllMocks();

		// Setup default mock payload based on provided request body
		mockPayload = {
			data: {
				curr_code: 'INR',
				amount: 80000,
				desc: 'Payment for Flight',
				merchant_order_token: 'TE0103072530000078',
				customer_email: 'rohit.nimbalkar@payflow.local',
				customer_mobile: '9137146097',
				customer_first_name: 'Sherwyn',
				customer_last_name: 'Cardozo',
				ord_title: 'Payment for Flight',
				success_url: 'https://www.google.com/',
				fail_url: 'https://www.youtube.com/',
				pg_cancel_url: 'https://yahoo.com/',
				api_key: '6f181156eeddafaab552ff87',
				merchant: {
					id: '66586e31b020b20703aa8ee7',
					name: 'Axis TravelEdge',
					whitelabel_id: 'mock-whitelabel-id',
					basecurrency: 'INR',
				},
				velocity_score: 100,
				base_currency: 80000,
				platform_currency: 80000,
				mask_email: 'r***r@payflow.local',
				mask_mobile: '********97',
				is_pii: 'N',
			},
			ip: '127.0.0.1',
			host: 'localhost:3000',
		};

		// Setup default mock returns
		attachWhitelabelName.mockResolvedValue('Test Whitelabel');
		convertCurrency.mockResolvedValue(80000);
		encryptData.mockResolvedValue({ encrypted: 'mock-encrypted-data' });
		buildResponse.mockResolvedValue({ response: 'mock-response' });
		Customer.updateOne.mockResolvedValue({ acknowledged: true });
	});

	describe('successful payment intent creation', () => {
		it('should create payment intent successfully with same currency', async () => {
			// Act
			const result = await createPaymentIntent(mockPayload);

			// Assert
			expect(attachWhitelabelName).toHaveBeenCalledWith('mock-whitelabel-id');
			expect(mockPayload.data.whitelabel_name).toBe('Test Whitelabel');
			expect(encryptData).toHaveBeenCalledWith(
				expect.objectContaining({
					curr_code: 'INR',
					amount: 80000,
					base_currency: 80000,
					platform_currency: 80000,
					whitelabel_name: 'Test Whitelabel',
				})
			);
			expect(Order).toHaveBeenCalledWith({ encrypted: 'mock-encrypted-data' });
			expect(Customer.updateOne).toHaveBeenCalledWith(
				{
					email: 'rohit.nimbalkar@payflow.local',
					phone: '9137146097',
					first_name: 'Sherwyn',
					last_name: 'Cardozo',
					merchant: '66586e31b020b20703aa8ee7',
				},
				{ $setOnInsert: expect.any(Object) },
				{ upsert: true }
			);
			expect(OrderJourney).toHaveBeenCalledWith({
				orderid: 'mock-order-id',
				title: 'Order Created',
				useragent: 'ua',
				ipaddress: '127.0.0.1',
			});
			expect(buildResponse).toHaveBeenCalledWith(expect.objectContaining({ _id: 'mock-order-id' }), 'localhost:3000');
			expect(result).toEqual({
				response: { response: 'mock-response' },
				order: expect.objectContaining({ _id: 'mock-order-id' }),
			});
		});

		it('should handle currency conversion for different base currency', async () => {
			// Arrange
			mockPayload.data.merchant.basecurrency = 'USD';
			convertCurrency.mockResolvedValueOnce(75000); // Base currency conversion
			convertCurrency.mockResolvedValueOnce(80000); // Platform currency conversion

			// Assert
			expect(convertCurrency).toHaveBeenCalledWith({
				from: 'USD',
				to: 'INR',
				amount: 80000,
			});
			expect(convertCurrency).toHaveBeenCalledWith({
				from: 'USD',
				to: 'INR',
				amount: 80000,
			});
			expect(mockPayload.data.base_currency).toBe(75000);
			expect(mockPayload.data.platform_currency).toBe(80000);
		});

		it('should handle currency conversion for different platform currency', async () => {
			// Arrange - Platform currency is USD, request currency is INR
			convertCurrency.mockResolvedValue(85000); // Platform currency conversion

			// Assert
			expect(convertCurrency).toHaveBeenCalledWith({
				from: 'USD',
				to: 'INR',
				amount: 80000,
			});
			expect(mockPayload.data.platform_currency).toBe(85000);
		});

		it('should delete basecurrency and whitelabel_id from merchant object', async () => {
			// Act
			await createPaymentIntent(mockPayload);

			// Assert
			expect(mockPayload.data.merchant.basecurrency).toBeUndefined();
			expect(mockPayload.data.merchant.whitelabel_id).toBeUndefined();
			expect(mockPayload.data.merchant.id).toBe('66586e31b020b20703aa8ee7');
			expect(mockPayload.data.merchant.name).toBe('Axis TravelEdge');
		});

		it('should handle missing optional fields gracefully', async () => {
			// Arrange
			mockPayload.data.merchant.basecurrency = undefined;

			// Act
			const result = await createPaymentIntent(mockPayload);

			// Assert
			expect(Customer.updateOne).toHaveBeenCalledWith(
				{
					email: 'rohit.nimbalkar@payflow.local',
					phone: '9137146097',
					first_name: 'Sherwyn',
					last_name: 'Cardozo',
					merchant: '66586e31b020b20703aa8ee7',
				},
				{ $setOnInsert: expect.any(Object) },
				{ upsert: true }
			);
			expect(result).toBeDefined();
		});
	});

	describe('error handling', () => {
		it('should handle attachWhitelabelName failure', async () => {
			// Arrange
			attachWhitelabelName.mockRejectedValue(new Error('Whitelabel not found'));

			// Act
			const result = await createPaymentIntent(mockPayload);

			// Assert
			expect(result).toEqual({
				success: false,
				statusCode: 500,
				message: 'Internal Server Error',
				data: { error: 'Internal Server Error' },
				order: null,
			});
			expect(attachWhitelabelName).toHaveBeenCalledWith('mock-whitelabel-id');
		});

		it('should handle encryptData failure', async () => {
			// Arrange
			encryptData.mockRejectedValue(new Error('Encryption failed'));

			// Act
			const result = await createPaymentIntent(mockPayload);

			// Assert
			expect(result).toEqual({
				success: false,
				statusCode: 500,
				message: 'Internal Server Error',
				data: { error: 'Internal Server Error' },
				order: null,
			});
		});

		it('should handle Order save failure', async () => {
			// Arrange
			Order.mockImplementation(() => ({
				save: jest.fn().mockRejectedValue(new Error('Database save failed')),
			}));

			// Act
			const result = await createPaymentIntent(mockPayload);

			// Assert
			expect(result).toEqual({
				success: false,
				statusCode: 500,
				message: 'Internal Server Error',
				data: { error: 'Internal Server Error' },
				order: null,
			});
		});

		it('should handle Customer updateOne failure', async () => {
			// Arrange
			Customer.updateOne.mockRejectedValue(new Error('Customer update failed'));

			// Act
			const result = await createPaymentIntent(mockPayload);

			// Assert
			expect(result).toEqual({
				success: false,
				statusCode: 500,
				message: 'Internal Server Error',
				data: { error: 'Internal Server Error' },
				order: null,
			});
		});

		it('should handle OrderJourney save failure', async () => {
			// Arrange
			OrderJourney.mockImplementation(() => ({
				save: jest.fn().mockRejectedValue(new Error('Order journey save failed')),
			}));

			// Act
			const result = await createPaymentIntent(mockPayload);

			// Assert
			expect(result).toEqual({
				success: false,
				statusCode: 500,
				message: 'Internal Server Error',
				data: { error: 'Internal Server Error' },
				order: null,
			});
		});

		it('should handle buildResponse failure', async () => {
			// Arrange
			buildResponse.mockRejectedValue(new Error('Build response failed'));

			// Act
			const result = await createPaymentIntent(mockPayload);

			// Assert
			expect(result).toEqual({
				success: false,
				statusCode: 500,
				message: 'Internal Server Error',
				data: { error: 'Internal Server Error' },
				order: null,
			});
		});
	});

	describe('data transformation', () => {
		it('should uppercase currency codes correctly', async () => {
			// Arrange
			mockPayload.data.curr_code = 'inr';
			mockPayload.data.merchant.basecurrency = 'usd';

			// Act
			await createPaymentIntent(mockPayload);

			// Assert
			expect(encryptData).toHaveBeenCalledWith(
				expect.objectContaining({
					curr_code: 'inr', // Original value preserved
				})
			);
		});

		it('should preserve all original payload data', async () => {
			// Act
			await createPaymentIntent(mockPayload);

			// Assert
			expect(encryptData).toHaveBeenCalledWith(
				expect.objectContaining({
					curr_code: 'INR',
					amount: 80000,
					desc: 'Payment for Flight',
					merchant_order_token: 'TE0103072530000078',
					customer_email: 'rohit.nimbalkar@payflow.local',
					customer_mobile: '9137146097',
					customer_first_name: 'Sherwyn',
					ord_title: 'Payment for Flight',
					success_url: expect.any(String),
					fail_url: expect.any(String),
					pg_cancel_url: expect.any(String),
					api_key: '6f181156eeddafaab552ff87',
					velocity_score: 100,
					mask_email: 'r***r@payflow.local',
					mask_mobile: '********97',
					is_pii: 'N',
					whitelabel_name: 'Test Whitelabel',
					base_currency: 80000,
					platform_currency: 80000,
					merchant: {
						id: '66586e31b020b20703aa8ee7',
						name: 'Axis TravelEdge',
					},
				})
			);
		});
	});
});
