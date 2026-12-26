/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect"] }] */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const {
	AUD,
	decryptCheckoutPayload,
	getCheckoutPublicKeyInfo,
	initCheckoutKeys,
	resetCheckoutKeys,
} = require('./checkoutCrypto.js');
const { CheckoutCrypto } = require('../../../public/js/payflow-checkout-crypto.js');

jest.setTimeout(60000);

const CTX = { aud: AUD.PAYMENT_SEAMLESS, tid: 'order-1' };
const BODY_LIMIT_BYTES = 20 * 1024; // express.json({ limit: '20kb' }) in src/app.js

let privateKeyPem;

beforeAll(() => {
	({ privateKey: privateKeyPem } = crypto.generateKeyPairSync('rsa', {
		modulusLength: 3072,
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
		publicKeyEncoding: { type: 'spki', format: 'pem' },
	}));
});

beforeEach(() => {
	initCheckoutKeys({ privateKeyPem });
});

afterEach(() => {
	jest.restoreAllMocks();
	resetCheckoutKeys();
});

// Same body the real GET /api/checkout/public-key returns: { status, message, data: { jwk, kid, serverTime } }.
const keyResponse = (data = getCheckoutPublicKeyInfo()) => ({
	ok: true,
	json: async () => ({ status: true, message: 'Checkout public key', data }),
});
const stubFetch = () => jest.fn(async () => keyResponse());

