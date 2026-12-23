const {
	canonicalJson,
	generateApiKey,
	generateWebhookSecret,
	hashApiKey,
	hashPassword,
	looksLikeApiKey,
	sha256Hex,
	signPayload,
	timingSafeEqualStr,
	verifyPassword,
	verifySignature,
} = require('./crypto.js');
const { ID_PREFIX, hasPrefix, newId } = require('./ids.js');
const { maskSensitiveData } = require('./maskSensitiveData.js');
const { buildPagination, parsePagination, parseSort } = require('./pagination.js');

describe('signatures', () => {
	const secret = 'whsec_test_secret';
	const body = JSON.stringify({ id: 'evt_1', type: 'payment.captured' });
	const now = 1_800_000_000;

	it('signs as t=<unix>,v1=<hex> and verifies the exact bytes', () => {
		const header = signPayload(secret, body, now);
		expect(header).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/);
		expect(verifySignature(secret, body, header, { nowMs: now * 1000 })).toEqual({
			valid: true,
			reason: null,
			timestampSec: now,
		});
	});

	it('rejects a tampered body, a wrong secret, an old timestamp and bad headers', () => {
		const header = signPayload(secret, body, now);
		const at = { nowMs: now * 1000 };
		expect(verifySignature(secret, `${body} `, header, at)).toMatchObject({
			valid: false,
			reason: 'SIGNATURE_MISMATCH',
		});
		expect(verifySignature('other', body, header, at)).toMatchObject({ valid: false, reason: 'SIGNATURE_MISMATCH' });
		expect(verifySignature(secret, body, header, { nowMs: (now + 301) * 1000 })).toMatchObject({
			valid: false,
			reason: 'TIMESTAMP_OUT_OF_TOLERANCE',
		});
		expect(verifySignature(secret, body, header, { nowMs: (now + 301) * 1000, toleranceSec: 0 }).valid).toBe(true);
		expect(verifySignature(secret, body, undefined, at)).toMatchObject({ valid: false, reason: 'MISSING_HEADER' });
		expect(verifySignature(secret, body, 'v1=abc', at)).toMatchObject({ valid: false, reason: 'MALFORMED_HEADER' });
		expect(verifySignature(secret, body, 't=abc,v1=abc', at)).toMatchObject({
			valid: false,
			reason: 'MALFORMED_HEADER',
		});
	});

	it('supports secret rotation: any current secret verifies', () => {
		const header = signPayload(['whsec_new', 'whsec_old'], body, now);
		expect(header.split(',')).toHaveLength(3);
		const at = { nowMs: now * 1000 };
		expect(verifySignature('whsec_old', body, header, at).valid).toBe(true);
		expect(verifySignature('whsec_new', body, header, at).valid).toBe(true);
		expect(verifySignature(['whsec_x', 'whsec_old'], body, header, at).valid).toBe(true);
		expect(verifySignature('whsec_x', body, header, at).valid).toBe(false);
	});
});

describe('hashing helpers', () => {
	it('canonicalJson is independent of key order', () => {
		expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe(
			canonicalJson({ a: { c: null, d: [3, { y: 2, z: 1 }] }, b: 1 })
		);
		expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
		expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
	});

	it('timingSafeEqualStr compares strings of any length', () => {
		expect(timingSafeEqualStr('abc', 'abc')).toBe(true);
		expect(timingSafeEqualStr('abc', 'abd')).toBe(false);
		expect(timingSafeEqualStr('abc', 'abcd')).toBe(false);
		expect(timingSafeEqualStr('abc', undefined)).toBe(false);
	});

	it('generates API keys that are stored as a hash with a display prefix', () => {
		const key = generateApiKey();
		expect(key.secret).toMatch(/^pf_sk_[0-9A-Za-z]{40}$/);
		expect(key.keyHash).toBe(hashApiKey(key.secret));
		expect(key.prefix).toBe(key.secret.slice(0, 12));
		expect(key.last4).toBe(key.secret.slice(-4));
		expect(looksLikeApiKey(key.secret)).toBe(true);
		expect(looksLikeApiKey('pf_sk_short')).toBe(false);
		expect(generateApiKey().secret).not.toBe(key.secret);
		expect(generateWebhookSecret()).toMatch(/^whsec_[0-9A-Za-z]{32}$/);
	});

	it('hashes and verifies passwords', async () => {
		const hash = await hashPassword('Correct@Horse1');
		expect(hash).not.toContain('Correct@Horse1');
		expect(await verifyPassword('Correct@Horse1', hash)).toBe(true);
		expect(await verifyPassword('wrong', hash)).toBe(false);
		expect(await verifyPassword('anything', undefined)).toBe(false);
	});
});

describe('ids, masking, pagination', () => {
	it('creates prefixed ids', () => {
		const id = newId('payment');
		expect(id).toMatch(/^pay_[0-9A-Za-z]{22}$/);
		expect(hasPrefix(id, 'payment')).toBe(true);
		expect(hasPrefix(id, 'refund')).toBe(false);
		expect(ID_PREFIX.merchant).toBe('mer');
		expect(() => newId('nonsense')).toThrow();
		expect(new Set(Array.from({ length: 1000 }, () => newId('payment'))).size).toBe(1000);
	});

	it('masks secrets, card numbers and credentials wherever they are nested', () => {
		const masked = maskSensitiveData({
			password: 'hunter2',
			apiKey: 'pf_sk_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN',
			headers: { authorization: 'Bearer abc.def.ghi', 'x-api-key': 'pf_sk_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN' },
			card: { number: '4111111111111111', cvv: '123', last4: '1111' },
			nested: [{ secret: 'whsec_abcdefghijklmnopqrstuvwxyz012345' }],
			amount: 500000,
		});
		const text = JSON.stringify(masked);
		for (const leak of [
			'hunter2',
			'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN',
			'abc.def.ghi',
			'4111111111111111',
			'"123"',
		]) {
			expect(text).not.toContain(leak);
		}
		expect(masked.amount).toBe(500000);
		expect(masked.card.last4).toBe('1111');
		expect(masked.card.number).toBe('***1111');
		expect(maskSensitiveData('order 1234567890123 placed')).toBe('order 1234567890123 placed');
	});

	it('parses pagination and sort defensively', () => {
		expect(parsePagination({})).toMatchObject({ page: 1, limit: 20, skip: 0 });
		expect(parsePagination({ page: '3', limit: '50' })).toMatchObject({ page: 3, limit: 50, skip: 100 });
		expect(parsePagination({ page: '-2', limit: '100000' })).toMatchObject({ page: 1, limit: 100 });
		expect(parsePagination({ page: 'abc', limit: 'x' })).toMatchObject({ page: 1, limit: 20 });
		expect(buildPagination(2, 20, 41)).toEqual({ currentPage: 2, limit: 20, totalPages: 3, totalItems: 41 });
		expect(buildPagination(1, 20, 0)).toEqual({ currentPage: 1, limit: 20, totalPages: 0, totalItems: 0 });
		expect(parseSort('-amount', ['amount', 'createdAt'])).toEqual({ field: 'amount', sort: { amount: -1, _id: -1 } });
		expect(parseSort('amount', ['amount', 'createdAt']).sort).toEqual({ amount: 1, _id: 1 });
		expect(parseSort(undefined, ['amount', 'createdAt']).sort).toEqual({ createdAt: -1, _id: -1 });
		expect(parseSort('passwordHash', ['amount', 'createdAt'])).toEqual({ field: 'passwordHash', sort: null });
	});
});
