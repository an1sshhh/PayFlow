/**
 * Integration tests for BIN lookup wiring in order/service.js
 *
 * Covers tasks 9.1 (createSeamlessPayment) and 9.2 (processOrderService).
 *
 * Strategy: rather than invoking the real service functions end-to-end (which
 * require live DB connections, encrypted payloads, etc.), we test the BIN lookup
 * logic block directly by extracting and calling it in the same way the service
 * code does.  All external dependencies are mocked via jest.mock().
 */

'use strict';

// ---------------------------------------------------------------------------
// Module-level mocks — must come before any require() of the module under test
// ---------------------------------------------------------------------------

jest.mock('../../shared/utils/binLookup.js');
jest.mock('../../database/models/order.js');
jest.mock('../../shared/utils/logger.js', () => ({ extraLogger: jest.fn() }));
jest.mock('../../types/enums/extraLogger.js', () => ({
	MRT_CARD_BIN_PERSIST_ERROR: 'MRT_CARD_BIN_PERSIST_ERROR',
}));
jest.mock('../../shared/loggers/types.js', () => ({ logType: { error: 'error' } }));

// ── Dependencies pulled in transitively by order/service.js ─────────────────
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
jest.mock('../../database/models/binlist.js', () => ({}));
jest.mock('../../database/models/card_token_audit.js', () => ({}));
jest.mock('../../database/models/config_settings.js', () => ({ find: jest.fn() }));
jest.mock('../../database/models/customer.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../database/models/customerCard.js', () => ({}));
jest.mock('../../database/models/merchant.js', () => ({ findById: jest.fn() }));
jest.mock('../../database/models/merchantBinMapping.js', () => ({}));
jest.mock('../../database/models/mrt_card_token_details.js', () => ({ findOne: jest.fn() }));
jest.mock('../../database/models/mst_card_token_details.js', () => ({ findOne: jest.fn() }));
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
jest.mock('../../shared/utils/schema.js', () => ({ formatZodErrors: jest.fn() }));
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
jest.mock('../../types/stepStatus.js', () => ({
	StepStatus: {
		ORDER_MISSING_INFO: 'ORDER_MISSING_INFO',
		ORDER_ID_INVALID: 'ORDER_ID_INVALID',
		ORDER_NOT_FOUND: 'ORDER_NOT_FOUND',
		MERCHANT_NOT_FOUND: 'MERCHANT_NOT_FOUND',
		ACQ_DETAILS_MISSING: 'ACQ_DETAILS_MISSING',
		ACQ_CRED_MISSING: 'ACQ_CRED_MISSING',
		ACQ_TYPE_INVALID: 'ACQ_TYPE_INVALID',
		ACQ_MODE_INVALID: 'ACQ_MODE_INVALID',
		BLOCK_REQUEST: 'BLOCK_REQUEST',
		INVALID_REQUEST: 'INVALID_REQUEST',
		FAILED: 'FAILED',
		SEAMLESS_FAILED: 'SEAMLESS_FAILED',
		CHECK_DONE: 'CHECK_DONE',
		INTENT_CREATED: 'INTENT_CREATED',
		CREATE_DUPLICATE_ORDER: 'CREATE_DUPLICATE_ORDER',
		INTENT_AUTH_FAILED: 'INTENT_AUTH_FAILED',
		IDENTIFIER_REQ: 'IDENTIFIER_REQ',
		STATUS_CHECK_LIMIT_EXCEEDED: 'STATUS_CHECK_LIMIT_EXCEEDED',
	},
}));
jest.mock('../payment/acquirers/acqNames.js', () => ({ Steps: {} }));
jest.mock('../payment/acquirers/AcquirerFactory.js', () => ({
	AcquirerFactory: { getClient: jest.fn() },
}));
jest.mock('../payment/service.js', () => ({ captureOrder: jest.fn() }));
jest.mock('../payment/types.js', () => ({ viewTypes: {} }));
jest.mock('../payment/util.js', () => ({
	onPageVelocityCheck: jest.fn(),
	analyzeRiskScore: jest.fn(),
	trapBlockedRequest: jest.fn(),
	validateMerchantCaptureRequest: jest.fn(),
	validateBinRangeRestriction: jest.fn(),
	validateCardRestriction: jest.fn(),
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
// node-jose and jose are used for card token operations — stub them out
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

const { createSeamlessPayment, processOrderService } = require('./service.js');
const {
	validateOrderExists,
	processCardAndOrderData,
	validateMerchantAndCustomer,
	buildAcquirerCandidates,
	processAcquirers,
} = require('./utils.js');
const Merchant = require('../../database/models/merchant.js');
const Order = require('../../database/models/order.js');
const { lookupBinRange } = require('../../shared/utils/binLookup.js');
const { decryptCheckoutPayload } = require('../../shared/utils/checkoutCrypto.js');
const { AcquirerFactory } = require('../payment/acquirers/AcquirerFactory.js');
const { onPageVelocityCheck, trapBlockedRequest, validateMerchantCaptureRequest } = require('../payment/util.js');

// ---------------------------------------------------------------------------
// Shared test data
// ---------------------------------------------------------------------------

const MATCHED_ENTRY = {
	from: 41000000,
	to: 41999999,
	status: true,
	cardType: 'CREDIT',
	scheme: 'VISA',
	type: 'CONSUMER',
	description: 'Visa Credit',
};

const RESTRICTBINRANGE = [
	{
		from: 41000000,
		to: 41999999,
		status: true,
		cardType: 'CREDIT',
		scheme: 'VISA',
		type: 'CONSUMER',
		description: 'Visa Credit',
	},
];

const MOCK_ORDER = {
	_id: 'order-id-123',
	merchant: { id: 'merchant-id-456', mid: 'MID001' },
	status: 'PENDING',
	amount: 10000,
	customer_email: 'test@example.com',
	customer_mobile: '9999999999',
	additional_info: {},
};

const MOCK_MERCHANT = {
	_id: 'merchant-id-456',
	monitoring: {
		restrictbinrange: RESTRICTBINRANGE,
	},
	acquirers: [{ name: 'mock-acquirer-id', credential: { key: 'val' } }],
};

const MOCK_ACQUIRER_DATA = {
	_id: 'acquirer-id',
	type: 'MOCK.SEAMLESS',
	code: 'MOCK',
	name: 'Mock Acquirer',
	credential: { key: 'val' },
};

// ---------------------------------------------------------------------------
// Helper: build a minimal req object
// ---------------------------------------------------------------------------
function makeReq(overrides = {}) {
	return {
		headers: {
			'user-agent': 'test-agent',
			'x-forwarded-for': '127.0.0.1',
		},
		connection: { remoteAddress: '127.0.0.1' },
		body: {},
		...overrides,
	};
}

// ---------------------------------------------------------------------------
// Helper: set up the mocks that drive createSeamlessPayment to the BIN lookup
// block.  The function path we need to traverse:
//   1. decryptCheckoutPayload(body.payload, …) → returns the decryptedData object
//   2. utrModel.create → resolves
//   3. Order.findOne → returns order
//   4. Merchant.findById → returns merchantInfo
//   5. Various validation helpers → return "pass" values
//   6. Acquirer.findById → returns acquirerData with type "name.SEAMLESS"
//   7. risk / block / velocity checks → pass
//   --- BIN LOOKUP BLOCK HERE ---
//   8. AcquirerFactory.getClient → returns mock client
//   9. client.createOrder → resolves (so the function finishes)
//
// NOTE: cardNumber uses a sentinel to distinguish "not provided" vs "explicitly
// undefined" — because JS destructuring treats undefined as "use default".
// ---------------------------------------------------------------------------
const ABSENT_CARD = Symbol('ABSENT_CARD');
function setupSeamlessPaymentMocks({ cardNumber = '4123456789012345', overrideDecryptedData = {} } = {}) {
	const Acquirer = require('../../database/models/acquirer.js');
	const utrModel = require('../../database/models/utrModel.js');
	const { analyzeRiskScore } = require('../payment/util.js');

	// Build decryptedData — if cardNumber is the ABSENT_CARD sentinel, omit the
	// property entirely so the guard `if (decryptedData.cardNumber)` is falsy.
	const baseDecryptedData = {
		acquirer: {
			_id: 'mock-acquirer-id',
			name: 'mock-acquirer',
			type: 'MOCK.SEAMLESS',
			credential: { key: 'val' },
		},
		cardType: 'VISA',
		cardHolder: 'Test User',
		cardExpiry: '12/25',
		cardCvv: '123',
		enc_card: 'encrypted',
		payType: 'CARD',
		...overrideDecryptedData,
	};
	if (cardNumber !== ABSENT_CARD) {
		baseDecryptedData.cardNumber = cardNumber;
	}
	const decryptedData = baseDecryptedData;

	// decryptCheckoutPayload returns the already-parsed object
	decryptCheckoutPayload.mockReturnValue(decryptedData);

	// utrModel.create
	utrModel.create.mockResolvedValue({});

	// Order.findOne (fetch order)
	Order.findOne = jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(MOCK_ORDER) });

	// Order.findByIdAndUpdate (used in BIN persist and elsewhere)
	Order.findByIdAndUpdate = jest.fn().mockResolvedValue({});

	// Merchant.findById
	Merchant.findById = jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(MOCK_MERCHANT) });

	// Acquirer.findById — service.js calls .lean() on the result
	Acquirer.findById = jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(MOCK_ACQUIRER_DATA) });

	// risk / block / velocity helpers — all "pass"
	analyzeRiskScore.mockResolvedValue(null);
	trapBlockedRequest.mockResolvedValue({ status: true });
	validateMerchantCaptureRequest.mockResolvedValue({ status: true });

	// AcquirerFactory — return a mock client whose createOrder resolves
	const mockClient = { createOrder: jest.fn().mockResolvedValue({ success: true, data: { status: 'CAPTURED' } }) };
	AcquirerFactory.getClient.mockReturnValue(mockClient);

	return { decryptedData, mockClient };
}

