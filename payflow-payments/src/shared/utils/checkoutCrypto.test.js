/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectRejected"] }] */
const crypto = require('crypto');

const fc = require('fast-check');
const jose = require('node-jose');

const {
	AUD,
	CHECKOUT_IAT_TOLERANCE_SECONDS,
	MAX_JWE_LENGTH,
	decryptCheckoutPayload,
	encryptCheckoutPayload,
	getCheckoutPublicKeyInfo,
	initCheckoutKeys,
	resetCheckoutKeys,
} = require('./checkoutCrypto.js');
const ApiError = require('../../core/ApiError.js');
const AppLogger = require('../loggers/AppLogger.js');

jest.mock('../loggers/AppLogger.js', () => ({ error: jest.fn(), info: jest.fn() }));

jest.setTimeout(60000);

const NOW_S = 1760000000;
const NOW_MS = NOW_S * 1000;
const CTX = { aud: AUD.PAYMENT_SEAMLESS, tid: 'order-1' };

const pemOptions = {
	privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
	publicKeyEncoding: { type: 'spki', format: 'pem' },
};
let keys3072;
let keys2048;
let keysEc;

beforeAll(() => {
	keys3072 = crypto.generateKeyPairSync('rsa', { modulusLength: 3072, ...pemOptions });
	keys2048 = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, ...pemOptions });
	keysEc = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256', ...pemOptions });
});

beforeEach(() => {
	jest.spyOn(Date, 'now').mockReturnValue(NOW_MS);
	initCheckoutKeys({ privateKeyPem: keys3072.privateKey });
});

afterEach(() => {
	jest.restoreAllMocks();
});

// ── helpers: an independent JWE builder so negative tests fail for one reason only ──
const b64u = (input) => Buffer.from(input).toString('base64url');

const goodHeader = () => ({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: getCheckoutPublicKeyInfo().kid });
const goodEnvelope = (metaOverrides = {}, envelopeOverrides = {}) => ({
	m: { iat: NOW_S, aud: AUD.PAYMENT_SEAMLESS, tid: 'order-1', ...metaOverrides },
	d: { hello: 'world' },
	...envelopeOverrides,
});

