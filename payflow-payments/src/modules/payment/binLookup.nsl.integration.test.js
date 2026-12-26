/**
 * Integration tests: BIN lookup wiring in processHostedPageService (NSL flow)
 *
 * Strategy: mock all heavy dependencies so only the BIN lookup logic is
 * exercised.  We import `lookupBinRange` directly to drive the mock from
 * known inputs, then verify the side-effects on `Order.findByIdAndUpdate`
 * and the `axios.post` capture call.
 *
 * Validates: Requirements 5.1, 5.2, 5.3, 5.4, 3.3
 */

'use strict';

// ---------------------------------------------------------------------------
// 1.  Mock every module that payment/service.js tries to import at load time
// ---------------------------------------------------------------------------

// ---- config ----------------------------------------------------------------
jest.mock('../../config.js', () => ({
	environment: 'SIT',
	isPII: false,
	appUrl: 'http://localhost:3000',
	is_pii: 'N',
	encryptionKey: '0'.repeat(64),
	encryptionAlgorithm: 'aes-256-cbc',
	payflow_aes_key: 'test_aes_key',
	merchant_aes_key: 'test_merchant_aes_key',
	encrypt_password: 'test_password',
	encrypt_admin_password: 'test_admin_password',
	secretKey: 'test_secret',
	iv: 'test_iv',
}));

// ---- database models -------------------------------------------------------
jest.mock('../../database/models/order.js');
jest.mock('../../database/models/merchant.js');
jest.mock('../../database/models/acquirer.js');
jest.mock('../../database/models/bulksmsdata.js', () => ({ find: jest.fn().mockResolvedValue([]) }));
jest.mock('../../database/models/config_settings.js', () => ({ findOne: jest.fn().mockResolvedValue(null) }));
jest.mock('../../database/models/merchantLogin', () => ({ findOne: jest.fn().mockResolvedValue(null) }));
jest.mock('../../database/models/mrt_card_token_details.js', () => ({ findOne: jest.fn().mockResolvedValue(null) }));
jest.mock('../../database/models/mst_card_token_details.js', () => ({ findOne: jest.fn().mockResolvedValue(null) }));
jest.mock('../../database/models/orderJourney.js', () => ({ create: jest.fn().mockResolvedValue(null) }));
jest.mock('../../database/models/razorpayHeader.js', () => ({ findOne: jest.fn().mockResolvedValue(null) }));
jest.mock('../../database/models/refundModel', () => ({ findOne: jest.fn().mockResolvedValue(null) }));