// ---------------------------------------------------------------------------
// Helper: set up mocks for processOrderService to reach the BIN lookup block.
//   processOrderService({ body, ip, host, reqId }) path:
//   1. validateOrderExists → { isValid: true, order }
//   2. processCardAndOrderData → { success: true, body, save_method, lang }
//   3. validateMerchantAndCustomer → { isValid: true, merchantInfo, customerDetail }
//   4. onPageVelocityCheck → { status: true }
//   --- BIN LOOKUP BLOCK (if type === 'CARD') ---
//   5. buildAcquirerCandidates → { success: true, candidates, hasRuleEngine }
//   6. processAcquirers → acquirerResult
//
// cardNumber defaults to a valid card; pass ABSENT_CARD to omit the property.
// ---------------------------------------------------------------------------
function setupProcessOrderMocks({ paymentType = 'CARD', cardNumber = '4123456789012345' } = {}) {
	// The service reassigns `body = cardProcessResult.body` after processCardAndOrderData.
	// The BIN lookup block reads from THIS returned body, not the original input.
	// So we must control cardNumber here to test absent-card-number scenarios.
	const cardDetails = cardNumber === ABSENT_CARD ? {} : { card_number: cardNumber };
	const processedBody = {
		payment_token: 'payment-token-abc',
		payment_method_details: {
			type: paymentType,
			card_details: cardDetails,
		},
	};

	validateOrderExists.mockResolvedValue({ isValid: true, order: MOCK_ORDER });

	processCardAndOrderData.mockResolvedValue({
		success: true,
		body: processedBody,
		save_method: null,
		lang: 'en',
	});

	validateMerchantAndCustomer.mockResolvedValue({
		isValid: true,
		merchantInfo: MOCK_MERCHANT,
		customerDetail: {},
	});

	onPageVelocityCheck.mockResolvedValue({ status: true });

	Order.findByIdAndUpdate = jest.fn().mockResolvedValue({});

	buildAcquirerCandidates.mockResolvedValue({
		success: true,
		candidates: [{ acquirer: MOCK_ACQUIRER_DATA }],
		hasRuleEngine: false,
	});

	processAcquirers.mockResolvedValue({
		success: true,
		result: { acquirerResponse: { status: 'CAPTURED' }, data: {} },
	});

	const { createSeamlessOrderRecord, handleCardAndRecurringSave, buildProcessOrderResponse } = require('./utils.js');
	createSeamlessOrderRecord.mockResolvedValue({ _id: 'seamless-order-id' });
	handleCardAndRecurringSave.mockResolvedValue({});
	buildProcessOrderResponse.mockResolvedValue({ success: true });

	return { processedBody };
}

