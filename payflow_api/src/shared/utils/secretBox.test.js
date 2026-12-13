const crypto = require('crypto');

const { maskSensitiveData } = require('./maskSensitiveData.js');
const { seal, open, createSecretBox, credentialAad } = require('./secretBox.js');
const config = require('../../config.js');

const DECRYPT_ERROR = 'credentials could not be decrypted';
const AAD_A = 'mer_A|razorpay';
const AAD_B = 'mer_B|razorpay';
const SECRETS = Object.freeze({ keySecret: 's1', webhookSecret: 'w1' });

/** @returns {Error} what fn threw (fails the test when it does not throw) */
function thrown(fn) {
	try {
		fn();
	} catch (error) {
		return error;
	}
	throw new Error('expected a throw');
}

/** Flips one bit of a base64 value. */
function flipBit(base64) {
	const bytes = Buffer.from(base64, 'base64');
	bytes[0] ^= 0x01;
	return bytes.toString('base64');
}

describe('config.gatewayCredentials', () => {
	it('is a 32-byte key that never shows up when the config is serialized', () => {
		expect(Buffer.isBuffer(config.gatewayCredentials.key)).toBe(true);
		expect(config.gatewayCredentials.key).toHaveLength(32);
		const keyBase64 = config.gatewayCredentials.key.toString('base64');
		expect(JSON.stringify(config)).not.toContain(keyBase64);
		expect(JSON.stringify(config.gatewayCredentials)).toBe('{}');
	});
});

describe('secretBox', () => {
	it('seal/open round-trips {keySecret:"s1", webhookSecret:"w1"}', () => {
		const box = seal({ ...SECRETS }, AAD_A);
		expect(box).toEqual({ v: 1, iv: expect.any(String), tag: expect.any(String), data: expect.any(String) });
		expect(Buffer.from(box.iv, 'base64')).toHaveLength(12);
		expect(Buffer.from(box.tag, 'base64')).toHaveLength(16);
		expect(JSON.stringify(box)).not.toContain('s1');
		expect(open(box, AAD_A)).toEqual(SECRETS);
	});

	it("open with aad 'mer_B|razorpay' of a box sealed for 'mer_A|razorpay' throws", () => {
		const box = seal({ ...SECRETS }, AAD_A);
		const error = thrown(() => open(box, AAD_B));
		expect(error.message).toBe(DECRYPT_ERROR);
		expect(() => open(box, 'mer_A|other_gateway')).toThrow(DECRYPT_ERROR);
	});

	it('two seals of the same value differ (random IV)', () => {
		const first = seal({ ...SECRETS }, AAD_A);
		const second = seal({ ...SECRETS }, AAD_A);
		expect(first.iv).not.toBe(second.iv);
		expect(first.data).not.toBe(second.data);
		expect(open(first, AAD_A)).toEqual(open(second, AAD_A));
	});

	it('a tampered ciphertext, tag or iv, a wrong version or a malformed box all throw the same error', () => {
		const box = seal({ ...SECRETS }, AAD_A);
		const variants = [
			{ ...box, data: flipBit(box.data) },
			{ ...box, tag: flipBit(box.tag) },
			{ ...box, tag: Buffer.from(box.tag, 'base64').subarray(0, 4).toString('base64') }, // truncated tag
			{ ...box, iv: flipBit(box.iv) },
			{ ...box, v: 2 },
			{ ...box, data: undefined },
			{},
			null,
			undefined,
			'not a box',
		];
		for (const variant of variants) {
			const error = thrown(() => open(variant, AAD_A));
			expect(error.message).toBe(DECRYPT_ERROR);
			expect(error.cause).toBeUndefined();
		}
		expect(() => open(box, undefined)).toThrow(DECRYPT_ERROR);
		expect(() => open(box, '')).toThrow(DECRYPT_ERROR);
	});

	it('a box sealed with another key does not open', () => {
		const otherBox = createSecretBox(crypto.randomBytes(32));
		const box = otherBox.seal({ ...SECRETS }, AAD_A);
		expect(otherBox.open(box, AAD_A)).toEqual(SECRETS);
		const error = thrown(() => open(box, AAD_A));
		expect(error.message).toBe(DECRYPT_ERROR);
		expect(error.stack).not.toContain('s1');
	});

	it('seal refuses anything but a plain object, and an empty aad', () => {
		for (const value of [undefined, null, 'secret', 42, ['a'], new Date(), Buffer.from('x')]) {
			expect(() => seal(value, AAD_A)).toThrow('secretBox.seal expects a plain object');
		}
		expect(() => seal({ ...SECRETS }, '')).toThrow('secretBox.seal expects a non-empty aad string');
		expect(() => seal({ ...SECRETS })).toThrow('secretBox.seal expects a non-empty aad string');
	});

	it("createSecretBox copies the key: changing the caller's Buffer afterwards changes nothing", () => {
		const key = crypto.randomBytes(32);
		const original = Buffer.from(key);
		const box = createSecretBox(key);
		const sealedBefore = box.seal({ ...SECRETS }, AAD_A);
		key.fill(0);
		const sealedAfter = box.seal({ ...SECRETS }, AAD_A);
		expect(box.open(sealedBefore, AAD_A)).toEqual(SECRETS);
		// Still sealed with the original key, not with the zeroed Buffer.
		expect(createSecretBox(original).open(sealedAfter, AAD_A)).toEqual(SECRETS);
		expect(() => createSecretBox(Buffer.alloc(32)).open(sealedAfter, AAD_A)).toThrow(DECRYPT_ERROR);
	});

	it('createSecretBox refuses a key that is not 32 bytes, without echoing it', () => {
		const shortKey = crypto.randomBytes(31);
		const error = thrown(() => createSecretBox(shortKey));
		expect(error.message).toBe('secretBox key must be a 32-byte Buffer');
		expect(error.message).not.toContain(shortKey.toString('base64'));
		expect(() => createSecretBox('a'.repeat(32))).toThrow('secretBox key must be a 32-byte Buffer');
	});
});

