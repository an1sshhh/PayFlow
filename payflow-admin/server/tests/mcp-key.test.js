/**
 * Unit tests for the MCP key generator (utils/mcp-key.js).
 *
 * The one mistake that breaks every key is hashing the whole token instead of the
 * secret half: the MCP server hashes only the secret, so those keys never verify.
 */

import { describe, it, expect } from 'vitest';

// sealToken/openToken encrypt with AES_SECRET, which config reads once when it loads.
process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';

const crypto = require('crypto');
const { generateMerchantKey, hashSecret, sealToken, openToken, parseExpectedKeyId, KEY_ID_PATTERN } = require('../utils/mcp-key');
const McpMerchantAccess = require('../models/mcpMerchantAccess');

const TOKEN_PATTERN = /^vmcp_([0-9a-f]{16})_([0-9a-f]{64})$/;
const sha256 = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

describe('generateMerchantKey', () => {
    it('produces vmcp_<16 hex>_<64 hex>', () => {
        const { token } = generateMerchantKey();
        expect(token).toMatch(TOKEN_PATTERN);
    });

    it('returns the key id that is embedded in the token', () => {
        const { token, keyId } = generateMerchantKey();
        expect(TOKEN_PATTERN.exec(token)[1]).toBe(keyId);
        expect(keyId).toMatch(KEY_ID_PATTERN);
    });

    it('hashes ONLY the secret half, never the whole token', () => {
        const { token, keyHash } = generateMerchantKey();
        const [, , secret] = TOKEN_PATTERN.exec(token);
        expect(keyHash).toBe(sha256(secret));
        expect(keyHash).not.toBe(sha256(token));
    });

    it('returns a 64-char hex hash that does not contain the secret', () => {
        const { token, keyHash } = generateMerchantKey();
        const [, , secret] = TOKEN_PATTERN.exec(token);
        expect(keyHash).toMatch(/^[0-9a-f]{64}$/);
        expect(keyHash).not.toContain(secret);
    });

    it('gives a different key each time', () => {
        const keys = Array.from({ length: 50 }, () => generateMerchantKey());
        expect(new Set(keys.map((k) => k.token)).size).toBe(50);
        expect(new Set(keys.map((k) => k.keyId)).size).toBe(50);
    });
});

describe('hashSecret', () => {
    it('is hex SHA-256 of the input', () => {
        expect(hashSecret('abc')).toBe(sha256('abc'));
    });

    it('treats null and undefined as an empty string rather than throwing', () => {
        expect(hashSecret(undefined)).toBe(sha256(''));
        expect(hashSecret(null)).toBe(sha256(''));
    });
});

describe('parseExpectedKeyId', () => {
    it('is undefined when the caller did not send it', () => {
        expect(parseExpectedKeyId(undefined)).toBeUndefined();
        expect(parseExpectedKeyId({})).toBeUndefined();
    });

    it('keeps null, meaning "the operator saw no key"', () => {
        expect(parseExpectedKeyId({ expected_key_id: null })).toBeNull();
    });

    it('accepts a well-formed key id', () => {
        expect(parseExpectedKeyId({ expected_key_id: '3f9a1c07d2b84e55' })).toBe('3f9a1c07d2b84e55');
    });

    it.each(['short', '3F9A1C07D2B84E55', '3f9a1c07d2b84e5g', 12, {}, ''])('rejects %j as malformed', (value) => {
        expect(parseExpectedKeyId({ expected_key_id: value })).toBe(false);
    });
});

describe('sealToken and openToken: the copy that lets an admin show a token again', () => {
    it('opens back to the same token, and the sealed text does not contain it', async () => {
        const { token, keyId, keyHash } = generateMerchantKey();
        const sealed = await sealToken(token);
        expect(sealed).not.toContain(TOKEN_PATTERN.exec(token)[2]);
        expect(await openToken(sealed, { keyId, keyHash })).toBe(token);
    });

    it('refuses a copy that belongs to a different key', async () => {
        const one = generateMerchantKey();
        const two = generateMerchantKey();
        expect(await openToken(await sealToken(one.token), { keyId: two.keyId, keyHash: two.keyHash })).toBeNull();
    });

    it('refuses a copy for another key id even when its secret hashes to the stored hash', async () => {
        const { token, keyId, keyHash } = generateMerchantKey();
        const secret = TOKEN_PATTERN.exec(token)[2];
        const relabelled = `vmcp_${keyId.replace(/^./, keyId[0] === 'a' ? 'b' : 'a')}_${secret}`;
        expect(await openToken(await sealToken(relabelled), { keyId, keyHash })).toBeNull();
    });

    it('refuses a copy whose secret does not hash to the stored hash, even for the same key id', async () => {
        const { token, keyId } = generateMerchantKey();
        expect(await openToken(await sealToken(token), { keyId, keyHash: sha256('some-other-secret') })).toBeNull();
    });

    it('refuses something that opens to text which is not a token', async () => {
        const { keyId, keyHash } = generateMerchantKey();
        expect(await openToken(await sealToken('hello'), { keyId, keyHash })).toBeNull();
    });

    it.each(['not-ciphertext', '', undefined, null])('refuses %j instead of throwing', async (sealed) => {
        const { keyId, keyHash } = generateMerchantKey();
        expect(await openToken(sealed, { keyId, keyHash })).toBeNull();
    });
});

describe('mcpMerchantAccess model', () => {
    it('keeps key_token_enc: an undeclared field would be dropped silently on every save', () => {
        const doc = new McpMerchantAccess({ mid: 'MID_001', key_id: '3f9a1c07d2b84e55', key_hash: 'h', key_token_enc: 'sealed' });
        expect(doc.toObject().key_token_enc).toBe('sealed');
    });
});
