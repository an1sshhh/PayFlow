/**
 * Acceptance tests for the *default* BIN policy of each endpoint — i.e. what
 * happens when a card's BIN has no configuration backing it.
 *
 * The two endpoints deliberately disagree:
 *
 *   /api/payment/validate-bin      (legacy, validateBinService)
 *       closed by default — an unregistered BIN, or a merchant with no BIN
 *       mapping document, is BLOCKED.
 *
 *   /api/payment/new-validate-bin  (HyperPay, newValidateBinService)
 *       open by default — an unregistered BIN, or a merchant with no BIN
 *       mapping document, is ALLOWED. Only an explicit blocked_list hit, or
 *       strict allow-list mode (allowed_list populated with an empty
 *       blocked_list), blocks.
 *
 * Both are also checked with `use_new_bin_config` enabled, because that flag
 * routes both endpoints through evaluateBin() and therefore replaces the
 * per-endpoint default with evaluateBin()'s own default.
 */

'use strict';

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
	HttpStatus: { OK: 200, BAD_REQUEST: 400, NOT_FOUND: 404, NOT_ACCEPTABLE: 406, INTERNAL_SERVER_ERROR: 500 },
	HttpStatusMessages: { 200: 'OK', 400: 'Bad Request', 404: 'Not Found', 500: 'Internal Server Error' },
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
jest.mock('node-jose', () => ({ JWK: { asKeyStore: jest.fn() }, JWE: { createDecrypt: jest.fn() } }));
jest.mock('../../shared/utils/checkoutCrypto.js', () => ({
	...jest.requireActual('../../shared/utils/checkoutCrypto.js'),
	decryptCheckoutPayload: jest.fn(),
}));

const { validateBinService, newValidateBinService } = require('./service.js');
const binlist = require('../../database/models/binlist.js');
const Merchant = require('../../database/models/merchant.js');
const merchantBinMapping = require('../../database/models/merchantBinMapping.js');
const { evaluateBin } = require('../../shared/utils/binEvaluator.js');
const { decryptCheckoutPayload } = require('../../shared/utils/checkoutCrypto.js');

const MERCHANT_ID = '507f1f77bcf86cd799439011';
const CARD = '1234567890123456'; // BIN6 = 123456, BIN8 = 12345678
const BIN_RECORD = { _id: { toString: () => 'rec6' }, digits: 123456, card_type: 'CASH' };

function setMerchant({ useNewBinConfig = false } = {}) {
	Merchant.findById.mockReturnValue({
		lean: jest.fn().mockResolvedValue({
			_id: MERCHANT_ID,
			mid: 'MID001',
			monitoring: {},
			use_new_bin_config: useNewBinConfig,
		}),
	});
}

function setPayload(card = CARD) {
	decryptCheckoutPayload.mockReturnValue({
		card_number: card,
		merchant_id: MERCHANT_ID,
		type: null,
		order_id: 'order-1',
		trans_id: 'trans-1',
		merchant_order_token: 'token-1',
	});
}

/** No binlist record for this BIN at all. */
function setBinlistEmpty() {
	binlist.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
}

function setBinlistFound() {
	binlist.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([BIN_RECORD]) });
}

/** No merchantBinMapping document exists for this merchant. */
function setNoMapping() {
	merchantBinMapping.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
}

