/**
 * VP-3502 — card rules (Card Scheme, BIN Range, Block Card Number) on intents
 * that pay with a saved card.
 *
 * The vault, the merchant lookup and the /payment/validate-bin decision are
 * mocked, so no DB connection is needed.
 */

'use strict';

jest.mock('../database/models/merchant.js', () => ({ findById: jest.fn() }));
jest.mock('../modules/order/service.js', () => ({
	processCardTokenPayment: jest.fn(),
	validateBinService: jest.fn(),
}));
jest.mock('../shared/utils/checkoutCrypto.js', () => ({
	...jest.requireActual('../shared/utils/checkoutCrypto.js'),
	encryptCheckoutPayload: jest.fn((data, binding) => `JWE(${JSON.stringify({ data, binding })})`),
}));
jest.mock('../shared/utils/logger.js', () => ({ enrichLogWithOrder: jest.fn(), extraLogger: jest.fn() }));
// A rejected payload is logged through AppLogger; keep the real file loggers out of this suite.
jest.mock('../shared/loggers/AppLogger.js', () => ({ error: jest.fn(), info: jest.fn() }));

const crypto = require('crypto');

const { validateCardTokenMonitoring } = require('./cardTokenMonitoring.js');
const Merchant = require('../database/models/merchant.js');
const { processCardTokenPayment, validateBinService } = require('../modules/order/service.js');
const { AUD, encryptCheckoutPayload } = require('../shared/utils/checkoutCrypto.js');
const { enrichLogWithOrder, extraLogger } = require('../shared/utils/logger.js');

const PAN = '4111111111111111';
const TOKEN_INFO = { cust_id: 'CUST001', card_token_details: { payflow_id: 'v1', card_token: 'TOKEN-A' } };

const makeReq = (additionalInfo = TOKEN_INFO) => ({
	requestId: 'req-1',
	headers: {},
	body: {
		merchant_order_token: 'MOT-1',
		amount: 4100,
		curr_code: 'AED',
		merchant: { id: 'm1', mid: 'MID1', name: 'Merchant' },
		additional_info: additionalInfo,
	},
});

const merchantWith = (doc) => Merchant.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue(doc) });

const allValid = {
	success: true,
	data: {
		isValid: true,
		validations: {
			binRange: { valid: true },
			cardRestriction: { valid: true },
			binStorage: { valid: true },
		},
	},
	message: 'BIN validation successful',
};

const blockedBy = (name, message) => ({
	success: true,
	data: {
		isValid: false,
		validations: { ...allValid.data.validations, [name]: { valid: false, message } },
	},
	message: 'BIN validation failed',
});

const run = async (req = makeReq()) => {
	const next = jest.fn();
	await validateCardTokenMonitoring(req, {}, next);
	return next;
};

beforeEach(() => {
	jest.clearAllMocks();
	merchantWith({ card_tokenization: true });
	processCardTokenPayment.mockResolvedValue({ cardNumber: PAN, mrtCardTokenId: 'mrt1' });
	validateBinService.mockResolvedValue(allValid);
});

describe('validateCardTokenMonitoring — when it runs', () => {
	it('passes an intent without card_token_details straight through', async () => {
		const next = await run(makeReq({ cust_id: 'CUST001' }));

		expect(next).toHaveBeenCalledWith();
		expect(Merchant.findById).not.toHaveBeenCalled();
	});

	it('passes through when the merchant has card_tokenization off', async () => {
		merchantWith({ card_tokenization: false });

		const next = await run();

		expect(next).toHaveBeenCalledWith();
		expect(processCardTokenPayment).not.toHaveBeenCalled();
		expect(validateBinService).not.toHaveBeenCalled();
	});

	it('passes through when the token cannot be resolved, leaving it to validate_token', async () => {
		processCardTokenPayment.mockResolvedValue({ cardNumber: '', error: 'TOKEN_NOT_FOUND' });

		const next = await run();

		expect(next).toHaveBeenCalledWith();
		expect(validateBinService).not.toHaveBeenCalled();
	});

	it('resolves the saved card for this merchant and customer', async () => {
		await run();

		expect(processCardTokenPayment).toHaveBeenCalledWith({
			card_token: 'TOKEN-A',
			payflow_id: 'v1',
			cust_id: 'CUST001',
			merchant: { _id: 'm1', mid: 'MID1' },
		});
	});

	it('checks the saved card with the /payment/validate-bin service, as a payload bound to payment.validate-bin and the order token', async () => {
		const req = makeReq();
		const next = jest.fn();
		await validateCardTokenMonitoring(req, {}, next);

		const card = { card_number: PAN, merchant_id: 'm1', merchant_order_token: 'MOT-1' };
		expect(encryptCheckoutPayload).toHaveBeenCalledWith(card, { aud: AUD.PAYMENT_VALIDATE_BIN, tid: 'MOT-1' });
		expect(validateBinService).toHaveBeenCalledWith(
			{ payload: `JWE(${JSON.stringify({ data: card, binding: { aud: AUD.PAYMENT_VALIDATE_BIN, tid: 'MOT-1' } })})` },
			req,
			'req-1'
		);
	});

	it('lets the intent through when the card passes', async () => {
		const next = await run();

		expect(next).toHaveBeenCalledWith();
		expect(extraLogger).not.toHaveBeenCalled();
	});
});

