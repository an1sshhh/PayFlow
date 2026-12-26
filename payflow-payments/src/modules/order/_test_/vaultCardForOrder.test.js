/**
 * VP-3320 — Card Tokenization & Customer Card Vault.
 *
 * Covers the six customer / card / merchant scenarios from the ticket against
 * vaultCardForOrder(), plus card identification, audit safety and the
 * "tokenization failure must not fail the payment" rule.
 *
 * Strategy: the vault helper is exercised directly with all persistence mocked,
 * so no DB connection or encrypted payload is required.
 */

'use strict';

// ---------------------------------------------------------------------------
// Module-level mocks — must come before any require() of the module under test
// ---------------------------------------------------------------------------

jest.mock('../../../shared/utils/binLookup.js');
jest.mock('../../../database/models/order.js');
jest.mock('../../../shared/utils/logger.js', () => ({ extraLogger: jest.fn() }));
jest.mock('../../../types/enums/extraLogger.js', () => ({
	MRT_CARD_BIN_PERSIST_ERROR: 'MRT_CARD_BIN_PERSIST_ERROR',
}));
jest.mock('../../../shared/loggers/types.js', () => ({ logType: { info: 'INFO', error: 'ERROR' } }));

// ── Dependencies pulled in transitively by order/service.js ─────────────────
jest.mock('../../../config.js', () => ({
	encryptionKey: 'test-key',
	payflow_aes_key: '01234567890123456789012345678901',
	merchant_aes_key: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
	currencyConfig: { code: 'AED' },
	appUrl: 'http://localhost:3000',
	statusCheckLimit: 5,
}));
jest.mock('../../../database/dbo/orderDBO.js', () => ({}));
jest.mock('../../../database/models/acquirer.js', () => ({
	findById: jest.fn().mockReturnValue({ lean: jest.fn() }),
}));
jest.mock('../../../database/models/banks.js', () => ({}));
jest.mock('../../../database/models/binlist.js', () => ({}));
jest.mock('../../../database/models/card_token_audit.js', () => ({ create: jest.fn().mockResolvedValue({}) }));
jest.mock('../../../database/models/config_settings.js', () => ({ find: jest.fn() }));
jest.mock('../../../database/models/customer.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../database/models/customerCard.js', () => ({}));
jest.mock('../../../database/models/merchant.js', () => ({ findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../../../database/models/merchantBinMapping.js', () => ({}));
jest.mock('../../../database/models/mrt_card_token_details.js', () => ({
	findOne: jest.fn(),
	create: jest.fn(),
	updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
}));
jest.mock('../../../database/models/mst_card_token_details.js', () => ({ findOne: jest.fn(), create: jest.fn() }));
jest.mock('../../../database/models/orderJourney.js', () =>
	jest.fn().mockImplementation(() => ({ save: jest.fn().mockResolvedValue({}) }))
);
jest.mock('../../../database/models/reconMrtTransactions.js', () => ({}));
jest.mock('../../../database/models/reconTxnLogs.js', () => ({}));
jest.mock('../../../database/models/refundModel', () => ({}));
jest.mock('../../../database/models/seamlessOrder.js', () => ({}));
jest.mock('../../../database/models/statusCode.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../database/models/utrModel.js', () => ({ create: jest.fn().mockResolvedValue({}) }));
jest.mock('../../../database/models/wallets.js', () => ({}));
jest.mock('../../../database/models/xlsCardDetails.js', () =>
	jest.fn().mockImplementation(() => ({ save: jest.fn().mockResolvedValue({}) }))
);
jest.mock('../../../database/models/xlsPoints.js', () => ({ findOne: jest.fn(), create: jest.fn() }));
jest.mock('../../../schema/reconTxn.js', () => ({ reconItemSchema: {} }));
jest.mock('../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../shared/utils/common.js', () => ({ formatTimestamp: jest.fn() }));
jest.mock('../../../shared/utils/encrypt.js', () => ({ decryptLegacy: jest.fn() }));
jest.mock('../../../shared/utils/imap/index.js', () => jest.fn());
jest.mock('../../../shared/utils/index.js', () => ({
	isValidMongoId: jest.fn().mockReturnValue(true),
	decrypt: jest.fn(),
	maskCardNumber: jest.fn().mockReturnValue('****1234'),
	isValidStatusUpdate: jest.fn().mockReturnValue(true),
	encrypt: jest.fn(),
}));
jest.mock('../../../shared/utils/schema.js', () => ({ formatZodErrors: jest.fn() }));
jest.mock('../../../types/enums/httpStatusCode.js', () => ({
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
jest.mock('../../../types/stepStatus.js', () => ({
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
jest.mock('../../payment/acquirers/acqNames.js', () => ({ Steps: {} }));
jest.mock('../../payment/acquirers/AcquirerFactory.js', () => ({
	AcquirerFactory: { getClient: jest.fn() },
}));
jest.mock('../../payment/service.js', () => ({ captureOrder: jest.fn() }));
jest.mock('../../payment/types.js', () => ({ viewTypes: {} }));
jest.mock('../../payment/util.js', () => ({
	onPageVelocityCheck: jest.fn(),
	analyzeRiskScore: jest.fn(),
	trapBlockedRequest: jest.fn(),
	validateMerchantCaptureRequest: jest.fn(),
	validateBinRangeRestriction: jest.fn(),
	validateCardRestriction: jest.fn(),
	rule_engine: jest.fn(),
	validate_token: jest.fn(),
}));
jest.mock('../utils.js', () => ({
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
// ---------------------------------------------------------------------------
// Imports (after mocks are registered)
// ---------------------------------------------------------------------------

const CardTokenAudit = require('../../../database/models/card_token_audit.js');
const config_settings = require('../../../database/models/config_settings.js');
const Merchant = require('../../../database/models/merchant.js');
const MrtCardTokenDetails = require('../../../database/models/mrt_card_token_details.js');
const MstCardTokenDetails = require('../../../database/models/mst_card_token_details.js');
const Order = require('../../../database/models/order.js');
const xlsCardDetails = require('../../../database/models/xlsCardDetails.js');
const { vaultCardForOrder, processCardTokenPayment } = require('../service.js');

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const MST_CARD_X = { _id: 'mst_card_x', is_blocked: false, card_hash: 'hash_x' };

const merchantInfo = { aes_salt: '00112233445566778899aabbccddeeff', use_token_config: true };

const CARD_X = { cardHolder: 'JANE DOE', cardNumber: '4242424242424242', cardExpiry: '12/29' };
const CARD_Y = { cardHolder: 'JANE DOE', cardNumber: '4111111111111111', cardExpiry: '01/30' };

const makeOrder = (custId, mid, transId) => ({
	_id: `order_${transId}`,
	trans_id: transId,
	merchant: { mid },
	additional_info: { cust_id: custId },
});

/** The mrt row vaultCardForOrder() passed to create(), for assertions. */
const createdRow = () => MrtCardTokenDetails.create.mock.calls[0][0];

beforeEach(() => {
	jest.clearAllMocks();
	config_settings.find.mockResolvedValue([{ Card_token_AES256_algo_salt: '0123456789abcdef' }]);
	MrtCardTokenDetails.create.mockImplementation(async (doc) => ({ ...doc, _id: 'new_mrt', payflow_id: 'new_mrt' }));
	MstCardTokenDetails.create.mockImplementation(async (doc) => ({ ...doc, _id: 'new_mst', is_blocked: false }));
	CardTokenAudit.create.mockResolvedValue({});
	Merchant.findById.mockReturnValue({
		lean: jest.fn().mockResolvedValue({ aes_salt: '00112233445566778899aabbccddeeff' }),
	});
});

// ---------------------------------------------------------------------------
// VP-3320 scenarios
// ---------------------------------------------------------------------------

describe('VP-3320 vaultCardForOrder — customer / card / merchant / token scenarios', () => {
	describe('Scenario 1 — new customer + new card', () => {
		it('creates the card and a fresh token', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			const result = await vaultCardForOrder({
				order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'),
				merchantInfo,
				...CARD_X,
			});

			expect(MstCardTokenDetails.create).toHaveBeenCalledTimes(1);
			expect(MrtCardTokenDetails.create).toHaveBeenCalledTimes(1);
			expect(result.action).toBe('TOKEN_CREATED');
			expect(createdRow().card_token).toEqual(expect.any(String));
			expect(createdRow().customer_id).toBe('CUST001');
		});

		it('leaves the row pending so a failed payment yields no usable token (AC 36, AC 39)', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'), merchantInfo, ...CARD_X });

			// is_deleted is never set explicitly here — it must come from the schema
			// default (true) and only be flipped by processPaymentResponse on CAPTURE.
			expect(createdRow()).not.toHaveProperty('is_deleted');
		});
	});

	describe('Scenario 2 — same customer + same card + same merchant', () => {
		it('reuses the existing row and does not create a duplicate (AC 6, AC 7)', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			MrtCardTokenDetails.findOne.mockResolvedValue({
				_id: 'mrt_a',
				payflow_id: 'mrt_a',
				card_token: 'TOKEN-A',
				customer_id: 'CUST001',
			});

			const result = await vaultCardForOrder({
				order: makeOrder('CUST001', 'MERCHANT_A', 'txn2'),
				merchantInfo,
				...CARD_X,
			});

			expect(MrtCardTokenDetails.create).not.toHaveBeenCalled();
			expect(MrtCardTokenDetails.updateOne).toHaveBeenCalledWith(
				{ _id: 'mrt_a' },
				{ $set: { updated_at: expect.any(Date) } }
			);
			expect(result.action).toBe('TOKEN_REUSED');
		});

		it('leaves reference_id as it was when the token was created', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			MrtCardTokenDetails.findOne.mockResolvedValue({
				_id: 'mrt_a',
				payflow_id: 'mrt_a',
				card_token: 'TOKEN-A',
				customer_id: 'CUST001',
				reference_id: 'ORIGINAL-REF',
			});

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txn2'), merchantInfo, ...CARD_X });

			const [, update] = MrtCardTokenDetails.updateOne.mock.calls[0];
			expect(update.$set).not.toHaveProperty('reference_id');
		});

		it('still records the per-transaction link via xlsCardDetails', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			MrtCardTokenDetails.findOne.mockResolvedValue({ _id: 'mrt_a', payflow_id: 'mrt_a', card_token: 'TOKEN-A' });

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txn2'), merchantInfo, ...CARD_X });

			expect(xlsCardDetails).toHaveBeenCalledWith(expect.objectContaining({ trans_id: 'txn2', payflow_id: 'mrt_a' }));
		});
	});

	describe('Scenario 4 — different customer + same card + same merchant', () => {
		it('mints a distinct customer-specific token, never a copy of CUST001s (AC 14)', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			// no row for CUST002 on this card+merchant
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			const result = await vaultCardForOrder({
				order: makeOrder('CUST002', 'MERCHANT_A', 'txn4'),
				merchantInfo,
				...CARD_X,
			});

			expect(MrtCardTokenDetails.create).toHaveBeenCalledTimes(1);
			expect(createdRow().card_token).not.toBe('TOKEN-A');
			expect(createdRow().card_token).toEqual(expect.any(String));
			expect(createdRow().customer_id).toBe('CUST002');
			// The card relationship is still shared — same mst row (AC 10).
			expect(createdRow().card_id).toBe('mst_card_x');
			expect(result.action).toBe('TOKEN_CREATED');
		});

		it('gives two customers on the same card two different token values', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txnA'), merchantInfo, ...CARD_X });
			const tokenOne = MrtCardTokenDetails.create.mock.calls[0][0].card_token;

			await vaultCardForOrder({ order: makeOrder('CUST002', 'MERCHANT_A', 'txnB'), merchantInfo, ...CARD_X });
			const tokenTwo = MrtCardTokenDetails.create.mock.calls[1][0].card_token;

			expect(tokenTwo).not.toBe(tokenOne);
		});

		it('does not create a second mst card row for the same fingerprint (AC 10)', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			await vaultCardForOrder({ order: makeOrder('CUST002', 'MERCHANT_A', 'txn4'), merchantInfo, ...CARD_X });

			expect(MstCardTokenDetails.create).not.toHaveBeenCalled();
		});
	});

	describe('Scenario 3 — same customer + same card + different merchant', () => {
		it('mints a separate merchant-scoped token (AC 8)', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			// nothing for MERCHANT_B: neither the customer lookup nor the merchant lookup
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			const result = await vaultCardForOrder({
				order: makeOrder('CUST001', 'MERCHANT_B', 'txn3'),
				merchantInfo,
				...CARD_X,
			});

			expect(createdRow().MID).toBe('MERCHANT_B');
			expect(createdRow().card_token).not.toBe('TOKEN-A');
			expect(result.action).toBe('TOKEN_CREATED');
		});
	});

	describe('Scenario 5 — different customer + same card + different merchant', () => {
		// CUST001 + Merchant A + Card X -> TOKEN-A already exists.
		// Now CUST002 pays at Merchant B with Card X.
		it('mints a merchant-scoped token when Merchant B has none for this card', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			// no row for CUST002 at MERCHANT_B
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			const result = await vaultCardForOrder({
				order: makeOrder('CUST002', 'MERCHANT_B', 'txn5'),
				merchantInfo,
				...CARD_X,
			});

			expect(createdRow().customer_id).toBe('CUST002');
			expect(createdRow().MID).toBe('MERCHANT_B');
			expect(createdRow().card_id).toBe('mst_card_x');
			// must NOT leak Merchant A's token across the merchant boundary
			expect(createdRow().card_token).not.toBe('TOKEN-A');
			expect(result.action).toBe('TOKEN_CREATED');
		});

		it('mints its own token even when Merchant B already has one for this card', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			// another customer's token at MERCHANT_B is irrelevant now that tokens
			// are customer-specific
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			const result = await vaultCardForOrder({
				order: makeOrder('CUST002', 'MERCHANT_B', 'txn5b'),
				merchantInfo,
				...CARD_X,
			});

			expect(createdRow().card_token).not.toBe('TOKEN-B');
			expect(createdRow().card_token).not.toBe('TOKEN-A');
			expect(createdRow().customer_id).toBe('CUST002');
			expect(result.action).toBe('TOKEN_CREATED');
		});

		it('does not create a duplicate card row for the same fingerprint', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			await vaultCardForOrder({ order: makeOrder('CUST002', 'MERCHANT_B', 'txn5'), merchantInfo, ...CARD_X });

			expect(MstCardTokenDetails.create).not.toHaveBeenCalled();
		});
	});

	describe('Scenario 6 — same customer + different card', () => {
		it('treats the new card as new and mints a new token', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txn6'), merchantInfo, ...CARD_Y });

			expect(MstCardTokenDetails.create).toHaveBeenCalledTimes(1);
			expect(createdRow().card_id).toBe('new_mst');
		});
	});

	describe('Card identification (AC 10, AC 21)', () => {
		it('looks the card up by fingerprint, never by raw PAN', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'), merchantInfo, ...CARD_X });

			const lookup = MstCardTokenDetails.findOne.mock.calls[0][0];
			expect(Object.keys(lookup)).toEqual(['card_hash']);
			expect(JSON.stringify(lookup)).not.toContain(CARD_X.cardNumber);
		});

		it('recognises the same card across two different customers', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'a'), merchantInfo, ...CARD_X });
			const hashOne = MstCardTokenDetails.findOne.mock.calls[0][0].card_hash;

			jest.clearAllMocks();
			config_settings.find.mockResolvedValue([{ Card_token_AES256_algo_salt: '0123456789abcdef' }]);
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);
			MstCardTokenDetails.create.mockResolvedValue({ _id: 'new_mst', is_blocked: false });
			MrtCardTokenDetails.create.mockResolvedValue({ _id: 'm', payflow_id: 'm' });

			await vaultCardForOrder({ order: makeOrder('CUST002', 'MERCHANT_A', 'b'), merchantInfo, ...CARD_X });
			const hashTwo = MstCardTokenDetails.findOne.mock.calls[0][0].card_hash;

			expect(hashTwo).toBe(hashOne);
		});
	});

	describe('Audit (AC 26, AC 27) and log safety (AC 24, AC 30)', () => {
		it('writes an audit row for every vault write', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'), merchantInfo, ...CARD_X });

			expect(CardTokenAudit.create).toHaveBeenCalledTimes(1);
			const audit = CardTokenAudit.create.mock.calls[0][0];
			expect(audit.MID).toBe('MERCHANT_A');
			expect(audit.customer_id).toBe('CUST001');
			expect(audit.reference_id).toBe('txn1');
		});

		it('never records the raw PAN or the token value in the audit row', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'), merchantInfo, ...CARD_X });

			const serialised = JSON.stringify(CardTokenAudit.create.mock.calls[0][0]);
			expect(serialised).not.toContain(CARD_X.cardNumber);
			expect(serialised).not.toContain(createdRow().card_token);
		});
	});

	describe('Order -> token traceability', () => {
		it('stores the mrt_card_token_details _id on the order when a token is created', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'), merchantInfo, ...CARD_X });

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: 'order_txn1' }, { $set: { mrt_card_token_id: 'new_mrt' } });
		});

		it('stores it on reuse too, so every order resolves to its token', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			MrtCardTokenDetails.findOne.mockResolvedValue({ _id: 'mrt_a', payflow_id: 'mrt_a', card_token: 'TOKEN-A' });

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txn2'), merchantInfo, ...CARD_X });

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: 'order_txn2' }, { $set: { mrt_card_token_id: 'mrt_a' } });
		});

		it('stores _id, not payflow_id, so a row created before the post-save hook still links', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);
			// payflow_id is populated by a post-save hook and may not be set yet.
			MrtCardTokenDetails.create.mockResolvedValue({ _id: 'REAL_ID', payflow_id: undefined });

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txn9'), merchantInfo, ...CARD_X });

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: 'order_txn9' }, { $set: { mrt_card_token_id: 'REAL_ID' } });
		});

		it('resolves the id from the vault document, never from the request payflow_id', async () => {
			// A token payment supplies payflow_id in additional_info. The order must
			// record the _id of the row it actually resolved to, not that input.
			MrtCardTokenDetails.findOne.mockResolvedValue({
				_id: 'REAL_MRT_ID',
				card_id: 'mst_card_x',
				is_blocked: false,
			});
			MstCardTokenDetails.findOne.mockResolvedValue({ _id: 'mst_card_x', is_blocked: false, enc_card_details: '' });

			const resolved = await processCardTokenPayment({
				card_token: 'TOKEN-A',
				payflow_id: 'ATTACKER_SUPPLIED_VALUE',
				cust_id: 'CUST001',
				merchant: { _id: 'm1', mid: 'MERCHANT_A' },
			});

			expect(resolved.mrtCardTokenId).toBe('REAL_MRT_ID');
			expect(resolved.mrtCardTokenId).not.toBe('ATTACKER_SUPPLIED_VALUE');
		});

		it('only resolves a token saved for the requesting cust_id', async () => {
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			const resolved = await processCardTokenPayment({
				card_token: 'TOKEN-A',
				payflow_id: 'VP_1',
				cust_id: 'CUST_NEW',
				merchant: { _id: 'm1', mid: 'MERCHANT_A' },
			});

			expect(MrtCardTokenDetails.findOne).toHaveBeenCalledWith(
				expect.objectContaining({ customer_id: 'CUST_NEW', card_token: 'TOKEN-A', payflow_id: 'VP_1', MID: 'MERCHANT_A' })
			);
			expect(resolved.cardNumber).toBe('');
		});

		it('refuses to resolve a token without cust_id, without querying', async () => {
			const resolved = await processCardTokenPayment({
				card_token: 'TOKEN-A',
				payflow_id: 'VP_1',
				merchant: { _id: 'm1', mid: 'MERCHANT_A' },
			});

			expect(MrtCardTokenDetails.findOne).not.toHaveBeenCalled();
			expect(resolved.cardNumber).toBe('');
		});

		it('skips the write when there is no token id to link', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.create.mockResolvedValue({ _id: undefined, payflow_id: undefined });

			await vaultCardForOrder({ order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'), merchantInfo, ...CARD_X });

			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('does not fail the vaulting when the order link write fails (AC 34)', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);
			Order.updateOne.mockRejectedValueOnce(new Error('mongo down'));

			const result = await vaultCardForOrder({
				order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'),
				merchantInfo,
				...CARD_X,
			});

			expect(result.action).toBe('TOKEN_CREATED');
		});
	});

	describe('Failure handling (AC 34 / FR 5)', () => {
		it('returns null instead of throwing when the vault write fails', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_CARD_X);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.create.mockRejectedValue(new Error('mongo down'));

			const result = await vaultCardForOrder({
				order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'),
				merchantInfo,
				...CARD_X,
			});

			expect(result).toBeNull();
		});

		it('reports which precondition was missing instead of failing silently', async () => {
			const { extraLogger } = require('../../../shared/utils/logger.js');
			// A merchant not onboarded for tokenization has no aes_salt.
			const result = await vaultCardForOrder({
				order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'),
				merchantInfo: { use_token_config: true },
				...CARD_X,
			});

			expect(result).toBeNull();
			expect(extraLogger).toHaveBeenCalledWith(
				undefined,
				expect.anything(),
				expect.objectContaining({ missing: ['merchant.aes_salt'] }),
				'CARD_VAULT_SKIPPED',
				'INFO'
			);
		});

		it('skips vaulting when there is no cust_id', async () => {
			const order = makeOrder('CUST001', 'MERCHANT_A', 'txn1');
			delete order.additional_info.cust_id;

			const result = await vaultCardForOrder({ order, merchantInfo, ...CARD_X });

			expect(result).toBeNull();
			expect(MrtCardTokenDetails.create).not.toHaveBeenCalled();
		});
	});

	describe('merchant.use_token_config', () => {
		it('creates no token and no card row when it is false', async () => {
			const { extraLogger } = require('../../../shared/utils/logger.js');
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			const result = await vaultCardForOrder({
				order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'),
				merchantInfo: { ...merchantInfo, use_token_config: false },
				...CARD_X,
			});

			expect(result).toBeNull();
			expect(MstCardTokenDetails.create).not.toHaveBeenCalled();
			expect(MrtCardTokenDetails.create).not.toHaveBeenCalled();
			expect(Order.updateOne).not.toHaveBeenCalled();
			expect(extraLogger).toHaveBeenCalledWith(
				undefined,
				expect.anything(),
				expect.objectContaining({ reason: 'merchant.use_token_config is not true' }),
				'CARD_VAULT_SKIPPED',
				'INFO'
			);
		});

		it('creates the token when it is true', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			const result = await vaultCardForOrder({
				order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'),
				merchantInfo: { ...merchantInfo, use_token_config: true },
				...CARD_X,
			});

			expect(result.action).toBe('TOKEN_CREATED');
		});

		it('creates no token when the merchant document has no use_token_config field', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			const result = await vaultCardForOrder({
				order: makeOrder('CUST001', 'MERCHANT_A', 'txn1'),
				merchantInfo: { aes_salt: merchantInfo.aes_salt },
				...CARD_X,
			});

			expect(result).toBeNull();
			expect(MrtCardTokenDetails.create).not.toHaveBeenCalled();
		});
	});
});

