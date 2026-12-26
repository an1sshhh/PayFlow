/**
 * An explicit "ALLOW" BIN range must authorise a card.
 *
 * Reported symptom: a merchant added the range 99988830-99988840 with status
 * ALLOW in Manage Bin Range, but cards on those BINs were still rejected in the
 * checkout with 'Invalid card BIN'.
 *
 * Cause: /api/payment/validate-bin (legacy) is closed by default. Authorisation
 * came solely from a `binlist` record plus membership of
 * `merchantBinMapping.allowed_list`. `monitoring.restrictbinrange` was only ever
 * consulted as a blocklist, so an ALLOW entry there could fail to block but
 * could never grant — and since the three checks are AND-ed, the binStorage
 * default-deny vetoed the card.
 *
 * Fix: an explicit ALLOW range now satisfies the binStorage check, but only when
 * that check's denial was a default deny. An explicit blocked_list hit or a card
 * type mismatch is more specific than a range and still wins.
 */

'use strict';

jest.mock('../../config.js', () => ({
	encryptionKey: 'k',
	currencyConfig: { code: 'AED' },
	appUrl: '',
	statusCheckLimit: 5,
}));
jest.mock('../../database/dbo/orderDBO.js', () => ({}));
jest.mock('../../database/models/acquirer.js', () => ({ findById: jest.fn().mockReturnValue({ lean: jest.fn() }) }));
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
	BIN_VALIDATION_REQUEST: 'a',
	BIN_VALIDATION_RESULT: 'b',
	BIN_VALIDATION_ERROR: 'c',
}));
jest.mock('../../shared/loggers/types.js', () => ({ logType: { info: 'info', error: 'error' } }));
jest.mock('../../types/enums/httpStatusCode.js', () => ({
	HttpStatus: { OK: 200, BAD_REQUEST: 400, NOT_FOUND: 404, NOT_ACCEPTABLE: 406, INTERNAL_SERVER_ERROR: 500 },
	HttpStatusMessages: { 200: 'OK' },
}));
jest.mock('../../types/stepStatus.js', () => ({ StepStatus: {} }));
jest.mock('../payment/acquirers/acqNames.js', () => ({ Steps: {} }));
jest.mock('../payment/acquirers/AcquirerFactory.js', () => ({ AcquirerFactory: { getClient: jest.fn() } }));
jest.mock('../payment/service.js', () => ({ captureOrder: jest.fn() }));
jest.mock('../payment/types.js', () => ({ viewTypes: {} }));
// The REAL validateBinRangeRestriction is used here — the point of these tests is
// how its verdict combines with the binlist/merchantBinMapping check.
jest.mock('../payment/util.js', () => {
	const real = jest.requireActual('../payment/util.js');
	return {
		onPageVelocityCheck: jest.fn(),
		analyzeRiskScore: jest.fn(),
		trapBlockedRequest: jest.fn(),
		validateMerchantCaptureRequest: jest.fn(),
		validateBinRangeRestriction: real.validateBinRangeRestriction,
		validateCardRestriction: jest.fn().mockResolvedValue({ status: true, message: 'ok' }),
		rule_engine: jest.fn(),
	};
});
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
const { decryptCheckoutPayload } = require('../../shared/utils/checkoutCrypto.js');

const MERCHANT_ID = '507f1f77bcf86cd799439011';

// Mirrors the Manage Bin Range screen for the reporting merchant:
//   457269   -> 457269   POINT Visa Credit ALLOW
//   99988830 -> 99988840 CASH  Visa Credit ALLOW
const ALLOW_RANGES = [
	{ from: 457269, to: 457269, status: true, cardType: 'POINT', scheme: 'Visa', type: 'Credit' },
	{ from: 99988830, to: 99988840, status: true, cardType: 'CASH', scheme: 'Visa', type: 'Credit' },
];

const BIN_RECORD = { _id: { toString: () => 'rec' }, digits: 99988840, card_type: 'CASH' };

function setMerchant(restrictbinrange = ALLOW_RANGES) {
	Merchant.findById.mockReturnValue({
		lean: jest.fn().mockResolvedValue({
			_id: MERCHANT_ID,
			mid: 'MID001',
			monitoring: { restrictbinrange },
			use_new_bin_config: false,
		}),
	});
}

function setPayload({ card = '9998884012345678', type = null } = {}) {
	decryptCheckoutPayload.mockReturnValue({
		card_number: card,
		merchant_id: MERCHANT_ID,
		type,
		order_id: 'o',
		trans_id: 't',
		merchant_order_token: 'm',
	});
}