describe('validateCardTokenMonitoring — blocking', () => {
	it.each([
		['cardScheme', 'Visa cards are not accepted'],
		['binRange', 'BIN not allowed'],
		['cardRestriction', 'Merchant Level User Card is Blocked'],
		['binStorage', 'Invalid card BIN'],
	])('rejects the intent with the %s message', async (name, message) => {
		validateBinService.mockResolvedValue(blockedBy(name, message));

		const next = await run();

		const error = next.mock.calls[0][0];
		expect(error.statusCode).toBe(403);
		expect(error.message).toBe(message);
		expect(error.data).toEqual({ status: false, message });
	});

	it('logs the block for Kibana with only the BIN, never the full card number', async () => {
		validateBinService.mockResolvedValue(blockedBy('binRange', 'BIN not allowed'));

		await run();

		expect(extraLogger).toHaveBeenCalledWith(
			'req-1',
			expect.objectContaining({ merchant_order_token: 'MOT-1' }),
			{ rule: 'binRange', message: 'BIN not allowed', payflow_id: 'v1', cust_id: 'CUST001', bin: '411111' },
			'CARD_TOKEN_MONITORING_BLOCKED',
			'ERROR'
		);
		expect(JSON.stringify(extraLogger.mock.calls)).not.toContain(PAN);
		expect(JSON.stringify(enrichLogWithOrder.mock.calls)).not.toContain(PAN);
	});
});

describe('validateCardTokenMonitoring — failure handling', () => {
	it('fails open and logs when the check itself errors', async () => {
		processCardTokenPayment.mockRejectedValue(new Error('db down'));

		const next = await run();

		expect(next).toHaveBeenCalledWith();
		expect(extraLogger).toHaveBeenCalledWith(
			'req-1',
			expect.anything(),
			{ error: 'db down' },
			'CARD_TOKEN_MONITORING_CHECK_FAILED',
			'ERROR'
		);
	});

	it('fails open when the BIN check returns an error result', async () => {
		validateBinService.mockResolvedValue({ success: false, message: 'Merchant not found' });

		const next = await run();

		expect(next).toHaveBeenCalledWith();
	});
});

describe('validateCardTokenMonitoring — payload format', () => {
	const actual = jest.requireActual('../shared/utils/checkoutCrypto.js');

	beforeAll(() => {
		const { privateKey } = crypto.generateKeyPairSync('rsa', {
			modulusLength: 3072,
			privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
			publicKeyEncoding: { type: 'spki', format: 'pem' },
		});
		actual.initCheckoutKeys({ privateKeyPem: privateKey });
	}, 60000);

	beforeEach(() => {
		encryptCheckoutPayload.mockImplementation(actual.encryptCheckoutPayload);
	});

	afterAll(() => {
		actual.resetCheckoutKeys();
	});

	it("wraps the card so the real verifier accepts it for payment.validate-bin, using validate-bin's own tid rule", async () => {
		await run();

		const { payload } = validateBinService.mock.calls[0][0];
		const verified = actual.decryptCheckoutPayload(payload, {
			aud: AUD.PAYMENT_VALIDATE_BIN,
			tid: (data) => data.trans_id || data.order_id || data.merchant_order_token,
		});
		expect(verified).toEqual({ card_number: PAN, merchant_id: 'm1', merchant_order_token: 'MOT-1' });
	});

	it('is not accepted for any other audience', async () => {
		await run();

		const { payload } = validateBinService.mock.calls[0][0];
		expect(() => actual.decryptCheckoutPayload(payload, { aud: AUD.PAYMENT_SEAMLESS, tid: 'MOT-1' })).toThrow(
			'Invalid request'
		);
	});

	it('falls through the existing fail-open path when no order token can be bound', async () => {
		const req = makeReq();
		delete req.body.merchant_order_token;

		const next = await run(req);

		expect(next).toHaveBeenCalledWith();
		expect(validateBinService).not.toHaveBeenCalled();
		expect(extraLogger).toHaveBeenCalledWith(
			'req-1',
			expect.anything(),
			expect.objectContaining({ error: expect.any(String) }),
			'CARD_TOKEN_MONITORING_CHECK_FAILED',
			expect.anything()
		);
	});
});