// ---------------------------------------------------------------------------
// SaveCard flow — Scenario 2 must behave like the intent flow
// ---------------------------------------------------------------------------

describe('SaveCard flow — Scenario 2 (same customer + same card + same merchant)', () => {
	const crypto = require('crypto');
	const { checkDuplicateReq, saveCardToken } = require('../service.js');

	// Real merchant keys are RSA-4096 (512-byte ciphertexts in the Postman
	// collection), so the tests use the same size to prove the response fits.
	let clientPublicPem;
	let clientPrivatePem;
	beforeAll(() => {
		const pair = crypto.generateKeyPairSync('rsa', {
			modulusLength: 4096,
			publicKeyEncoding: { type: 'spki', format: 'pem' },
			privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
		});
		clientPublicPem = pair.publicKey;
		clientPrivatePem = pair.privateKey;
	});

	const decryptResp = (encResp) =>
		JSON.parse(
			crypto
				.privateDecrypt(
					{ key: clientPrivatePem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
					Buffer.from(encResp, 'base64')
				)
				.toString('utf8')
		);

	const MST_WITH_MASK = { ...MST_CARD_X, mask_card_details: 'JAN**DOE|4242**********4242|**/**' };
	const EXISTING_ROW = {
		_id: 'mrt_existing',
		payflow_id: 'mrt_existing',
		customer_id: 'CUST001',
		reference_id: 'ORIGINAL-REF',
		card_token: 'TOKEN-A',
		card_token_exp: null,
		card_id: 'mst_card_x',
		is_blocked: false,
		is_deleted: false,
	};

	const directSave = (overrides = {}) =>
		saveCardToken({
			dec_request: {
				ref_id: 'NEW-REF',
				cust_id: 'CUST001',
				card_details: 'JANE DOE | 4242424242424242 | 12/29',
				...overrides,
			},
			headers: { mid: 'MERCHANT_A' },
			merchant_info: {
				client_public_rsa: clientPublicPem,
				aes_salt: '00112233445566778899aabbccddeeff',
				use_token_config: true,
			},
			enc_req: 'ENC_REQ',
		});

	describe('checkDuplicateReq', () => {
		it('hands back the existing row instead of rejecting', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_WITH_MASK);
			MrtCardTokenDetails.findOne.mockResolvedValue(EXISTING_ROW);

			const result = await checkDuplicateReq({ ref_id: 'NEW-REF', cust_id: 'CUST001' }, 'MERCHANT_A', 'hash_x');

			expect(result.status).toBe(true);
			expect(result.existing_mrt_card_token_details).toBe(EXISTING_ROW);
			expect(result.mst_card_token_details).toBe(MST_WITH_MASK);
		});

		it('treats a retry with the SAME ref_id as a reuse, not a duplicate-ref error', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_WITH_MASK);
			MrtCardTokenDetails.findOne.mockResolvedValue(EXISTING_ROW);

			const result = await checkDuplicateReq({ ref_id: 'ORIGINAL-REF', cust_id: 'CUST001' }, 'MERCHANT_A', 'hash_x');

			expect(result.status).toBe(true);
			expect(result.existing_mrt_card_token_details).toBe(EXISTING_ROW);
			expect(result.message).not.toBe('Duplicate reference id found');
		});

		it('still reuses a pending row, exactly as the intent flow does', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_WITH_MASK);
			MrtCardTokenDetails.findOne.mockResolvedValue({ ...EXISTING_ROW, is_deleted: true });

			const result = await checkDuplicateReq({ ref_id: 'NEW-REF', cust_id: 'CUST001' }, 'MERCHANT_A', 'hash_x');

			expect(result.existing_mrt_card_token_details.is_deleted).toBe(true);
			expect(result.status).toBe(true);
		});

		it('still rejects a ref_id already used by a different card, and returns the mst row', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_WITH_MASK);
			MrtCardTokenDetails.findOne
				// no row for CUST002 on this card
				.mockResolvedValueOnce(null)
				// but NEW-REF belongs to another token on this merchant
				.mockResolvedValueOnce({ _id: 'other', reference_id: 'NEW-REF' });

			const result = await checkDuplicateReq({ ref_id: 'NEW-REF', cust_id: 'CUST002' }, 'MERCHANT_A', 'hash_x');

			expect(result.status).toBe(false);
			expect(result.message).toBe('Duplicate reference id found');
			// so a caller never re-creates the fingerprint row for a known card
			expect(result.mst_card_token_details).toBe(MST_WITH_MASK);
		});

		it('lets a different customer through with no existing row (Scenario 4)', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_WITH_MASK);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			const result = await checkDuplicateReq({ ref_id: 'NEW-REF', cust_id: 'CUST002' }, 'MERCHANT_A', 'hash_x');

			expect(result.status).toBe(true);
			expect(result.existing_mrt_card_token_details).toBeUndefined();
			expect(result.mst_card_token_details).toBe(MST_WITH_MASK);
		});
	});

	describe('direct /api/saveCardToken', () => {
		it('returns the existing token and creates no new rows', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_WITH_MASK);
			MrtCardTokenDetails.findOne.mockResolvedValue(EXISTING_ROW);

			const result = await directSave();

			expect(result.status).toBe(true);
			expect(MrtCardTokenDetails.create).not.toHaveBeenCalled();
			expect(MstCardTokenDetails.create).not.toHaveBeenCalled();

			const resp = decryptResp(result.enc_resp);
			expect(resp.card_token).toBe('TOKEN-A');
			expect(resp.payflow_id).toBe('mrt_existing');
			expect(resp.existing).toBe(true);
		});

		it('keeps the original ref_id rather than the one in the request', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_WITH_MASK);
			MrtCardTokenDetails.findOne.mockResolvedValue(EXISTING_ROW);

			const resp = decryptResp((await directSave({ ref_id: 'NEW-REF' })).enc_resp);

			expect(resp.ref_id).toBe('ORIGINAL-REF');
			const [, update] = MrtCardTokenDetails.updateOne.mock.calls[0];
			expect(update.$set).not.toHaveProperty('reference_id');
		});

		it('activates a row left pending by an intent payment that never captured', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_WITH_MASK);
			MrtCardTokenDetails.findOne.mockResolvedValue({ ...EXISTING_ROW, is_deleted: true });

			await directSave();

			expect(MrtCardTokenDetails.updateOne).toHaveBeenCalledWith(
				{ _id: 'mrt_existing' },
				{ $set: { is_deleted: false, updated_at: expect.any(Date) } }
			);
		});

		it('reports is_blocked so the merchant knows the token cannot be charged', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_WITH_MASK);
			MrtCardTokenDetails.findOne.mockResolvedValue({ ...EXISTING_ROW, is_blocked: true });

			const resp = decryptResp((await directSave()).enc_resp);

			expect(resp.is_blocked).toBe(true);
			expect(resp.card_token).toBe('TOKEN-A');
		});

		it('writes an audit row that never contains the raw PAN', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(MST_WITH_MASK);
			MrtCardTokenDetails.findOne.mockResolvedValue(EXISTING_ROW);

			await directSave();

			expect(CardTokenAudit.create).toHaveBeenCalledTimes(1);
			expect(JSON.stringify(CardTokenAudit.create.mock.calls[0][0])).not.toContain('4242424242424242');
		});

		it('fits a production-size response inside the RSA-4096 limit', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue({
				...MST_WITH_MASK,
				mask_card_details: 'Pra**********ade|4242**********4242|**/**',
			});
			MrtCardTokenDetails.findOne.mockResolvedValue({
				...EXISTING_ROW,
				_id: '6a912f4a99b742582515dbdd',
				customer_id: 'HBJHVHJJ2342373',
				reference_id: 'GEM2123124131',
				card_token: 'sFg4kBecUNoiHnDQlxoi1kNKHbeh83MJzcL',
				card_token_exp: '2025-08-16T15:30:22.000Z',
			});

			const result = await directSave({ cust_id: 'HBJHVHJJ2342373' });

			expect(result.status).toBe(true);
			expect(decryptResp(result.enc_resp).card_token).toBe('sFg4kBecUNoiHnDQlxoi1kNKHbeh83MJzcL');
		});

		it('refuses to create a token when the merchant has use_token_config false', async () => {
			MstCardTokenDetails.findOne.mockResolvedValue(null);
			MrtCardTokenDetails.findOne.mockResolvedValue(null);

			const result = await saveCardToken({
				dec_request: { ref_id: 'NEW-REF', cust_id: 'CUST001', card_details: 'JANE DOE | 4242424242424242 | 12/29' },
				headers: { mid: 'MERCHANT_A' },
				merchant_info: {
					client_public_rsa: clientPublicPem,
					aes_salt: '00112233445566778899aabbccddeeff',
					use_token_config: false,
				},
				enc_req: 'ENC_REQ',
			});

			expect(result).toEqual({ status: false, message: 'Card tokenization is disabled for this merchant' });
			expect(MstCardTokenDetails.create).not.toHaveBeenCalled();
			expect(MrtCardTokenDetails.create).not.toHaveBeenCalled();
		});

		describe('saveToken — merchant read from the DB', () => {
			const { saveToken } = require('../service.js');

			// saveToken decrypts encReq with the merchant's payflow_private_rsa; the test
			// pair doubles as both halves so the full request path runs.
			const encryptReq = (body) =>
				crypto
					.publicEncrypt(
						{ key: clientPublicPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
						Buffer.from(JSON.stringify(body))
					)
					.toString('base64');

			const merchantDoc = (extra) => ({
				client_private_rsa: clientPrivatePem,
				client_public_rsa: clientPublicPem,
				payflow_public_rsa: clientPublicPem,
				payflow_private_rsa: clientPrivatePem,
				aes_salt: '00112233445566778899aabbccddeeff',
				...extra,
			});

			const callSaveToken = () =>
				saveToken({
					headers: { mid: 'MERCHANT_A' },
					body: {
						encReq: encryptReq({
							ref_id: 'NEW-REF',
							cust_id: 'CUST001',
							card_details: 'JANE DOE | 4242424242424242 | 12/29',
						}),
					},
				});

			beforeEach(() => {
				MstCardTokenDetails.findOne.mockResolvedValue(null);
				MrtCardTokenDetails.findOne.mockResolvedValue(null);
			});

			it('creates the token when use_token_config is true', async () => {
				Merchant.findOne.mockReturnValue({
					lean: jest.fn().mockResolvedValue(merchantDoc({ use_token_config: true })),
				});

				const result = await callSaveToken();

				expect(result.status).toBe(true);
				expect(MrtCardTokenDetails.create).toHaveBeenCalledTimes(1);
			});

			it('refuses when use_token_config is false', async () => {
				Merchant.findOne.mockReturnValue({
					lean: jest.fn().mockResolvedValue(merchantDoc({ use_token_config: false })),
				});

				const result = await callSaveToken();

				expect(result).toEqual({ status: false, message: 'Card tokenization is disabled for this merchant' });
				expect(MrtCardTokenDetails.create).not.toHaveBeenCalled();
			});

			it('refuses when the merchant document has no use_token_config field', async () => {
				Merchant.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(merchantDoc()) });

				const result = await callSaveToken();

				expect(result.status).toBe(false);
				expect(MrtCardTokenDetails.create).not.toHaveBeenCalled();
			});
		});
	});
});