// These are used by validateCaptureRequest / trapBlockedRequest — return null to pass through
jest.mock('../../database/models/restrictBinRange.js', () => ({
	find: jest.fn().mockResolvedValue([]),
	findOne: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../database/models/restrictCard', () => ({
	find: jest.fn().mockResolvedValue([]),
	findOne: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../database/models/restrictEmail', () => ({
	find: jest.fn().mockResolvedValue([]),
	findOne: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../database/models/restrictiPaddress', () => ({
	find: jest.fn().mockResolvedValue([]),
	findOne: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../database/models/restrictIssuerCountry.js', () => ({
	find: jest.fn().mockResolvedValue([]),
	findOne: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../database/models/restrictMobileNumber', () => ({
	find: jest.fn().mockResolvedValue([]),
	findOne: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../database/models/restrictUserCountry.js', () => ({
	find: jest.fn().mockResolvedValue([]),
	findOne: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../database/models/ruleSetting.js', () => ({
	find: jest.fn().mockResolvedValue([]),
	findOne: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../database/models/seamlessOrder.js', () => ({ findOne: jest.fn().mockResolvedValue(null) }));
jest.mock('../../database/models/statusCode.js', () => ({ findOne: jest.fn().mockResolvedValue(null) }));
jest.mock('../../database/models/utrModel.js', () => ({ findOne: jest.fn().mockResolvedValue(null) }));
jest.mock('../../database/models/webhookData.js', () => ({ findOne: jest.fn().mockResolvedValue(null) }));
jest.mock('../../database/models/xlsPoints.js', () => ({ findOne: jest.fn().mockResolvedValue(null) }));

// ---- shared utilities / external libs ---------------------------------------
jest.mock('../../shared/utils/encrypt.js', () => ({
	decryptJSON: jest.fn(),
	decrypt: jest.fn((v) => v),
	encrypt: jest.fn((v) => v),
	encryptJSON: jest.fn((v) => JSON.stringify(v)),
	decryptCard: jest.fn((v) => v),
}));

jest.mock('../../shared/utils/binLookup.js');

jest.mock('../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
	default: { post: jest.fn(), get: jest.fn() },
}));

jest.mock('../../cache/index.js', () => ({
	getCache: jest.fn(),
	setCache: jest.fn(),
}));

jest.mock('../../shared/utils/logger.js', () => ({
	extraLogger: jest.fn(),
}));

jest.mock('../../shared/utils/dbQuery.js', () => ({
	saveJourny: jest.fn(),
}));

jest.mock('../../shared/utils/common.js', () => ({
	formatTimestamp: jest.fn(() => '2024-01-01T00:00:00.000Z'),
	isValidMongoId: jest.fn(() => true),
	enrichLogWithOrderAxios: jest.fn(() => ({})),
	logWithEnrichment: jest.fn(),
}));

jest.mock('../../shared/utils/index.js', () => ({
	decrypt: jest.fn((v) => v),
	isValidStatusUpdate: jest.fn(() => true),
	parseAndValidateWebhookData: jest.fn(),
}));

jest.mock('../../shared/utils/keystore.js', () => ({
	getKey: jest.fn(),
	decrypt: jest.fn((v) => v),
}));

jest.mock('../../shared/utils/orderStatus.js', () => ({}));

jest.mock('../../shared/loggers/types.js', () => ({
	logType: { info: 'info', error: 'error', warn: 'warn' },
}));

jest.mock('../../../geoip/lib/geoip.js', () => ({
	lookup: jest.fn().mockReturnValue(null),
}));

jest.mock('country-code-lookup', () => ({
	byIso: jest.fn(),
	byFips: jest.fn().mockReturnValue(null),
}));

jest.mock('mongoose', () => {
	const actual = jest.requireActual('mongoose');
	return {
		...actual,
		Types: {
			ObjectId: jest.fn((id) => id),
		},
	};
});

jest.mock('./util.js', () => ({
	rule_engine: jest.fn(),
	tryAcquirer: jest.fn(),
	checkAcquirerDowntime: jest.fn(),
	getMerchantData: jest.fn(),
	handleSuccessfulPayment: jest.fn(),
	getMultipleHostData: jest.fn(),
	host_total: jest.fn(),
	get_acquirer_balance: jest.fn(),
}));

jest.mock('./acquirers/AcquirerFactory.js', () => ({
	AcquirerFactory: {
		getClient: jest.fn(),
	},
}));

jest.mock('../../types/enums/extraLogger.js', () => ({
	MRT_CARD_BIN_PERSIST_ERROR: 'MRT_CARD_BIN_PERSIST_ERROR',
	SESSION_TIMEOUT: 'SESSION_TIMEOUT',
	ACQUIRER_RULE: 'ACQUIRER_RULE',
}));

jest.mock('../../types/enums/httpStatusCode.js', () => ({
	HttpStatus: {
		OK: 200,
		BAD_REQUEST: 400,
		NOT_FOUND: 404,
		INTERNAL_SERVER_ERROR: 500,
		SERVICE_UNAVAILABLE: 503,
		UNAUTHORIZED: 401,
	},
	HttpStatusMessages: {
		500: 'Internal Server Error',
	},
}));

jest.mock('../../types/stepStatus.js', () => ({
	StepStatus: {
		ORDER_ID_INVALID: 'ORDER_ID_INVALID',
		ORDER_NOT_FOUND: 'ORDER_NOT_FOUND',
	},
}));

jest.mock('../../types/webhookTypes.js', () => ({}));

jest.mock('./acquirers/acqNames.js', () => ({
	Steps: {},
}));

// ---------------------------------------------------------------------------
// 2.  Load modules under test AFTER all mocks are registered
// ---------------------------------------------------------------------------
const { decryptJSON } = require('../../shared/utils/encrypt.js');
const { lookupBinRange } = require('../../shared/utils/binLookup.js');
const Order = require('../../database/models/order.js');
const Merchant = require('../../database/models/merchant.js');
const axios = require('../../shared/axios/axiosLogger.js');

// ---------------------------------------------------------------------------
// 3.  Test fixtures
// ---------------------------------------------------------------------------

const MOCK_ORDER_ID = '507f1f77bcf86cd799439011';

const MOCK_ORDER = {
	_id: MOCK_ORDER_ID,
	status: 'CREATED',
	merchant: { id: '507f1f77bcf86cd799439012' },
	customer_email: 'test@example.com',
	customer_mobile: '9999999999',
	customer_first_name: 'Test',
	customer_last_name: 'User',
	curr_code: 'INR',
	amount: 10000,
	fail_url: 'https://example.com/fail',
	success_url: 'https://example.com/success',
	ord_title: 'Test Order',
	trans_id: 'TXN12345',
	payment_type: 'CARD',
	recurring: false,
	ipaddress: '127.0.0.1',
};

const MOCK_MERCHANT = {
	_id: '507f1f77bcf86cd799439012',
	mid: 'MID001',
	password: 'merchant_pass',
	monitoring: {
		restrictbinrange: [
			{
				from: 41000000,
				to: 41999999,
				status: true,
				cardType: 'CREDIT',
				scheme: 'VISA',
				type: 'CONSUMER',
				description: 'VISA Credit',
			},
		],
	},
};

const BIN_MATCHED_ENTRY = {
	from: 41000000,
	to: 41999999,
	status: true,
	cardType: 'CREDIT',
	scheme: 'VISA',
	type: 'CONSUMER',
	description: 'VISA Credit',
};

// A valid card number whose BIN falls in the VISA range above
const CARD_WITH_MATCHING_BIN = '4111111111111111';
// A card number whose BIN does NOT match
const CARD_WITH_NO_MATCH_BIN = '5500000000000004';

// ---------------------------------------------------------------------------
// Helper — build a minimal processHostedPageService-compatible req object
// ---------------------------------------------------------------------------
function buildReq() {
	return {
		body: { encrypted_data: 'ENCRYPTED_PAYLOAD' },
		headers: { 'x-forwarded-for': '127.0.0.1' },
		connection: { remoteAddress: '127.0.0.1' },
		socket: { remoteAddress: '127.0.0.1' },
		ip: '127.0.0.1',
	};
}

// ---------------------------------------------------------------------------
// 4.  Test suite
// ---------------------------------------------------------------------------

describe('processHostedPageService — BIN lookup wiring (NSL flow)', () => {
	let processHostedPageService;

	beforeAll(() => {
		// Load after mocks so the module picks up all jest.mock() patches
		({ processHostedPageService } = require('./service.js'));
	});

	beforeEach(() => {
		jest.clearAllMocks();

		// Re-apply the static mocks that clearAllMocks wiped from the model factories

		// --- Order.findById: returns mock order by default ---
		Order.findById = jest.fn().mockResolvedValue({ ...MOCK_ORDER });

		// --- Order.updateOne: no-op by default ---
		Order.updateOne = jest.fn().mockResolvedValue({ acknowledged: true });

		// --- Order.findByIdAndUpdate: resolves successfully by default ---
		Order.findByIdAndUpdate = jest.fn().mockResolvedValue({ ...MOCK_ORDER });

		// --- Merchant.findOne: returns mock merchant ---
		Merchant.findOne = jest.fn().mockResolvedValue({ ...MOCK_MERCHANT });

		// --- restrictX models: all pass-through (return null / empty array) ---
		const restrictipaddress = require('../../database/models/restrictiPaddress');
		restrictipaddress.findOne = jest.fn().mockResolvedValue(null);

		const restrictissuercountry = require('../../database/models/restrictIssuerCountry.js');
		restrictissuercountry.findOne = jest.fn().mockResolvedValue(null);

		const restrictusercountry = require('../../database/models/restrictUserCountry.js');
		restrictusercountry.findOne = jest.fn().mockResolvedValue(null);

		const restrictemail = require('../../database/models/restrictEmail');
		restrictemail.findOne = jest.fn().mockResolvedValue(null);

		const restrictmobilenumber = require('../../database/models/restrictMobileNumber');
		restrictmobilenumber.findOne = jest.fn().mockResolvedValue(null);

		const restrictcard = require('../../database/models/restrictCard');
		restrictcard.find = jest.fn().mockResolvedValue([]);

		const restrictbinrange = require('../../database/models/restrictBinRange.js');
		restrictbinrange.find = jest.fn().mockResolvedValue([]);

		const riskSetting = require('../../database/models/ruleSetting.js');
		riskSetting.find = jest.fn().mockResolvedValue([]);

		// --- geoip: returns null (no geo lookup) ---
		const geoip = require('../../../geoip/lib/geoip.js');
		geoip.lookup = jest.fn().mockReturnValue(null);

		// --- axios.post: returns a successful NSL response ---
		axios.post = jest.fn().mockResolvedValue({
			data: { status: true, state: 'CREATED', payment_url: 'https://pay.example.com' },
		});
	});

	// -------------------------------------------------------------------------
	// Test 1: BIN matches → Order.findByIdAndUpdate called with mrt_card_bin
	// -------------------------------------------------------------------------
	describe('Test 1: cardNumber present and BIN matches', () => {
		it('calls Order.findByIdAndUpdate with { mrt_card_bin: <entry> } when BIN matches', async () => {
			// Arrange: decryptJSON returns an originalText with a matching cardNumber
			decryptJSON.mockReturnValue({
				orderid: MOCK_ORDER_ID,
				cardNumber: CARD_WITH_MATCHING_BIN,
				pay_type: 'CARDS',
				card_number: CARD_WITH_MATCHING_BIN,
				card_type: 'CREDIT',
				card_name: 'Test User',
				exp_date: '12/26',
				card_cvv: '123',
				card_holder_name: 'Test User',
			});

			// lookupBinRange returns a match for our card
			lookupBinRange.mockReturnValue({ matched: true, entry: BIN_MATCHED_ENTRY });

			// Act
			await processHostedPageService(buildReq());

			// Assert: findByIdAndUpdate was called with the bin entry
			// Fire-and-forget — give the microtask queue a chance to flush
			await Promise.resolve();

			const findByIdUpdateCallsWithBin = Order.findByIdAndUpdate.mock.calls.filter(
				(call) => call[1] && call[1].mrt_card_bin !== undefined
			);
			expect(findByIdUpdateCallsWithBin.length).toBeGreaterThanOrEqual(1);
			expect(findByIdUpdateCallsWithBin[0][1]).toEqual({ mrt_card_bin: BIN_MATCHED_ENTRY });
		});
	});

	// -------------------------------------------------------------------------
	// Test 2: cardNumber present but BIN does NOT match → findByIdAndUpdate NOT
	//         called for mrt_card_bin
	// -------------------------------------------------------------------------
	describe('Test 2: cardNumber present but BIN does not match', () => {
		it('does NOT call Order.findByIdAndUpdate for mrt_card_bin when BIN has no match', async () => {
			// Arrange
			decryptJSON.mockReturnValue({
				orderid: MOCK_ORDER_ID,
				cardNumber: CARD_WITH_NO_MATCH_BIN,
				pay_type: 'CARDS',
				card_number: CARD_WITH_NO_MATCH_BIN,
				card_type: 'DEBIT',
				card_name: 'Test User',
				exp_date: '12/26',
				card_cvv: '456',
				card_holder_name: 'Test User',
			});

			// lookupBinRange returns no match
			lookupBinRange.mockReturnValue({ matched: false });

			// Act
			await processHostedPageService(buildReq());
			await Promise.resolve();

			// Assert: no findByIdAndUpdate call with mrt_card_bin
			const findByIdUpdateCallsWithBin = Order.findByIdAndUpdate.mock.calls.filter(
				(call) => call[1] && call[1].mrt_card_bin !== undefined
			);
			expect(findByIdUpdateCallsWithBin.length).toBe(0);
		});
	});

	// -------------------------------------------------------------------------
	// Test 3: cardNumber absent/null/empty → lookupBinRange is NOT called
	// -------------------------------------------------------------------------
	describe('Test 3: cardNumber absent/null/empty → lookupBinRange not called', () => {
		it('does NOT call lookupBinRange when originalText.cardNumber is undefined', async () => {
			decryptJSON.mockReturnValue({
				orderid: MOCK_ORDER_ID,
				// no cardNumber field — simulates a UPI payment
				upi_id: 'test@upi',
			});

			await processHostedPageService(buildReq());

			expect(lookupBinRange).not.toHaveBeenCalled();
		});

		it('does NOT call lookupBinRange when originalText.cardNumber is null', async () => {
			decryptJSON.mockReturnValue({
				orderid: MOCK_ORDER_ID,
				cardNumber: null,
			});

			await processHostedPageService(buildReq());

			expect(lookupBinRange).not.toHaveBeenCalled();
		});

		it('does NOT call lookupBinRange when originalText.cardNumber is empty string', async () => {
			decryptJSON.mockReturnValue({
				orderid: MOCK_ORDER_ID,
				cardNumber: '',
			});

			await processHostedPageService(buildReq());

			expect(lookupBinRange).not.toHaveBeenCalled();
		});
	});

	// -------------------------------------------------------------------------
	// Test 4: Order.findByIdAndUpdate rejects → catch handler absorbs the error,
	//         no uncaught rejection propagates — the service resolves normally
	// -------------------------------------------------------------------------
	describe('Test 4: Order.findByIdAndUpdate rejects → error is swallowed', () => {
		it('handles DB persist failure gracefully without throwing', async () => {
			decryptJSON.mockReturnValue({
				orderid: MOCK_ORDER_ID,
				cardNumber: CARD_WITH_MATCHING_BIN,
				pay_type: 'CARDS',
			});

			lookupBinRange.mockReturnValue({ matched: true, entry: BIN_MATCHED_ENTRY });

			// Simulate DB error for the mrt_card_bin persist call
			Order.findByIdAndUpdate = jest.fn().mockRejectedValue(new Error('DB connection error'));

			const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

			// Act — the service should resolve (the catch on the fire-and-forget absorbs the error)
			const result = await processHostedPageService(buildReq());

			// Allow the rejected promise's .catch() to run
			await Promise.resolve();

			// The function must have returned a result (not thrown)
			expect(result).toBeDefined();

			consoleErrorSpy.mockRestore();
		});
	});

	// -------------------------------------------------------------------------
	// Test 5: axios.post (NSL capture call) is always made regardless of BIN
	//         lookup outcome — match, no-match, or persist failure
	// -------------------------------------------------------------------------
	describe('Test 5: axios.post proceeds regardless of BIN lookup outcome', () => {
		it('calls axios.post when BIN matches', async () => {
			decryptJSON.mockReturnValue({
				orderid: MOCK_ORDER_ID,
				cardNumber: CARD_WITH_MATCHING_BIN,
				pay_type: 'CARDS',
			});
			lookupBinRange.mockReturnValue({ matched: true, entry: BIN_MATCHED_ENTRY });

			await processHostedPageService(buildReq());

			expect(axios.post).toHaveBeenCalledTimes(1);
		});

		it('calls axios.post when BIN has no match', async () => {
			decryptJSON.mockReturnValue({
				orderid: MOCK_ORDER_ID,
				cardNumber: CARD_WITH_NO_MATCH_BIN,
				pay_type: 'CARDS',
			});
			lookupBinRange.mockReturnValue({ matched: false });

			await processHostedPageService(buildReq());

			expect(axios.post).toHaveBeenCalledTimes(1);
		});

		it('calls axios.post when cardNumber is absent (non-card payment)', async () => {
			decryptJSON.mockReturnValue({
				orderid: MOCK_ORDER_ID,
				upi_id: 'test@upi',
			});

			await processHostedPageService(buildReq());

			expect(axios.post).toHaveBeenCalledTimes(1);
		});

		it('calls axios.post even when Order.findByIdAndUpdate (persist) rejects', async () => {
			decryptJSON.mockReturnValue({
				orderid: MOCK_ORDER_ID,
				cardNumber: CARD_WITH_MATCHING_BIN,
				pay_type: 'CARDS',
			});
			lookupBinRange.mockReturnValue({ matched: true, entry: BIN_MATCHED_ENTRY });

			// Make the persist reject
			Order.findByIdAndUpdate = jest.fn().mockRejectedValue(new Error('DB write error'));

			const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

			await processHostedPageService(buildReq());

			// Allow the fire-and-forget rejection to settle
			await Promise.resolve();

			expect(axios.post).toHaveBeenCalledTimes(1);

			consoleErrorSpy.mockRestore();
		});
	});
});