const forgeJwe = ({ header = goodHeader(), envelope = goodEnvelope(), rawProtected } = {}) => {
	const protectedSegment = rawProtected ?? b64u(JSON.stringify(header));
	const cek = crypto.randomBytes(32);
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv('aes-256-gcm', cek, iv);
	cipher.setAAD(Buffer.from(protectedSegment, 'ascii'));
	const ciphertext = Buffer.concat([cipher.update(JSON.stringify(envelope), 'utf8'), cipher.final()]);
	const wrapped = crypto.publicEncrypt(
		{ key: keys3072.publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
		cek
	);
	return [protectedSegment, b64u(wrapped), b64u(iv), b64u(ciphertext), b64u(cipher.getAuthTag())].join('.');
};

const expectRejected = (fn, reason) => {
	let caught;
	try {
		fn();
	} catch (err) {
		caught = err;
	}
	expect(caught).toBeInstanceOf(ApiError);
	expect(caught.message).toBe('Invalid request');
	expect(caught.statusCode).toBe(400);
	expect(caught.details).toBeUndefined();
	expect(caught.checkoutReason).toBe(reason);
};

const flipMiddleChar = (segment) => {
	const i = Math.floor(segment.length / 2);
	return segment.slice(0, i) + (segment[i] === 'A' ? 'B' : 'A') + segment.slice(i + 1);
};

describe('initCheckoutKeys', () => {
	it('rejects a missing key and names the variable', () => {
		expect(() => initCheckoutKeys({ privateKeyPem: '' })).toThrow(/CHECKOUT_RSA_PRIVATE_KEY/);
	});

	it('rejects garbage that is not a PEM', () => {
		expect(() => initCheckoutKeys({ privateKeyPem: 'not-a-key' })).toThrow(/CHECKOUT_RSA_PRIVATE_KEY/);
	});

	it('rejects an RSA key shorter than 3072 bits', () => {
		expect(() => initCheckoutKeys({ privateKeyPem: keys2048.privateKey })).toThrow(/3072/);
	});

	it('rejects a non-RSA key', () => {
		expect(() => initCheckoutKeys({ privateKeyPem: keysEc.privateKey })).toThrow(/RSA/);
	});

	it('accepts a \\n-escaped single-line PEM', () => {
		const escaped = keys3072.privateKey.replace(/\n/g, '\\n');
		expect(() => initCheckoutKeys({ privateKeyPem: escaped })).not.toThrow();
	});

	it.each([['"'], ["'"]])('accepts a PEM wrapped in %s quotes', (quote) => {
		expect(() => initCheckoutKeys({ privateKeyPem: `${quote}${keys3072.privateKey}${quote}` })).not.toThrow();
	});

	it('derives kid as the RFC 7638 SHA-256 thumbprint of the public key', () => {
		const { n, e } = crypto.createPublicKey(keys3072.privateKey).export({ format: 'jwk' });
		const expected = crypto.createHash('sha256').update(`{"e":"${e}","kty":"RSA","n":"${n}"}`).digest('base64url');
		expect(initCheckoutKeys({ privateKeyPem: keys3072.privateKey }).kid).toBe(expected);
	});

	it('is idempotent for the same key', () => {
		const first = initCheckoutKeys({ privateKeyPem: keys3072.privateKey });
		const second = initCheckoutKeys({ privateKeyPem: keys3072.privateKey });
		expect(second.kid).toBe(first.kid);
	});

	it('defaults to config.checkoutRsaPrivateKey', () => {
		jest.isolateModules(() => {
			jest.doMock('../../config.js', () => ({ checkoutRsaPrivateKey: keys3072.privateKey }));
			const isolated = require('./checkoutCrypto.js');
			expect(isolated.initCheckoutKeys().kid).toBe(getCheckoutPublicKeyInfo().kid);
		});
	});
});

describe('round trip', () => {
	it.each([
		['ASCII', { name: 'John Smith', n: 42 }],
		['Arabic', { name: 'محمد العلي' }],
		['emoji', { note: 'paid ✅ 🎉' }],
	])('decrypts what it encrypted (%s)', (_label, obj) => {
		const jwe = encryptCheckoutPayload(obj, CTX);
		expect(decryptCheckoutPayload(jwe, CTX)).toEqual(obj);
	});

	it('round-trips arbitrary JSON objects', () => {
		fc.assert(
			fc.property(fc.record({ v: fc.jsonValue(), s: fc.string() }), (obj) => {
				const jwe = encryptCheckoutPayload(obj, CTX);
				expect(decryptCheckoutPayload(jwe, CTX)).toEqual(JSON.parse(JSON.stringify(obj)));
			}),
			{ numRuns: 30 }
		);
	});

	it('produces a different ciphertext each time for the same input', () => {
		expect(encryptCheckoutPayload({ a: 1 }, CTX)).not.toBe(encryptCheckoutPayload({ a: 1 }, CTX));
	});

	it('produces a five-segment compact JWE with exactly alg, enc and kid in the header', () => {
		const segments = encryptCheckoutPayload({ a: 1 }, CTX).split('.');
		expect(segments).toHaveLength(5);
		const header = JSON.parse(Buffer.from(segments[0], 'base64url').toString('utf8'));
		expect(Object.keys(header).sort()).toEqual(['alg', 'enc', 'kid']);
		expect(header.alg).toBe('RSA-OAEP-256');
		expect(header.enc).toBe('A256GCM');
	});

	it('refuses to encrypt for an unknown aud, an empty tid or an over-long tid', () => {
		expect(() => encryptCheckoutPayload({}, { aud: 'nope', tid: 't' })).toThrow();
		expect(() => encryptCheckoutPayload({}, { aud: AUD.PAYMENT_SEAMLESS, tid: '' })).toThrow();
		expect(() => encryptCheckoutPayload({}, { aud: AUD.PAYMENT_SEAMLESS, tid: 'x'.repeat(129) })).toThrow();
	});
});

describe('interoperability with an independent JWE implementation (node-jose)', () => {
	const joseKeys = async () => {
		const jwk = crypto.createPrivateKey(keys3072.privateKey).export({ format: 'jwk' });
		const kid = getCheckoutPublicKeyInfo().kid;
		const privateKey = await jose.JWK.asKey({ ...jwk, kid });
		return { kid, privateKey, publicKey: await jose.JWK.asKey(privateKey.toJSON()) };
	};

	it('decrypts a JWE produced by node-jose', async () => {
		const { kid, publicKey } = await joseKeys();
		const jwe = await jose.JWE.createEncrypt(
			{ format: 'compact', fields: { alg: 'RSA-OAEP-256', enc: 'A256GCM', kid } },
			publicKey
		)
			.update(JSON.stringify(goodEnvelope()))
			.final();
		expect(decryptCheckoutPayload(jwe, CTX)).toEqual({ hello: 'world' });
	});

	it('produces a JWE that node-jose decrypts', async () => {
		const { privateKey } = await joseKeys();
		const store = jose.JWK.createKeyStore();
		await store.add(privateKey.toJSON(true));
		const jwe = encryptCheckoutPayload({ hello: 'world' }, CTX);
		const result = await jose.JWE.createDecrypt(store).decrypt(jwe);
		expect(JSON.parse(result.payload.toString('utf8'))).toEqual({
			m: { iat: NOW_S, aud: CTX.aud, tid: CTX.tid },
			d: { hello: 'world' },
		});
	});
});

describe('tampering', () => {
	it.each([[0], [1], [2], [3], [4]])('rejects a JWE with one character changed in segment %i', (index) => {
		const segments = encryptCheckoutPayload({ a: 1 }, CTX).split('.');
		segments[index] = flipMiddleChar(segments[index]);
		const tampered = segments.join('.');
		let caught;
		try {
			decryptCheckoutPayload(tampered, CTX);
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeInstanceOf(ApiError);
		expect(caught.message).toBe('Invalid request');
		expect(caught.details).toBeUndefined();
		expect(typeof caught.checkoutReason).toBe('string');
	});
});

describe('header allow-list', () => {
	// Headers are built lazily: the kid only exists once beforeEach has loaded the key.
	const bad = (overrides) => () => ({ ...goodHeader(), ...overrides });

	it.each([
		['alg RSA1_5', bad({ alg: 'RSA1_5' })],
		['alg dir', bad({ alg: 'dir' })],
		['alg none', bad({ alg: 'none' })],
		['enc A128CBC-HS256', bad({ enc: 'A128CBC-HS256' })],
		['extra member zip', bad({ zip: 'DEF' })],
		['extra member jku', bad({ jku: 'https://evil.example/keys' })],
		['extra member crit', bad({ crit: ['exp'], exp: 1 })],
		['missing kid', () => ({ alg: 'RSA-OAEP-256', enc: 'A256GCM' })],
	])('rejects %s before any private-key operation', (_label, makeHeader) => {
		const spy = jest.spyOn(crypto, 'privateDecrypt');
		expectRejected(() => decryptCheckoutPayload(forgeJwe({ header: makeHeader() }), CTX), 'BAD_HEADER');
		expect(spy).not.toHaveBeenCalled();
	});

	it('rejects a header segment that is not JSON', () => {
		expectRejected(() => decryptCheckoutPayload(forgeJwe({ rawProtected: b64u('not json') }), CTX), 'BAD_HEADER');
	});

	it('rejects an unknown kid before any private-key operation', () => {
		const spy = jest.spyOn(crypto, 'privateDecrypt');
		expectRejected(
			() => decryptCheckoutPayload(forgeJwe({ header: bad({ kid: 'some-other-kid' })() }), CTX),
			'UNKNOWN_KID'
		);
		expect(spy).not.toHaveBeenCalled();
	});
});

describe('binding', () => {
	it.each([[0], [CHECKOUT_IAT_TOLERANCE_SECONDS], [-CHECKOUT_IAT_TOLERANCE_SECONDS]])(
		'accepts iat at %i s from now',
		(delta) => {
			const jwe = forgeJwe({ envelope: goodEnvelope({ iat: NOW_S + delta }) });
			expect(decryptCheckoutPayload(jwe, CTX)).toEqual({ hello: 'world' });
		}
	);

	it.each([[CHECKOUT_IAT_TOLERANCE_SECONDS + 1], [-(CHECKOUT_IAT_TOLERANCE_SECONDS + 1)]])(
		'rejects iat at %i s from now as stale',
		(delta) => {
			const jwe = forgeJwe({ envelope: goodEnvelope({ iat: NOW_S + delta }) });
			expectRejected(() => decryptCheckoutPayload(jwe, CTX), 'STALE');
		}
	);

	it('rejects a different aud', () => {
		const jwe = forgeJwe({ envelope: goodEnvelope({ aud: AUD.PAYMENT_VALIDATE_BIN }) });
		expectRejected(() => decryptCheckoutPayload(jwe, CTX), 'BAD_AUD');
	});

	it('rejects a different tid', () => {
		const jwe = forgeJwe({ envelope: goodEnvelope({ tid: 'order-2' }) });
		expectRejected(() => decryptCheckoutPayload(jwe, CTX), 'BAD_TID');
	});

	it('passes the decrypted data to a tid function and compares its result', () => {
		const jwe = forgeJwe({ envelope: goodEnvelope({ tid: 'o1' }, { d: { orderId: 'o1' } }) });
		const tid = jest.fn((data) => data.orderId);
		expect(decryptCheckoutPayload(jwe, { aud: CTX.aud, tid })).toEqual({ orderId: 'o1' });
		expect(tid).toHaveBeenCalledWith({ orderId: 'o1' });
		expectRejected(() => decryptCheckoutPayload(jwe, { aud: CTX.aud, tid: () => 'different' }), 'BAD_TID');
	});

	it.each([
		['missing m', { m: undefined }],
		['missing d', { d: undefined }],
		['d is an array', { d: [1] }],
		['d is null', { d: null }],
		['m is not an object', { m: 'x' }],
	])('rejects an envelope with %s', (_label, envelopeOverrides) => {
		const jwe = forgeJwe({ envelope: { ...goodEnvelope(), ...envelopeOverrides } });
		expectRejected(() => decryptCheckoutPayload(jwe, CTX), 'BAD_ENVELOPE');
	});

	it.each([
		['missing aud', { aud: undefined }],
		['missing tid', { tid: undefined }],
		['missing iat', { iat: undefined }],
		['non-integer iat', { iat: NOW_S + 0.5 }],
		['string iat', { iat: String(NOW_S) }],
		['empty tid', { tid: '' }],
		['over-long tid', { tid: 'x'.repeat(129) }],
		['numeric tid', { tid: 123 }],
	])('rejects metadata with %s', (_label, metaOverrides) => {
		const jwe = forgeJwe({ envelope: goodEnvelope(metaOverrides) });
		expectRejected(() => decryptCheckoutPayload(jwe, CTX), 'BAD_ENVELOPE');
	});
});

describe('legacy and hostile input', () => {
	it('rejects the old iv:cipher CBC format', () => {
		const key = crypto.randomBytes(32);
		const iv = crypto.randomBytes(16);
		const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
		const legacy = `${iv.toString('base64')}:${cipher.update('{"a":1}', 'utf8', 'base64')}${cipher.final('base64')}`;
		expectRejected(() => decryptCheckoutPayload(legacy, CTX), 'MALFORMED');
	});

	it.each([[undefined], [null], [123], [{}], [''], ['a.b.c'], ['a.b.c.d.+'], ['a.b.c.d.e.f']])(
		'rejects %p as malformed',
		(input) => {
			const spy = jest.spyOn(crypto, 'privateDecrypt');
			expectRejected(() => decryptCheckoutPayload(input, CTX), 'MALFORMED');
			expect(spy).not.toHaveBeenCalled();
		}
	);

	it('rejects an input longer than MAX_JWE_LENGTH without any private-key operation', () => {
		const spy = jest.spyOn(crypto, 'privateDecrypt');
		expectRejected(() => decryptCheckoutPayload('a'.repeat(MAX_JWE_LENGTH + 1), CTX), 'MALFORMED');
		expect(spy).not.toHaveBeenCalled();
	});
});

describe('uninitialised module', () => {
	it('throws a plain Error, not an ApiError, when no key was loaded', () => {
		const jwe = encryptCheckoutPayload({ a: 1 }, CTX);
		resetCheckoutKeys();
		let caught;
		try {
			decryptCheckoutPayload(jwe, CTX);
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeInstanceOf(Error);
		expect(caught).not.toBeInstanceOf(ApiError);
		expect(() => encryptCheckoutPayload({ a: 1 }, CTX)).toThrow();
		expect(() => getCheckoutPublicKeyInfo()).toThrow();
	});
});

describe('getCheckoutPublicKeyInfo', () => {
	it('exposes only the public JWK members', () => {
		const { jwk } = getCheckoutPublicKeyInfo();
		expect(Object.keys(jwk).sort()).toEqual(['alg', 'e', 'kid', 'kty', 'n', 'use']);
		expect(jwk.alg).toBe('RSA-OAEP-256');
		expect(jwk.use).toBe('enc');
		expect(jwk.kty).toBe('RSA');
	});

	it('contains no private-key material anywhere in its serialized form', () => {
		const serialized = JSON.stringify(getCheckoutPublicKeyInfo());
		for (const member of ['"d"', '"p"', '"q"', '"dp"', '"dq"', '"qi"', 'PRIVATE KEY']) {
			expect(serialized).not.toContain(member);
		}
	});

	it('returns the kid both inside the jwk and at top level, and an integer serverTime in seconds', () => {
		const info = getCheckoutPublicKeyInfo();
		expect(info.jwk.kid).toBe(info.kid);
		expect(Number.isInteger(info.serverTime)).toBe(true);
		expect(info.serverTime).toBe(NOW_S);
	});
});

describe('rejection logging', () => {
	beforeEach(() => {
		AppLogger.error.mockReset();
	});

	const rejectWithWrongTid = (extra = {}) => {
		const jwe = forgeJwe({ envelope: goodEnvelope({ tid: 'order-2' }, { d: { marker: 'SECRET-PAN-4111' } }) });
		let caught;
		try {
			decryptCheckoutPayload(jwe, { ...CTX, ...extra });
		} catch (err) {
			caught = err;
		}
		return { jwe, caught };
	};

	it('logs one structured entry with the reason, the audience and the request id', () => {
		rejectWithWrongTid({ requestId: 'req-7' });
		expect(AppLogger.error).toHaveBeenCalledTimes(1);
		expect(AppLogger.error.mock.calls[0][0]).toMatchObject({
			step: 'CHECKOUT_PAYLOAD_REJECTED',
			reqId: 'req-7',
			apiEndPoint: AUD.PAYMENT_SEAMLESS,
			status: 'REJECTED',
			statusCode: 400,
			extraData: { reason: 'BAD_TID', aud: AUD.PAYMENT_SEAMLESS },
		});
	});

	it('logs an empty request id when the caller has none', () => {
		rejectWithWrongTid();
		expect(AppLogger.error.mock.calls[0][0].reqId).toBe('');
	});

	it('logs the reason for a malformed value too', () => {
		expect(() => decryptCheckoutPayload('not-a-jwe', { ...CTX, requestId: 'req-8' })).toThrow('Invalid request');
		expect(AppLogger.error.mock.calls[0][0].extraData.reason).toBe('MALFORMED');
	});

	it('never puts ciphertext, plaintext or the order id into the log entry', () => {
		const { jwe } = rejectWithWrongTid({ requestId: 'req-7' });
		const logged = JSON.stringify(AppLogger.error.mock.calls);
		for (const secret of [jwe, ...jwe.split('.'), 'SECRET-PAN-4111', 'order-1', 'order-2']) {
			expect(logged).not.toContain(secret);
		}
	});

	it('logs nothing when verification succeeds', () => {
		decryptCheckoutPayload(encryptCheckoutPayload({ a: 1 }, CTX), CTX);
		expect(AppLogger.error).not.toHaveBeenCalled();
	});

	it('is not changed by a logger that throws: the caller still gets the same uniform error', () => {
		AppLogger.error.mockImplementation(() => {
			throw new Error('disk full');
		});
		const { caught } = rejectWithWrongTid({ requestId: 'req-7' });
		expect(caught).toBeInstanceOf(ApiError);
		expect(caught.message).toBe('Invalid request');
		expect(caught.checkoutReason).toBe('BAD_TID');
	});
});
