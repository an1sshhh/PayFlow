/**
 * A logging fault must never change how a request is handled (project rule). Here the logger module
 * itself fails to load, so the lazy require inside the rejection logger throws.
 */
const crypto = require('crypto');

const { AUD, decryptCheckoutPayload, initCheckoutKeys } = require('./checkoutCrypto.js');
const ApiError = require('../../core/ApiError.js');

jest.mock('../loggers/AppLogger.js', () => {
	throw new Error('cannot load logger');
});

jest.setTimeout(60000);

beforeAll(() => {
	const { privateKey } = crypto.generateKeyPairSync('rsa', {
		modulusLength: 3072,
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
		publicKeyEncoding: { type: 'spki', format: 'pem' },
	});
	initCheckoutKeys({ privateKeyPem: privateKey });
});

describe('rejection logging when the logger cannot be loaded', () => {
	it('still throws the same uniform ApiError for a rejected payload', () => {
		let caught;
		try {
			decryptCheckoutPayload('not-a-jwe', { aud: AUD.PAYMENT_SEAMLESS, tid: 'order-1', requestId: 'req-1' });
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeInstanceOf(ApiError);
		expect(caught.message).toBe('Invalid request');
		expect(caught.checkoutReason).toBe('MALFORMED');
	});
});
