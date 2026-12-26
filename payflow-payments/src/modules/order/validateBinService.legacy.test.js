/**
 * Unit tests for validateBinService's legacy BIN lookup path in order/service.js.
 *
 * Covers the fix that makes the legacy /payment/validate-bin (legacy) endpoint
 * consider both the 6-digit and 8-digit BIN prefix when matching a `binlist`
 * record, using a "longest prefix match" (8-digit wins over 6-digit when both
 * exist) — matching the approach already used by evaluateBin() and
 * newValidateBinService().
 *
 * Strategy mirrors binLookup.integration.test.js: mock every external
 * dependency of order/service.js, then call validateBinService() directly
 * with an encrypted-looking payload (decrypt() is mocked to return plain JSON).
 */

'use strict';

// ---------------------------------------------------------------------------
// Module-level mocks — must come before any require() of the module under test
// ---------------------------------------------------------------------------

jest.mock('../../config.js', () => ({
	encryptionKey: 'test-key',
	currencyConfig: { code: 'AED' },
	appUrl: 'http://localhost:3000',
	statusCheckLimit: 5,
}));
jest.mock('../../database/dbo/orderDBO.js', () => ({}));
jest.mock('../../database/models/acquirer.js', () => ({
	findById: jest.fn().mockReturnValue({ lean: jest.fn() }),
}));
jest.mock('../../database/models/banks.js', () => ({}));
jest.mock('../../database/models/binlist.js', () => ({ find: jest.fn(), findOne: jest.fn() }));
jest.mock('../../database/models/card_token_audit.js', () => ({}));
jest.mock('../../database/models/config_settings.js', () => ({ find: jest.fn() }));
jest.mock('../../database/models/customer.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../database/models/customerCard.js', () => ({}));
jest.mock('../../database/models/merchant.js', () => ({ findById: jest.fn() }));
jest.mock('../../database/models/merchantBinMapping.js', () => ({ findOne: jest.fn() }));
jest.mock('../../database/models/mrt_card_token_details.js', () => ({ findOne: jest.fn() }));
jest.mock('../../database/models/mst_card_token_details.js', () => ({ findOne: jest.fn() }));
jest.mock('../../database/models/order.js', () => ({}));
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
jest.mock('../../types/enums/extraLogger.js', () => ({
	BIN_VALIDATION_REQUEST: 'BIN_VALIDATION_REQUEST',
	BIN_VALIDATION_RESULT: 'BIN_VALIDATION_RESULT',
	BIN_VALIDATION_ERROR: 'BIN_VALIDATION_ERROR',
}));
jest.mock('../../shared/loggers/types.js', () => ({ logType: { info: 'info', error: 'error' } }));
jest.mock('../../types/enums/httpStatusCode.js', () => ({
	HttpStatus: {
		OK: 200,
		BAD_REQUEST: 400,
		NOT_FOUND: 404,
		NOT_ACCEPTABLE: 406,
		INTERNAL_SERVER_ERROR: 500,
	},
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
	validateBinRangeRestriction: jest.fn().mockResolvedValue({ status: true, message: 'ok' }),
	validateCardRestriction: jest.fn().mockResolvedValue({ status: true, message: 'ok' }),
	rule_engine: jest.fn(),
}));
jest.mock('./utils.js', () => ({
	convertCurrency: jest.fn(),
	attachWhitelabelName: jest.fn(),
	encryptData: jest.fn(),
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
jest.mock('node-jose', () => ({
	JWK: { asKeyStore: jest.fn() },
	JWE: { createDecrypt: jest.fn() },
}));
jest.mock('../../shared/utils/checkoutCrypto.js', () => ({
	...jest.requireActual('../../shared/utils/checkoutCrypto.js'),
	decryptCheckoutPayload: jest.fn(),
}));

// ---------------------------------------------------------------------------
// Imports (after mocks are registered)
// ---------------------------------------------------------------------------

const { validateBinService } = require('./service.js');
const binlist = require('../../database/models/binlist.js');
const Merchant = require('../../database/models/merchant.js');
const merchantBinMapping = require('../../database/models/merchantBinMapping.js');
const { decryptCheckoutPayload } = require('../../shared/utils/checkoutCrypto.js');

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const MERCHANT_ID = '507f1f77bcf86cd799439011';
const MOCK_MERCHANT = { _id: MERCHANT_ID, mid: 'MID001', monitoring: {}, use_new_bin_config: false };

// binlist ObjectId-like stand-ins (only .toString() matters for the mapping check)
const REC_6 = { _id: { toString: () => 'rec6' }, digits: 123456, card_type: 'CASH' };
const REC_8 = { _id: { toString: () => 'rec8' }, digits: 12345678, card_type: 'CASH' };

function mockDecryptedPayload(overrides = {}) {
	const payload = {
		card_number: '1234567890123456',
		merchant_id: MERCHANT_ID,
		type: null,
		order_id: 'order-1',
		trans_id: 'trans-1',
		merchant_order_token: 'token-1',
		...overrides,
	};
	decryptCheckoutPayload.mockReturnValue(payload);
	return payload;
}

function mockMerchantMapping({ allowed = [], blocked = [] }) {
	merchantBinMapping.findOne.mockReturnValue({
		lean: jest.fn().mockResolvedValue({ allowed_list: allowed, blocked_list: blocked }),
	});
}

describe.skip('validateBinService — legacy 6/8-digit longest-prefix BIN match', () => {
	beforeEach(() => {
		jest.clearAllMocks();
		Merchant.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue(MOCK_MERCHANT) });
	});

	it('allows a card when only the 6-digit BIN is configured as allowed (no 8-digit rule exists)', async () => {
		mockDecryptedPayload({ card_number: '1234567890123456' }); // BIN6=123456, BIN8=12345678
		// Only the 6-digit record exists in binlist
		binlist.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([REC_6]) });
		mockMerchantMapping({ allowed: ['rec6'], blocked: [] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req-1');

		expect(result.data.isValid).toBe(true);
	});

	it('blocks a card when the more specific 8-digit BIN is explicitly blocked, even though the 6-digit BIN is allowed', async () => {
		mockDecryptedPayload({ card_number: '1234567890123456' }); // BIN6=123456, BIN8=12345678
		// Both the 6-digit and 8-digit records exist; longest prefix match must pick REC_8
		binlist.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([REC_6, REC_8]) });
		// 6-digit rec is allowed, 8-digit rec is blocked
		mockMerchantMapping({ allowed: ['rec6'], blocked: ['rec8'] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req-2');

		expect(result.data.isValid).toBe(false);
	});

	it('allows a card when only the 8-digit BIN is configured as allowed (no 6-digit rule exists)', async () => {
		mockDecryptedPayload({ card_number: '1234567890123456' }); // BIN6=123456, BIN8=12345678
		// Only the 8-digit record exists in binlist (6-digit prefix has no binlist entry)
		binlist.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([REC_8]) });
		mockMerchantMapping({ allowed: ['rec8'], blocked: [] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req-3');

		expect(result.data.isValid).toBe(true);
	});

	it('blocks a card when neither the 6-digit nor 8-digit BIN has a matching binlist record', async () => {
		mockDecryptedPayload({ card_number: '1234567890123456' });
		binlist.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
		mockMerchantMapping({ allowed: [], blocked: [] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req-4');

		expect(result.data.isValid).toBe(false);
	});

	it('queries binlist for both the 6-digit and 8-digit prefixes derived from the card number', async () => {
		mockDecryptedPayload({ card_number: '1234567890123456' });
		binlist.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([REC_6, REC_8]) });
		mockMerchantMapping({ allowed: ['rec6', 'rec8'], blocked: [] });

		await validateBinService({ payload: 'enc' }, {}, 'req-5');

		expect(binlist.find).toHaveBeenCalledWith({ digits: { $in: [123456, 1234567, 12345678] } });
	});
});
