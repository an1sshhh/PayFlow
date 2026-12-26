/**
 * X-Client-Ip-Address on the order — createPaymentIntent / createDirectSeamlessIntent.
 *
 * The IP a merchant reports in the X-Client-Ip-Address header is stored on the order created by the intent, in
 * `x_client_ip_address`. It comes from the controller as `xClientIpAddress`, never from the request body, so a merchant
 * cannot choose the stored value by posting a field of the same name.
 */

'use strict';

jest.mock('../../config.js', () => ({
	encryptionKey: 'test-key',
	currencyConfig: { code: 'AED' },
	appUrl: 'http://localhost:3000',
	statusCheckLimit: 5,
}));
jest.mock('../../database/dbo/orderDBO.js', () => ({}));
jest.mock('../../database/models/acquirer.js', () => ({ findById: jest.fn() }));
jest.mock('../../database/models/banks.js', () => ({}));
jest.mock('../../database/models/binlist.js', () => ({ find: jest.fn(), findOne: jest.fn() }));
jest.mock('../../database/models/card_token_audit.js', () => ({}));
jest.mock('../../database/models/cardAliasCache.js', () => ({}));
jest.mock('../../database/models/config_settings.js', () => ({ find: jest.fn() }));
jest.mock('../../database/models/customer.js', () => ({ updateOne: jest.fn().mockResolvedValue({}) }));
jest.mock('../../database/models/customerCard.js', () => ({}));
jest.mock('../../database/models/merchant.js', () => ({ findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../../database/models/merchantBinMapping.js', () => ({ findOne: jest.fn() }));
jest.mock('../../database/models/mrt_card_token_details.js', () => ({ findOne: jest.fn() }));
jest.mock('../../database/models/mst_card_token_details.js', () => ({ findOne: jest.fn() }));
jest.mock('../../database/models/order.js', () => {
	const MockOrder = jest.fn().mockImplementation((data) => ({
		...data,
		_id: 'order-1',
		trans_id: 'tx1234567890',
		save: jest.fn().mockResolvedValue({ ...data, _id: 'order-1', trans_id: 'tx1234567890' }),
	}));
	MockOrder.findOne = jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
	MockOrder.updateOne = jest.fn();
	MockOrder.findById = jest.fn();
	MockOrder.findByIdAndUpdate = jest.fn();
	return MockOrder;
});
jest.mock('../../database/models/orderJourney.js', () =>
	jest.fn().mockImplementation(() => ({ save: jest.fn().mockResolvedValue({}) }))
);
jest.mock('../../database/models/reconMrtTransactions.js', () => ({}));
jest.mock('../../database/models/reconTxnLogs.js', () => ({}));
jest.mock('../../database/models/refundModel', () => ({}));
jest.mock('../../database/models/seamlessOrder.js', () => ({}));
jest.mock('../../database/models/statusCode.js', () => ({ findOne: jest.fn() }));
jest.mock('../../database/models/utrModel.js', () => ({ create: jest.fn().mockResolvedValue({}) }));
jest.mock('../../database/models/wallets.js', () => ({}));
jest.mock('../../database/models/xlsCardDetails.js', () => ({}));
jest.mock('../../database/models/xlsPoints.js', () => ({ findOne: jest.fn(), create: jest.fn() }));
jest.mock('../../schema/reconTxn.js', () => ({ reconItemSchema: {} }));
jest.mock('../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../shared/utils/binEvaluator.js', () => ({ evaluateBin: jest.fn() }));
jest.mock('../../shared/utils/binLookup.js', () => ({ lookupBinRange: jest.fn() }));
jest.mock('../../shared/utils/cardSchemeValidator.js', () => ({
	validateCardScheme: jest.fn().mockResolvedValue({ allowed: true }),
}));
jest.mock('../../shared/utils/common.js', () => ({ formatTimestamp: jest.fn() }));
jest.mock('../../shared/utils/encrypt.js', () => ({ decryptLegacy: jest.fn() }));
jest.mock('../../shared/utils/imap/index.js', () => jest.fn());
jest.mock('../../shared/utils/index.js', () => ({
	isValidMongoId: jest.fn().mockReturnValue(true),
	decrypt: jest.fn(),
	maskCardNumber: jest.fn().mockReturnValue('****1234'),
	isValidStatusUpdate: jest.fn().mockReturnValue(true),
	encrypt: jest.fn(),
}));
jest.mock('../../shared/utils/logger.js', () => ({ extraLogger: jest.fn() }));
jest.mock('../../shared/utils/refundJourney.js', () => ({ logRefundJourney: jest.fn(), saveRefundJourney: jest.fn() }));
jest.mock('../../shared/utils/schema.js', () => ({ formatZodErrors: jest.fn() }));
jest.mock('../../types/enums/extraLogger.js', () => ({}));
jest.mock('../../shared/loggers/types.js', () => ({ logType: { info: 'info', error: 'error' } }));
jest.mock('../../types/enums/httpStatusCode.js', () => ({
	HttpStatus: { OK: 200, BAD_REQUEST: 400, NOT_FOUND: 404, NOT_ACCEPTABLE: 406, INTERNAL_SERVER_ERROR: 500 },
	HttpStatusMessages: {
		200: 'OK',
		400: 'Bad Request',
		404: 'Not Found',
		406: 'Not Acceptable',
		500: 'Internal Server Error',
	},
}));
jest.mock('../../types/stepStatus.js', () => ({ StepStatus: {} }));
jest.mock('../payment/acquirers/acqNames.js', () => ({ Steps: {} }));
jest.mock('../payment/acquirers/AcquirerFactory.js', () => ({ AcquirerFactory: { getClient: jest.fn() } }));
jest.mock('../payment/service.js', () => ({ captureOrder: jest.fn() }));
jest.mock('../payment/types.js', () => ({ viewTypes: {} }));
jest.mock('../payment/util.js', () => ({
	onPageVelocityCheck: jest.fn(),
	analyzeRiskScore: jest.fn(),
	trapBlockedRequest: jest.fn(),
	validateMerchantCaptureRequest: jest.fn(),
	rule_engine: jest.fn(),
	validate_token: jest.fn(),
}));
jest.mock('./utils.js', () => ({
	convertCurrency: jest.fn(),
	attachWhitelabelName: jest.fn(),
	encryptData: jest.fn((body) => ({ ...body })),
	buildResponse: jest.fn(),
	buildStatusResponse: jest.fn(),
	validateOrderExists: jest.fn(),
	processCardAndOrderData: jest.fn(),
	validateMerchantAndCustomer: jest.fn(),
	buildAcquirerCandidates: jest.fn(),
	processAcquirers: jest.fn(),
	createSeamlessOrderRecord: jest.fn(),
	handleCardAndRecurringSave: jest.fn(),
	buildProcessOrderResponse: jest.fn(),
}));
jest.mock('node-jose', () => ({ JWK: { asKeyStore: jest.fn() }, JWE: { createDecrypt: jest.fn() } }));

const { createDirectSeamlessIntent, createPaymentIntent } = require('./service.js');
const { attachWhitelabelName, buildResponse, convertCurrency } = require('./utils.js');
const Order = require('../../database/models/order.js');

const intentBody = (extra = {}) => ({
	curr_code: 'AED',
	amount: 100,
	merchant_order_token: 'MOT-1',
	customer_email: 'buyer@example.com',
	customer_mobile: '500000000',
	merchant: { id: 'merchant-1', name: 'Merchant', mid: 'MID1' },
	...extra,
});

const orderCreatedWith = () => Order.mock.calls[0][0];

beforeEach(() => {
	jest.clearAllMocks();
	attachWhitelabelName.mockResolvedValue(undefined);
	convertCurrency.mockResolvedValue(100);
	buildResponse.mockResolvedValue({ status: true, ref_link: 'http://localhost:3000/core/capture/order-1' });
});

describe('createPaymentIntent — x_client_ip_address on the order', () => {
	it('stores the header IP the controller passes on the order it creates', async () => {
		await createPaymentIntent({
			data: intentBody(),
			ip: '10.0.0.1',
			host: 'h',
			reqId: 'r1',
			xClientIpAddress: '203.0.113.7',
		});

		expect(Order).toHaveBeenCalledTimes(1);
		expect(orderCreatedWith().x_client_ip_address).toBe('203.0.113.7');
	});

	it('leaves it unset when the request carries no usable header IP', async () => {
		await createPaymentIntent({ data: intentBody(), ip: '10.0.0.1', host: 'h', reqId: 'r1' });

		expect(Order).toHaveBeenCalledTimes(1);
		expect(orderCreatedWith().x_client_ip_address).toBeUndefined();
	});

	it('ignores an x_client_ip_address posted in the request body', async () => {
		await createPaymentIntent({
			data: intentBody({ x_client_ip_address: '198.51.100.9' }),
			ip: '10.0.0.1',
			host: 'h',
			reqId: 'r1',
			xClientIpAddress: '203.0.113.7',
		});
		expect(orderCreatedWith().x_client_ip_address).toBe('203.0.113.7');

		Order.mockClear();
		await createPaymentIntent({
			data: intentBody({ x_client_ip_address: '198.51.100.9', merchant_order_token: 'MOT-2' }),
			ip: '10.0.0.1',
			host: 'h',
			reqId: 'r2',
		});
		expect(orderCreatedWith().x_client_ip_address).toBeUndefined();
	});
});

describe('createDirectSeamlessIntent — x_client_ip_address on the order', () => {
	it('passes the header IP through to the order it creates', async () => {
		buildResponse.mockResolvedValue(undefined); // stop after order creation; only the stored order is under test

		await createDirectSeamlessIntent({
			data: intentBody(),
			card_details: {},
			ip: '10.0.0.1',
			host: 'h',
			reqId: 'r1',
			xClientIpAddress: '203.0.113.7',
		});

		expect(Order).toHaveBeenCalledTimes(1);
		expect(orderCreatedWith().x_client_ip_address).toBe('203.0.113.7');
	});
});