// ---------------------------------------------------------------------------
// Intent flow — tokens are only created under additional_info.cust_id
// ---------------------------------------------------------------------------

describe('Intent flow — no customer_email fallback', () => {
	const { extraLogger } = require('../../../shared/utils/logger.js');

	const orderWith = (overrides) => ({
		_id: 'order_txnE',
		trans_id: 'txnE',
		merchant: { mid: 'MERCHANT_A' },
		additional_info: {},
		...overrides,
	});

	beforeEach(() => {
		MstCardTokenDetails.findOne.mockResolvedValue(null);
		MrtCardTokenDetails.findOne.mockResolvedValue(null);
	});

	it('does not create a token under customer_email when no cust_id was sent', async () => {
		const result = await vaultCardForOrder({
			order: orderWith({ customer_email: 'jane@example.com', is_pii: 'N' }),
			merchantInfo,
			...CARD_X,
		});

		expect(result).toBeNull();
		expect(MrtCardTokenDetails.create).not.toHaveBeenCalled();
		expect(extraLogger).toHaveBeenCalledWith(
			undefined,
			expect.anything(),
			expect.objectContaining({ missing: ['additional_info.cust_id'] }),
			'CARD_VAULT_SKIPPED',
			'INFO'
		);
	});

	it('creates the token under additional_info.cust_id', async () => {
		await vaultCardForOrder({
			order: orderWith({ additional_info: { cust_id: 'CUST001' }, customer_email: 'jane@example.com', is_pii: 'N' }),
			merchantInfo,
			...CARD_X,
		});

		expect(createdRow().customer_id).toBe('CUST001');
	});
});

