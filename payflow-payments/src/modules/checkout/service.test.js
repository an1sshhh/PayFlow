const crypto = require('crypto');

const { getPublicKeyService } = require('./service.js');
const {
	getCheckoutPublicKeyInfo,
	initCheckoutKeys,
	resetCheckoutKeys,
} = require('../../shared/utils/checkoutCrypto.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');

jest.setTimeout(60000);

let privateKeyPem;

beforeAll(() => {
	({ privateKey: privateKeyPem } = crypto.generateKeyPairSync('rsa', {
		modulusLength: 3072,
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
		publicKeyEncoding: { type: 'spki', format: 'pem' },
	}));
});

afterEach(() => {
	resetCheckoutKeys();
});

describe('getPublicKeyService', () => {
	it('returns the public JWK, kid and server time as a success result', () => {
		initCheckoutKeys({ privateKeyPem });
		const result = getPublicKeyService();
		expect(result.success).toBe(true);
		expect(result.statusCode).toBe(HttpStatus.OK);
		expect(typeof result.message).toBe('string');
		expect(result.data.kid).toBe(getCheckoutPublicKeyInfo().kid);
		expect(result.data.jwk.kty).toBe('RSA');
		expect(Number.isInteger(result.data.serverTime)).toBe(true);
	});

	it('returns a failure result with no internal detail when the key is not loaded', () => {
		const result = getPublicKeyService();
		expect(result.success).toBe(false);
		expect(result.statusCode).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
		expect(result.data).toBeUndefined();
		expect(result.message).not.toMatch(/CHECKOUT_RSA_PRIVATE_KEY|initialised/i);
	});
});