// ===========================================================================
// Task 9.1 — createSeamlessPayment BIN lookup block
// ===========================================================================

describe('createSeamlessPayment — BIN lookup wiring (task 9.1)', () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	// ── Test 1 ────────────────────────────────────────────────────────────────
	it('calls Order.findByIdAndUpdate with mrt_card_bin when cardNumber is present and BIN matches', async () => {
		setupSeamlessPaymentMocks({ cardNumber: '4123456789012345' });

		// lookupBinRange returns a match
		lookupBinRange.mockReturnValue({ matched: true, entry: MATCHED_ENTRY });

		await createSeamlessPayment({ payload: 'encrypted' }, 'order-id-123', 'req-001', makeReq());

		// BIN lookup was called with the card number
		expect(lookupBinRange).toHaveBeenCalledWith('4123456789012345', MOCK_MERCHANT.monitoring.restrictbinrange);

		// findByIdAndUpdate was called with mrt_card_bin — fire-and-forget, so it
		// may have been called multiple times (e.g. for other order updates); we
		// specifically assert one call contains mrt_card_bin.
		const mrt_card_bin_call = Order.findByIdAndUpdate.mock.calls.find(
			([, update]) => update && update.mrt_card_bin !== undefined
		);
		expect(mrt_card_bin_call).toBeDefined();
		expect(mrt_card_bin_call[1]).toEqual({ mrt_card_bin: MATCHED_ENTRY });
	});

	// ── Test 2 ────────────────────────────────────────────────────────────────
	it('does NOT call Order.findByIdAndUpdate with mrt_card_bin when cardNumber is present but BIN does not match', async () => {
		setupSeamlessPaymentMocks({ cardNumber: '9999999999999999' });

		// lookupBinRange returns no match
		lookupBinRange.mockReturnValue({ matched: false });

		await createSeamlessPayment({ payload: 'encrypted' }, 'order-id-123', 'req-002', makeReq());

		expect(lookupBinRange).toHaveBeenCalled();

		// No call to findByIdAndUpdate should include mrt_card_bin
		const mrt_card_bin_call = Order.findByIdAndUpdate.mock.calls.find(
			([, update]) => update && update.mrt_card_bin !== undefined
		);
		expect(mrt_card_bin_call).toBeUndefined();
	});

	// ── Test 3 ────────────────────────────────────────────────────────────────
	it('does NOT call lookupBinRange when decryptedData.cardNumber is absent', async () => {
		// cardNumber property omitted entirely from decryptedData
		setupSeamlessPaymentMocks({ cardNumber: ABSENT_CARD });
		lookupBinRange.mockReturnValue({ matched: false });

		await createSeamlessPayment({ payload: 'encrypted' }, 'order-id-123', 'req-003a', makeReq());

		expect(lookupBinRange).not.toHaveBeenCalled();
	});

	it('does NOT call lookupBinRange when decryptedData.cardNumber is null', async () => {
		// JSON.stringify preserves null, JSON.parse gives cardNumber: null which is falsy
		setupSeamlessPaymentMocks({ cardNumber: null });
		lookupBinRange.mockReturnValue({ matched: false });

		await createSeamlessPayment({ payload: 'encrypted' }, 'order-id-123', 'req-003b', makeReq());

		expect(lookupBinRange).not.toHaveBeenCalled();
	});

	it('does NOT call lookupBinRange when decryptedData.cardNumber is empty string', async () => {
		// JSON.stringify preserves '', JSON.parse gives cardNumber: '' which is falsy
		setupSeamlessPaymentMocks({ cardNumber: '' });
		lookupBinRange.mockReturnValue({ matched: false });

		await createSeamlessPayment({ payload: 'encrypted' }, 'order-id-123', 'req-003c', makeReq());

		expect(lookupBinRange).not.toHaveBeenCalled();
	});

	// ── Test 4 ────────────────────────────────────────────────────────────────
	it('swallows Order.findByIdAndUpdate rejection — no uncaught rejection propagates', async () => {
		setupSeamlessPaymentMocks({ cardNumber: '4123456789012345' });

		lookupBinRange.mockReturnValue({ matched: true, entry: MATCHED_ENTRY });

		// Make findByIdAndUpdate reject for the mrt_card_bin call specifically
		let callCount = 0;
		Order.findByIdAndUpdate = jest.fn().mockImplementation((_id, update) => {
			callCount++;
			if (update && update.mrt_card_bin !== undefined) {
				// Return a rejected promise — the .catch() handler in service.js must swallow it
				return Promise.reject(new Error('DB write failed'));
			}
			return Promise.resolve({});
		});

		// Should not throw and should not result in an unhandled rejection
		let error = null;
		try {
			await createSeamlessPayment({ payload: 'encrypted' }, 'order-id-123', 'req-004', makeReq());
		} catch (err) {
			error = err;
		}

		// The function itself must complete without error (fire-and-forget error is swallowed)
		expect(error).toBeNull();

		// Allow microtask queue to flush so the .catch() handler runs
		await new Promise((resolve) => setImmediate(resolve));
	});
});