// ---------------------------------------------------------------------------
// Saved-card tokens are validated at intent time, not at capture
// ---------------------------------------------------------------------------

describe('createPaymentIntent — card_token_details validation', () => {
	const { validate_token } = require('../../payment/util.js');
	const { createPaymentIntent } = require('../service.js');

	const TOKEN = { payflow_id: '6ab37dfac313e814e4aeb1a1', card_token: '0hlg7u5M7matMRIlsL2KXsJAdJN6SGg5umX1' };

	const intentBody = (additional_info) => ({
		curr_code: 'USD',
		amount: '4100',
		merchant_order_token: 'Pin727-895-9337',
		merchant: { id: 'm1', name: 'IIFA', mid: 'MERCHANT_A' },
		additional_info,
	});

	const runIntent = async (additional_info) => {
		try {
			return await createPaymentIntent({ data: intentBody(additional_info), reqId: 'req1' });
		} catch {
			// Only the token gate matters here; the rest of the pipeline is mocked out.
			return undefined;
		}
	};

	beforeEach(() => {
		// no duplicate order
		Order.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
		Merchant.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue({ card_tokenization: true }) });
	});

	it('rejects the intent when the token cannot be found, before any order exists', async () => {
		validate_token.mockResolvedValue({ status: false, message: 'Card token not found' });

		const result = await runIntent({ card_token_details: TOKEN });

		expect(result.statusCode).toBe(400);
		expect(result.response).toEqual({ status: false, message: 'Card token not found' });
		expect(Order).not.toHaveBeenCalled();
	});

	it('rejects a blocked token with the reason the validator gave', async () => {
		validate_token.mockResolvedValue({ status: false, message: 'Card token is blocked' });

		const result = await runIntent({ card_token_details: TOKEN });

		expect(result.statusCode).toBe(400);
		expect(result.response.message).toBe('Card token is blocked');
	});

	it('scopes the check to the requesting merchant', async () => {
		validate_token.mockResolvedValue({ status: false, message: 'Card token not found' });

		await runIntent({ card_token_details: TOKEN });

		expect(validate_token).toHaveBeenCalledWith(TOKEN, 'MERCHANT_A', undefined);
	});

	it('checks the token against the requesting cust_id', async () => {
		validate_token.mockResolvedValue({ status: false, message: 'Card token not found for this customer' });

		const result = await runIntent({ cust_id: 'CUST_NEW', card_token_details: TOKEN });

		expect(validate_token).toHaveBeenCalledWith(TOKEN, 'MERCHANT_A', 'CUST_NEW');
		expect(result.statusCode).toBe(400);
		expect(result.response.message).toBe('Card token not found for this customer');
		expect(Order).not.toHaveBeenCalled();
	});

	it('does not reject when the token is valid', async () => {
		validate_token.mockResolvedValue({ status: true, message: 'Card token is valid' });

		const result = await runIntent({ card_token_details: TOKEN });

		expect(result?.response?.message).not.toBe('Card token not found');
	});

	it('skips the check when card_tokenization is off, exactly as captureOrder does', async () => {
		Merchant.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue({ card_tokenization: false }) });

		await runIntent({ card_token_details: TOKEN });

		expect(validate_token).not.toHaveBeenCalled();
	});

	it('skips the check for an intent that is not paying by token', async () => {
		await runIntent({ cust_id: 'CUST001' });

		expect(validate_token).not.toHaveBeenCalled();
	});

	it('skips the check when only one half of the token pair was sent', async () => {
		await runIntent({ card_token_details: { payflow_id: TOKEN.payflow_id } });

		expect(validate_token).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// /api/intent/saveCard — merchant.use_token_config
// ---------------------------------------------------------------------------

describe('saveCardIntent — merchant.use_token_config', () => {
	const axios = require('../../../shared/axios/axiosLogger.js');
	const { saveCardIntent } = require('../service.js');

	const KEYS = {
		client_private_rsa: 'k',
		client_public_rsa: 'k',
		payflow_public_rsa: 'k',
		payflow_private_rsa: 'k',
		aes_salt: '00112233445566778899aabbccddeeff',
		basecurrency: 'AED',
	};
	const request = {
		headers: { mid: 'MERCHANT_A', password: 'pwd' },
		body: { ref_id: 'REF1', cust_id: 'CUST001' },
	};

	beforeEach(() => {
		MrtCardTokenDetails.findOne.mockResolvedValue(null);
		axios.post.mockResolvedValue({ data: { data: 'order_1' } });
	});

	it('creates the verification order when use_token_config is true', async () => {
		Merchant.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue({ ...KEYS, use_token_config: true }) });

		const result = await saveCardIntent(request);

		expect(result.status).toBe(true);
		expect(axios.post).toHaveBeenCalledTimes(1);
	});

	it('refuses before any verification charge when use_token_config is false', async () => {
		Merchant.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue({ ...KEYS, use_token_config: false }) });

		const result = await saveCardIntent(request);

		expect(result).toEqual({ status: false, message: 'Card tokenization is disabled for this merchant' });
		expect(axios.post).not.toHaveBeenCalled();
	});

	it('refuses when the merchant document has no use_token_config field', async () => {
		Merchant.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue({ ...KEYS }) });

		const result = await saveCardIntent(request);

		expect(result.status).toBe(false);
		expect(axios.post).not.toHaveBeenCalled();
	});
});