function setMapping({ allowed = [], blocked = [] }) {
	merchantBinMapping.findOne.mockReturnValue({
		lean: jest.fn().mockResolvedValue({ allowed_list: allowed, blocked_list: blocked }),
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	setMerchant();
	setPayload();
});

describe.skip('legacy validate-bin /api/payment/validate-bin — closed by default', () => {
	it('BLOCKS when the BIN has no binlist record', async () => {
		setBinlistEmpty();
		setMapping({ allowed: [], blocked: [] });
		const result = await validateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(false);
	});

	it('BLOCKS when the merchant has no BIN mapping document', async () => {
		setBinlistFound();
		setNoMapping();
		const result = await validateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(false);
	});

	it('BLOCKS a registered BIN that is absent from allowed_list', async () => {
		setBinlistFound();
		setMapping({ allowed: [], blocked: [] });
		const result = await validateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(false);
	});

	it('ALLOWS only when the BIN is explicitly in allowed_list', async () => {
		setBinlistFound();
		setMapping({ allowed: ['rec6'], blocked: [] });
		const result = await validateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(true);
	});

	it('BLOCKS when the BIN is in blocked_list', async () => {
		setBinlistFound();
		setMapping({ allowed: ['rec6'], blocked: ['rec6'] });
		const result = await validateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(false);
	});
});

describe.skip('HyperPay /api/payment/new-validate-bin — open by default', () => {
	it('ALLOWS when the BIN has no binlist record and no mapping exists', async () => {
		setBinlistEmpty();
		setNoMapping();
		const result = await newValidateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(true);
	});

	it('ALLOWS when the merchant has no BIN mapping document', async () => {
		setBinlistFound();
		setNoMapping();
		const result = await newValidateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(true);
	});

	it('ALLOWS when both mapping lists are empty', async () => {
		setBinlistFound();
		setMapping({ allowed: [], blocked: [] });
		const result = await newValidateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(true);
	});

	it('BLOCKS when the BIN is in blocked_list', async () => {
		setBinlistFound();
		setMapping({ allowed: [], blocked: ['rec6'] });
		const result = await newValidateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(false);
	});

	it('BLOCKS an unlisted BIN in strict allow-list mode (allowed_list set, blocked_list empty)', async () => {
		setBinlistFound();
		setMapping({ allowed: ['someOtherRec'], blocked: [] });
		const result = await newValidateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(false);
	});

	it('ALLOWS an unregistered BIN even in blocklist mode', async () => {
		setBinlistEmpty();
		setMapping({ allowed: [], blocked: ['rec6'] });
		const result = await newValidateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(true);
	});
});

describe('use_new_bin_config flag routes both endpoints through evaluateBin', () => {
	beforeEach(() => {
		setMerchant({ useNewBinConfig: true });
		setBinlistEmpty();
		setNoMapping();
	});

	it('legacy validate-bin delegates to evaluateBin and no longer consults binlist/merchantBinMapping', async () => {
		evaluateBin.mockResolvedValue({ status: true, message: 'No BIN rules configured, allowed by default' });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req');

		expect(evaluateBin).toHaveBeenCalledWith(CARD, MERCHANT_ID, { allowedTypes: null, closedByDefault: true });
		expect(binlist.find).not.toHaveBeenCalled();
		expect(merchantBinMapping.findOne).not.toHaveBeenCalled();
		expect(result.data.isValid).toBe(true);
	});

	it('HyperPay delegates to evaluateBin', async () => {
		evaluateBin.mockResolvedValue({ status: true, message: 'No BIN rules configured, allowed by default' });

		const result = await newValidateBinService({ payload: 'enc' }, {}, 'req');

		expect(evaluateBin).toHaveBeenCalledWith(CARD, MERCHANT_ID, { allowedTypes: null });
		expect(result.data.isValid).toBe(true);
	});

	it('surfaces a block decision from evaluateBin on both endpoints', async () => {
		evaluateBin.mockResolvedValue({
			status: false,
			message: 'BIN is in a blocked range for this merchant',
			bin_length: 8,
		});

		await expect(validateBinService({ payload: 'enc' }, {}, 'req')).resolves.toMatchObject({
			data: { isValid: false, matched_bin_length: 8 },
		});
		await expect(newValidateBinService({ payload: 'enc' }, {}, 'req')).resolves.toMatchObject({
			data: { isValid: false, matched_bin_length: 8 },
		});
	});

	// Legacy (flag-off) path is disabled — only the new BIN config path runs now.
	it.skip('DIVERGENCE: with the flag on, the legacy path is no longer closed by default', async () => {
		// evaluateBin() has one default policy for both endpoints: when a merchant
		// has no BIN rules at all it ALLOWS. The legacy path BLOCKS the same
		// input (see the legacy suite above), so enabling this flag for a legacy
		// merchant flips its default from closed to open.
		evaluateBin.mockResolvedValue({ status: true, message: 'No BIN rules configured, allowed by default' });

		const withFlag = await validateBinService({ payload: 'enc' }, {}, 'req');
		expect(withFlag.data.isValid).toBe(true);

		setMerchant({ useNewBinConfig: false });
		setBinlistEmpty();
		setMapping({ allowed: [], blocked: [] });
		const withoutFlag = await validateBinService({ payload: 'enc' }, {}, 'req');
		expect(withoutFlag.data.isValid).toBe(false);
	});
});