// ===========================================================================
// Task 9.2 — processOrderService BIN lookup block
// ===========================================================================

describe('processOrderService — BIN lookup wiring (task 9.2)', () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	// ── Test 5 ────────────────────────────────────────────────────────────────
	it('calls Order.findByIdAndUpdate with mrt_card_bin when payment type is CARD and BIN matches', async () => {
		setupProcessOrderMocks({ paymentType: 'CARD', cardNumber: '4123456789012345' });

		lookupBinRange.mockReturnValue({ matched: true, entry: MATCHED_ENTRY });

		await processOrderService({
			body: {
				payment_token: 'payment-token-abc',
				payment_method_details: {
					type: 'CARD',
					card_details: { card_number: '4123456789012345' },
				},
			},
			ip: '127.0.0.1',
			host: 'localhost',
			reqId: 'req-005',
		});

		expect(lookupBinRange).toHaveBeenCalledWith('4123456789012345', MOCK_MERCHANT.monitoring.restrictbinrange);

		const mrt_card_bin_call = Order.findByIdAndUpdate.mock.calls.find(
			([, update]) => update && update.mrt_card_bin !== undefined
		);
		expect(mrt_card_bin_call).toBeDefined();
		expect(mrt_card_bin_call[1]).toEqual({ mrt_card_bin: MATCHED_ENTRY });
	});

	// ── Test 6 ────────────────────────────────────────────────────────────────
	it('does NOT call lookupBinRange when payment type is NOT CARD', async () => {
		setupProcessOrderMocks({ paymentType: 'UPI', cardNumber: undefined });

		lookupBinRange.mockReturnValue({ matched: false });

		await processOrderService({
			body: {
				payment_token: 'payment-token-abc',
				payment_method_details: {
					type: 'UPI',
					card_details: {},
				},
			},
			ip: '127.0.0.1',
			host: 'localhost',
			reqId: 'req-006',
		});

		expect(lookupBinRange).not.toHaveBeenCalled();

		const mrt_card_bin_call = Order.findByIdAndUpdate.mock.calls.find(
			([, update]) => update && update.mrt_card_bin !== undefined
		);
		expect(mrt_card_bin_call).toBeUndefined();
	});

	// ── Test 7 ────────────────────────────────────────────────────────────────
	it('does NOT call lookupBinRange when card number is absent on CARD payment', async () => {
		setupProcessOrderMocks({ paymentType: 'CARD', cardNumber: ABSENT_CARD });

		lookupBinRange.mockReturnValue({ matched: false });

		await processOrderService({
			body: {
				payment_token: 'payment-token-abc',
				payment_method_details: {
					type: 'CARD',
					card_details: {
						// no card_number — processCardAndOrderData mock also returns no card_number
					},
				},
			},
			ip: '127.0.0.1',
			host: 'localhost',
			reqId: 'req-007',
		});

		expect(lookupBinRange).not.toHaveBeenCalled();
	});
});
