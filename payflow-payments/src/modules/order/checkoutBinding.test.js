/**
 * Checkout public-key cutover — how order/service.js binds each browser payload.
 *
 * Every endpoint verifies its payload for ONE audience and ONE order identifier, and the
 * server-internal self-call (createPaymentForCardToken) mints a payload that the real
 * verifier accepts. The crypto itself is covered in shared/utils/checkoutCrypto.test.js;
 * here decryptCheckoutPayload is a mock so the binding arguments can be asserted.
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
jest.mock('../../database/models/config_settings.js', () => ({ find: jest.fn() }));
jest.mock('../../database/models/customer.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../database/models/customerCard.js', () => ({}));
jest.mock('../../database/models/merchant.js', () => ({ findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../../database/models/merchantBinMapping.js', () => ({ findOne: jest.fn() }));
jest.mock('../../database/models/mrt_card_token_details.js', () => ({ findOne: jest.fn() }));
jest.mock('../../database/models/mst_card_token_details.js', () => ({ findOne: jest.fn() }));
jest.mock('../../database/models/order.js', () => ({ findByIdAndUpdate: jest.fn() }));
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
	encryptCheckoutPayload: jest.fn(),
}));

const crypto = require('crypto');

const {
	createPaymentForCardToken,
	createSeamlessPayment,
	newValidateBinService,
	validateBinService,
} = require('./service.js');
const Acquirer = require('../../database/models/acquirer.js');
const Merchant = require('../../database/models/merchant.js');
const Order = require('../../database/models/order.js');
const utrModel = require('../../database/models/utrModel.js');
const axios = require('../../shared/axios/axiosLogger.js');
const checkoutCrypto = require('../../shared/utils/checkoutCrypto.js');

const { AUD, decryptCheckoutPayload, encryptCheckoutPayload } = checkoutCrypto;
const actualCrypto = jest.requireActual('../../shared/utils/checkoutCrypto.js');

const STOP = new Error('stop after verification');

beforeEach(() => {
	jest.clearAllMocks();
	decryptCheckoutPayload.mockImplementation(() => {
		throw STOP;
	});
});

describe.each([
	['validateBinService', validateBinService, AUD.PAYMENT_VALIDATE_BIN],
	['newValidateBinService', newValidateBinService, AUD.PAYMENT_NEW_VALIDATE_BIN],
])('%s binding', (_name, service, aud) => {
	it('verifies the payload for its own audience', async () => {
		await service({ payload: 'jwe' }, {}, 'req-1');
		expect(decryptCheckoutPayload).toHaveBeenCalledWith('jwe', { aud, tid: expect.any(Function), requestId: 'req-1' });
	});

	it('binds tid to trans_id, then order_id, then merchant_order_token', async () => {
		await service({ payload: 'jwe' }, {}, 'req-1');
		const { tid } = decryptCheckoutPayload.mock.calls[0][1];
		expect(tid({ trans_id: 't', order_id: 'o', merchant_order_token: 'm' })).toBe('t');
		expect(tid({ order_id: 'o', merchant_order_token: 'm' })).toBe('o');
		expect(tid({ merchant_order_token: 'm' })).toBe('m');
		expect(tid({})).toBeFalsy();
	});

	it('answers a verification failure with the existing 400 "Invalid encrypted payload"', async () => {
		const result = await service({ payload: 'jwe' }, {}, 'req-1');
		expect(result).toMatchObject({ success: false, statusCode: 400, message: 'Invalid encrypted payload' });
	});

	it('still requires a payload before verifying anything', async () => {
		const result = await service({}, {}, 'req-1');
		expect(result).toMatchObject({ success: false, statusCode: 400, message: 'Encrypted payload is required' });
		expect(decryptCheckoutPayload).not.toHaveBeenCalled();
	});
});

describe('createSeamlessPayment binding', () => {
	it('verifies the payload for payment.seamless, bound to the :orderId of the URL', async () => {
		await expect(createSeamlessPayment({ payload: 'jwe' }, 'order-9', 'req-1', {})).rejects.toBe(STOP);
		expect(decryptCheckoutPayload).toHaveBeenCalledWith('jwe', {
			aud: AUD.PAYMENT_SEAMLESS,
			tid: 'order-9',
			requestId: 'req-1',
		});
	});

	it('refuses a points selection before anything is read, saved or charged', async () => {
		decryptCheckoutPayload.mockReturnValue({ tabTitle: 'Plus Points + Card', pointRedeemption: { usedPoints: 50 } });
		const result = await createSeamlessPayment({ payload: 'jwe' }, 'order-9', 'req-1', {});
		expect(result).toMatchObject({ success: false, statusCode: 400 });
		expect(result.data.message).toMatch(/reload the page/);
		expect(utrModel.create).not.toHaveBeenCalled();
		expect(Merchant.findById).not.toHaveBeenCalled();
		expect(Order.findByIdAndUpdate).not.toHaveBeenCalled();
	});
});

describe('createPaymentForCardToken (server-internal call to /api/payment/seamless)', () => {
	const REQUEST = {
		orderId: 'ord-1',
		cardDetails: 'JOHN SMITH | 4111111111111111 | 12/30',
		cvv: '123',
		headers: { mid: 'MID001' },
		enc_req: 'enc',
	};

	beforeEach(() => {
		Merchant.findOne.mockReturnValue({
			lean: jest.fn().mockResolvedValue({
				_id: 'm-1',
				mid: 'MID001',
				business_name: 'Shop',
				acquirers: [{ status: true, proprity: 1, name: 'acq-1', credential: { k: 'v' } }],
			}),
		});
		Acquirer.findById.mockResolvedValue({ _id: 'acq-1', type: 'SEAMLESS', name: 'Acq' });
		Order.findByIdAndUpdate.mockResolvedValue({});
		encryptCheckoutPayload.mockReturnValue('SERVER-JWE');
		axios.post.mockResolvedValue({
			status: 200,
			data: { success: true, data: { action_url: 'https://pay.example/3ds' } },
		});
	});

	it('wraps the request for payment.seamless, bound to the order id', async () => {
		await createPaymentForCardToken(REQUEST);
		expect(encryptCheckoutPayload).toHaveBeenCalledWith(
			expect.objectContaining({ orderid: 'ord-1', cardNumber: '4111111111111111', cardCvv: '123' }),
			{ aud: AUD.PAYMENT_SEAMLESS, tid: 'ord-1' }
		);
	});

	it('posts only the encrypted payload to the seamless URL for that order and returns the action_url', async () => {
		const result = await createPaymentForCardToken(REQUEST);
		expect(axios.post).toHaveBeenCalledWith(
			'http://localhost:3000/api/payment/seamless/ord-1',
			{ payload: 'SERVER-JWE' },
			expect.any(Object)
		);
		expect(result).toMatchObject({ status: true, data: { action_url: 'https://pay.example/3ds' } });
	});

	it('uses the string form of a non-string order id, exactly as the URL does', async () => {
		await createPaymentForCardToken({ ...REQUEST, orderId: { toString: () => 'ord-2' } });
		expect(encryptCheckoutPayload.mock.calls[0][1].tid).toBe('ord-2');
		expect(axios.post.mock.calls[0][0]).toBe('http://localhost:3000/api/payment/seamless/ord-2');
	});

	it('mints a payload the real verifier accepts for the seamless route', async () => {
		const { privateKey } = crypto.generateKeyPairSync('rsa', {
			modulusLength: 3072,
			privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
			publicKeyEncoding: { type: 'spki', format: 'pem' },
		});
		actualCrypto.initCheckoutKeys({ privateKeyPem: privateKey });
		encryptCheckoutPayload.mockImplementation(actualCrypto.encryptCheckoutPayload);

		await createPaymentForCardToken(REQUEST);

		const { payload } = axios.post.mock.calls[0][1];
		const verified = actualCrypto.decryptCheckoutPayload(payload, { aud: AUD.PAYMENT_SEAMLESS, tid: 'ord-1' });
		expect(verified).toMatchObject({
			orderid: 'ord-1',
			cardNumber: '4111111111111111',
			cardHolder: 'JOHN SMITH',
			pay_type: 'CARDS',
		});
		actualCrypto.resetCheckoutKeys();
	}, 60000);
});