describe('credentialAad', () => {
	it('is merchantId|gatewayCode with the gateway code trimmed and in lower case', () => {
		expect(credentialAad('mer_A', 'razorpay')).toBe('mer_A|razorpay');
		expect(credentialAad('mer_A', ' RazorPay ')).toBe('mer_A|razorpay');
	});

	it('a box sealed under one spelling of the code opens under another', () => {
		const box = seal({ ...SECRETS }, credentialAad('mer_A', 'RAZORPAY'));
		expect(open(box, credentialAad('mer_A', 'razorpay'))).toEqual(SECRETS);
		expect(() => open(box, credentialAad('mer_B', 'razorpay'))).toThrow(DECRYPT_ERROR);
	});

	it('refuses an empty merchant id or gateway code', () => {
		for (const [merchantId, gatewayCode] of [
			['', 'razorpay'],
			['mer_A', ''],
			['mer_A', '  '],
			[undefined, 'razorpay'],
			['mer_A', null],
		]) {
			expect(() => credentialAad(merchantId, gatewayCode)).toThrow(TypeError);
		}
	});
});

describe('credential masking', () => {
	it('maskSensitiveData masks keySecret and webhookSecret values', () => {
		const masked = maskSensitiveData({
			gatewayCode: 'razorpay',
			publicValues: { keyId: 'rzp_test_Abc123' },
			body: { keySecret: 'ks_plain_value', webhookSecret: 'wh_plain_value' },
			secret: { v: 1, iv: 'aXY=', tag: 'dGFn', data: 'ZGF0YQ==' },
			GATEWAY_CREDENTIALS_KEY: 'cGF5Zmxvdy10ZXN0LWdhdGV3YXktY3JlZHMta2V5MDE=',
			gatewayCredentialsKey: 'cGF5Zmxvdy10ZXN0LWdhdGV3YXktY3JlZHMta2V5MDE=',
		});
		expect(masked).toEqual({
			gatewayCode: 'razorpay',
			publicValues: { keyId: 'rzp_test_Abc123' },
			body: { keySecret: '***', webhookSecret: '***' },
			secret: '***',
			GATEWAY_CREDENTIALS_KEY: '***',
			gatewayCredentialsKey: '***',
		});
	});
});