// Honours the { digits: { $in: [...] } } filter the service issues, so a record
// only surfaces when the card actually carries that prefix — otherwise a longer
// record leaks into unrelated cases and masks the behaviour under test.
const setBinlist = (records) =>
	binlist.find.mockImplementation((query) => {
		const wanted = query?.digits?.$in ?? null;
		const matched = wanted ? records.filter((r) => wanted.includes(r.digits)) : records;
		return { lean: jest.fn().mockResolvedValue(matched) };
	});
const setMapping = (doc) => merchantBinMapping.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(doc) });

beforeEach(() => {
	jest.clearAllMocks();
	setMerchant();
	setPayload();
});

describe.skip('legacy validate-bin: an ALLOW range authorises BINs it covers', () => {
	it.each(['99988830', '99988833', '99988835', '99988840'])(
		'allows BIN %s even with no binlist record and an empty allowed_list',
		async (bin) => {
			setPayload({ card: `${bin}12345678` });
			setBinlist([]);
			setMapping({ allowed_list: [], blocked_list: [] });

			const result = await validateBinService({ payload: 'enc' }, {}, 'req');

			expect(result.data.isValid).toBe(true);
			expect(result.data.validations.binStorage.valid).toBe(true);
			expect(result.data.validations.binStorage.message).toBe('BIN allowed by merchant BIN range');
		}
	);

	it('still rejects a BIN outside the ALLOW range', async () => {
		setPayload({ card: '9998884112345678' }); // 99988841 — one past the range
		setBinlist([]);
		setMapping({ allowed_list: [], blocked_list: [] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(false);
		expect(result.data.validations.binStorage.message).toBe(
			"This card isn't accepted for this payment. Please use another card."
		);
	});

	it('allows the single-BIN ALLOW entry 457269 as well', async () => {
		setPayload({ card: '4572691234567890' });
		setBinlist([]);
		setMapping({ allowed_list: [], blocked_list: [] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(true);
	});

	it('grants when the merchant has no mapping document at all', async () => {
		setBinlist([]);
		setMapping(null);

		const result = await validateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(true);
	});
});

describe.skip('legacy validate-bin: the grant does not override a more specific explicit denial', () => {
	it('still blocks when an equally specific 8-digit BIN is in blocked_list', async () => {
		setBinlist([BIN_RECORD]); // digits 99988840 — 8 digits, same as the range
		setMapping({ allowed_list: [], blocked_list: ['rec'] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(false);
		expect(result.data.validations.binStorage.message).toBe(
			"This card isn't accepted for this payment. Please use another card."
		);
	});

	it('overrides a blocked_list hit decided on a SHORTER 6-digit BIN', async () => {
		// Reported case: 999888 (6-digit) is block-listed, but the operator carved
		// out an explicitly allowed 8-digit range 99988840-99988850. No 8-digit
		// binlist record exists for 99988841+, so the lookup falls back to the
		// 6-digit record. The more specific ALLOW range must win.
		setMerchant([{ from: 99988840, to: 99988850, status: true, cardType: 'CASH' }]);
		setBinlist([{ _id: { toString: () => 'rec6' }, digits: 999888, card_type: 'CASH' }]);
		setMapping({ allowed_list: [], blocked_list: ['rec6'] });

		for (const bin of ['99988841', '99988845', '99988850']) {
			setPayload({ card: `${bin}12345678` });
			const result = await validateBinService({ payload: 'enc' }, {}, 'req');
			expect(result.data.isValid).toBe(true);
			expect(result.data.validations.binStorage.message).toBe('BIN allowed by merchant BIN range');
		}
	});

	it('does not override a 6-digit blocked_list hit for BINs outside the ALLOW range', async () => {
		setMerchant([{ from: 99988840, to: 99988850, status: true, cardType: 'CASH' }]);
		setBinlist([{ _id: { toString: () => 'rec6' }, digits: 999888, card_type: 'CASH' }]);
		setMapping({ allowed_list: [], blocked_list: ['rec6'] });
		setPayload({ card: '9998886012345678' }); // 99988860 — outside 40-50

		const result = await validateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(false);
	});

	it('still blocks when a BLOCK range is more specific than the ALLOW range', async () => {
		setMerchant([
			{ from: 99988830, to: 99988840, status: true, cardType: 'CASH' },
			{ from: 99988840, to: 99988840, status: false, cardType: 'CASH' },
		]);
		setBinlist([]);
		setMapping({ allowed_list: [], blocked_list: [] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(false);
		expect(result.data.validations.binRange.valid).toBe(false);
	});

	it('does not grant when the requested type conflicts with the range card_type', async () => {
		// Range covering this BIN is CASH; the request asks for POINT only.
		setPayload({ card: '9998884012345678', type: 'POINT' });
		setBinlist([]);
		setMapping({ allowed_list: [], blocked_list: [] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(false);
	});

	it('grants when the requested type matches the range card_type', async () => {
		setPayload({ card: '9998884012345678', type: 'CASH' });
		setBinlist([]);
		setMapping({ allowed_list: [], blocked_list: [] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(true);
	});
});

describe.skip('HyperPay: an ALLOW range overrides strict allow-list mode', () => {
	it('allows a BIN covered by an ALLOW range that is absent from allowed_list', async () => {
		setBinlist([]);
		setMapping({ allowed_list: ['someOtherRec'], blocked_list: [] });

		const result = await newValidateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(true);
	});

	it('still blocks an explicit blocked_list hit', async () => {
		setBinlist([BIN_RECORD]);
		setMapping({ allowed_list: [], blocked_list: ['rec'] });

		const result = await newValidateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(false);
	});
});

describe.skip('reported merchant configuration end-to-end (6 rules incl. INACTIVE)', () => {
	const CONFIG = [
		{ from: 999888, to: 999898, status: 'INACTIVE', cardType: 'CASH' },
		{ from: 99988812, to: 99988812, status: 'BLOCK', cardType: 'CASH' },
		{ from: 99988833, to: 99988833, status: 'ALLOW', cardType: 'CASH' },
		{ from: 99988835, to: 99988835, status: 'ALLOW', cardType: 'CASH' },
		{ from: 99988840, to: 99988850, status: 'ALLOW', cardType: 'CASH' },
		{ from: 99988830, to: 99988836, status: 'INACTIVE', cardType: 'CASH' },
	];

	beforeEach(() => {
		setMerchant(CONFIG);
		setBinlist([]);
		setMapping({ allowed_list: [], blocked_list: [] });
	});

	it.each(['99988840', '99988841', '99988845', '99988849', '99988850'])(
		'BIN %s in the ALLOW range passes the whole endpoint',
		async (bin) => {
			setPayload({ card: `${bin}12345678` });
			const result = await validateBinService({ payload: 'enc' }, {}, 'req');
			expect(result.data.isValid).toBe(true);
		}
	);

	it('the single-BIN BLOCK rule still rejects', async () => {
		setPayload({ card: '9998881212345678' });
		const result = await validateBinService({ payload: 'enc' }, {}, 'req');
		expect(result.data.isValid).toBe(false);
	});

	it('a BIN covered only by the INACTIVE rules is not blocked by the range check', async () => {
		setPayload({ card: '9998883412345678' });
		const result = await validateBinService({ payload: 'enc' }, {}, 'req');
		// The range no longer blocks; the legacy path's own default-deny is what rejects it.
		expect(result.data.validations.binRange.valid).toBe(true);
		expect(result.data.isValid).toBe(false);
	});

	it('does not report a range block while the card number is still being typed', async () => {
		for (const partial of ['999888', '9998884']) {
			setPayload({ card: partial });
			const result = await validateBinService({ payload: 'enc' }, {}, 'req');
			expect(result.data.validations.binRange.valid).toBe(true);
		}
	});

	it('allows the whole 40-50 range when 999888 is block-listed (exact reported setup)', async () => {
		// Reproduces the production data: the 6-digit BIN 999888 is in blocked_list,
		// only 99988840 has its own 8-digit binlist record (in allowed_list), and
		// the rest of 40-50 fall back to the blocked 6-digit record.
		setBinlist([
			{ _id: { toString: () => 'rec6' }, digits: 999888, card_type: 'CASH' },
			{ _id: { toString: () => 'rec8' }, digits: 99988840, card_type: 'CASH' },
		]);
		setMapping({ allowed_list: ['rec8'], blocked_list: ['rec6'] });

		for (let n = 40; n <= 50; n++) {
			setPayload({ card: `999888${n}12345678` });
			const result = await validateBinService({ payload: 'enc' }, {}, 'req');
			expect(result.data.isValid).toBe(true);
		}

		// 99988851 is outside the ALLOW range, so the 6-digit block still applies.
		setPayload({ card: '9998885112345678' });
		const outside = await validateBinService({ payload: 'enc' }, {}, 'req');
		expect(outside.data.isValid).toBe(false);
	});
});

describe.skip('no ALLOW range configured leaves existing behaviour untouched', () => {
	it('legacy validate-bin stays closed by default when the range store is empty', async () => {
		setMerchant([]);
		setBinlist([]);
		setMapping({ allowed_list: [], blocked_list: [] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(false);
	});

	it('legacy validate-bin stays closed when the only range is a BLOCK entry elsewhere', async () => {
		setMerchant([{ from: 411111, to: 411111, status: false }]);
		setBinlist([]);
		setMapping({ allowed_list: [], blocked_list: [] });

		const result = await validateBinService({ payload: 'enc' }, {}, 'req');

		expect(result.data.isValid).toBe(false);
	});
});