describe('CheckoutCrypto', () => {
	it('encrypts so the server module decrypts it', async () => {
		const browser = new CheckoutCrypto({ fetchImpl: stubFetch() });
		const jwe = await browser.encryptJSON({ cardnumber: '4111111111111111', amount: 10 }, CTX);
		expect(decryptCheckoutPayload(jwe, CTX)).toEqual({ cardnumber: '4111111111111111', amount: 10 });
	});

	it('uses the same audience constants as the server (and they are frozen)', () => {
		expect(CheckoutCrypto.AUD).toEqual(AUD);
		expect(Object.isFrozen(CheckoutCrypto.AUD)).toBe(true);
	});

	it('requests the documented key URL', async () => {
		const fetchImpl = stubFetch();
		await new CheckoutCrypto({ fetchImpl }).encryptJSON({ a: 1 }, CTX);
		expect(fetchImpl.mock.calls[0][0]).toBe('/api/checkout/public-key');
	});

	it('shares one key fetch between concurrent first calls and later calls', async () => {
		const fetchImpl = stubFetch();
		const browser = new CheckoutCrypto({ fetchImpl });
		await Promise.all([
			browser.encryptJSON({ a: 1 }, CTX),
			browser.encryptJSON({ a: 2 }, CTX),
			browser.encryptJSON({ a: 3 }, CTX),
		]);
		await browser.encryptJSON({ a: 4 }, CTX);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('does not cache a failed key fetch', async () => {
		const fetchImpl = jest
			.fn()
			.mockRejectedValueOnce(new Error('network down'))
			.mockImplementation(async () => keyResponse());
		const browser = new CheckoutCrypto({ fetchImpl });
		await expect(browser.encryptJSON({ a: 1 }, CTX)).rejects.toThrow();
		const jwe = await browser.encryptJSON({ a: 1 }, CTX);
		expect(decryptCheckoutPayload(jwe, CTX)).toEqual({ a: 1 });
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});

	it.each([
		['a network error', () => jest.fn().mockRejectedValue(new Error('offline'))],
		['a non-OK response', () => jest.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({}) })],
		['a body without a key', () => jest.fn().mockResolvedValue(keyResponse({ kid: 'x', serverTime: 1 }))],
		['a non-RSA key', () => jest.fn().mockResolvedValue(keyResponse({ jwk: { kty: 'EC' }, kid: 'x', serverTime: 1 }))],
	])('fails closed on %s: no ciphertext is produced', async (_label, makeFetch) => {
		const browser = new CheckoutCrypto({ fetchImpl: makeFetch() });
		await expect(browser.encryptJSON({ cardnumber: '4111111111111111' }, CTX)).rejects.toThrow();
	});

	it.each([
		['no options', undefined],
		['a missing aud', { tid: 'order-1' }],
		['an unknown aud', { aud: 'payment.unknown', tid: 'order-1' }],
		['a missing tid', { aud: AUD.PAYMENT_SEAMLESS }],
		['an empty tid', { aud: AUD.PAYMENT_SEAMLESS, tid: '' }],
		['an over-long tid', { aud: AUD.PAYMENT_SEAMLESS, tid: 'x'.repeat(129) }],
		['a non-string tid', { aud: AUD.PAYMENT_SEAMLESS, tid: 123 }],
	])('rejects %s before touching the network', async (_label, options) => {
		const fetchImpl = stubFetch();
		await expect(new CheckoutCrypto({ fetchImpl }).encryptJSON({ a: 1 }, options)).rejects.toThrow(/aud|tid/i);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('rejects a payload that is not a JSON object', async () => {
		const browser = new CheckoutCrypto({ fetchImpl: stubFetch() });
		await expect(browser.encryptJSON('text', CTX)).rejects.toThrow();
		await expect(browser.encryptJSON(null, CTX)).rejects.toThrow();
	});

	it('is accepted by the server even when the device clock is 2 hours ahead', async () => {
		const browser = new CheckoutCrypto({ fetchImpl: stubFetch(), now: () => Date.now() + 2 * 60 * 60 * 1000 });
		const jwe = await browser.encryptJSON({ a: 1 }, CTX);
		expect(decryptCheckoutPayload(jwe, CTX)).toEqual({ a: 1 });
	});

	it('is accepted by the server even when the device clock is 3 hours behind', async () => {
		const browser = new CheckoutCrypto({ fetchImpl: stubFetch(), now: () => Date.now() - 3 * 60 * 60 * 1000 });
		const jwe = await browser.encryptJSON({ a: 1 }, CTX);
		expect(decryptCheckoutPayload(jwe, CTX)).toEqual({ a: 1 });
	});

	it.each([
		['Arabic', { name: 'محمد العلي' }],
		['emoji', { note: 'paid ✅ 🎉' }],
		['mixed accents', { name: 'José Müller – Zoë' }],
	])('round-trips %s text byte-exact', async (_label, obj) => {
		const browser = new CheckoutCrypto({ fetchImpl: stubFetch() });
		const jwe = await browser.encryptJSON(obj, CTX);
		expect(decryptCheckoutPayload(jwe, CTX)).toEqual(obj);
	});

	it('keeps a 12,000-character payload under the 20 KB request-body limit', async () => {
		const browser = new CheckoutCrypto({ fetchImpl: stubFetch() });
		const jwe = await browser.encryptJSON({ order: 'x'.repeat(12000) }, CTX);
		expect(JSON.stringify({ payload: jwe }).length).toBeLessThan(BODY_LIMIT_BYTES);
	});

	it('produces a different ciphertext on every call for the same input', async () => {
		const browser = new CheckoutCrypto({ fetchImpl: stubFetch() });
		const first = await browser.encryptJSON({ a: 1 }, CTX);
		const second = await browser.encryptJSON({ a: 1 }, CTX);
		expect(first).not.toBe(second);
	});

	it('imports the public key as non-extractable', async () => {
		const spy = jest.spyOn(globalThis.crypto.subtle, 'importKey');
		await new CheckoutCrypto({ fetchImpl: stubFetch() }).encryptJSON({ a: 1 }, CTX);
		const jwkImport = spy.mock.calls.find((call) => call[0] === 'jwk');
		expect(jwkImport).toBeDefined();
		expect(jwkImport[3]).toBe(false);
	});
});

describe('browser global wiring (classic <script>, no CommonJS)', () => {
	const source = fs.readFileSync(path.join(__dirname, '../../../public/js/payflow-checkout-crypto.js'), 'utf8');

	const loadAsClassicScript = () => {
		const sandbox = { window: {}, TextEncoder, crypto: globalThis.crypto, console };
		vm.runInNewContext(source, sandbox);
		return sandbox.window;
	};

	it('defines window.cryptoUtils with encryptJSON, keeping the name the page scripts already use', () => {
		const win = loadAsClassicScript();
		expect(win.cryptoUtils).toBeDefined();
		expect(typeof win.cryptoUtils.encryptJSON).toBe('function');
	});

	it('defines window.CheckoutCrypto with the audience constants the pages pass as aud', () => {
		const win = loadAsClassicScript();
		expect({ ...win.CheckoutCrypto.AUD }).toEqual({ ...AUD });
	});

	it('is a fresh, unconfigured instance (nothing is fetched until the first encrypt)', () => {
		const win = loadAsClassicScript();
		expect(win.cryptoUtils._keyPromise).toBeNull();
	});
});
