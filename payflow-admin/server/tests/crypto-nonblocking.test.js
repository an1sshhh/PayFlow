/**
 * Event-loop friendly crypto helpers
 *
 * 1. aes256Encrypt/aes256Decrypt derive the scrypt key once, and still round trip
 * 2. encryptAsync/decryptAsync are interchangeable with encrypt/decrypt
 *    (same Cryptr format), and never call pbkdf2Sync
 * 3. Merchant restrictcard hooks decrypt every card (and keep legacy plaintext)
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

let cryptoService;
let nodeCrypto;

beforeAll(() => {
  // config.js reads AES_SECRET from the environment / .env at load time.
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  nodeCrypto = require('crypto');
  cryptoService = require('../services/crypto');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('aes256Encrypt / aes256Decrypt', () => {
  it('round trips values, including single-block ones', () => {
    for (const value of ['ABCDE1234F', 'a much longer value that spans several AES blocks']) {
      expect(cryptoService.aes256Decrypt(cryptoService.aes256Encrypt(value))).toBe(value);
    }
  });

  it('derives the scrypt key only once across calls', () => {
    cryptoService.aes256Encrypt('warm-up'); // key may already be cached by an earlier test
    const scrypt = vi.spyOn(nodeCrypto, 'scryptSync');

    const enc = cryptoService.aes256Encrypt('ABCDE1234F');
    cryptoService.aes256Decrypt(enc);
    cryptoService.aes256Encrypt('another');

    expect(scrypt).not.toHaveBeenCalled();
  });
});

describe('encryptAsync / decryptAsync', () => {
  it('reads values written by the sync encrypt(), and vice versa', async () => {
    const syncEnc = cryptoService.encrypt('4111111111111111');
    expect(await cryptoService.decryptAsync(syncEnc)).toBe('4111111111111111');

    const asyncEnc = await cryptoService.encryptAsync('5500000000000004');
    expect(cryptoService.decrypt(asyncEnc)).toBe('5500000000000004');
  });

  it('does not run the blocking pbkdf2Sync', async () => {
    const pbkdf2Sync = vi.spyOn(nodeCrypto, 'pbkdf2Sync');

    const enc = await cryptoService.encryptAsync('4111111111111111');
    await cryptoService.decryptAsync(enc);

    expect(pbkdf2Sync).not.toHaveBeenCalled();
  });

  it('rejects for a value that is not Cryptr output', async () => {
    await expect(cryptoService.decryptAsync('411111')).rejects.toThrow();
  });
});

describe('Merchant restrictcard hooks', () => {
  let merchantSchema;

  beforeAll(() => {
    merchantSchema = require('../models/merchant').schema;
  });

  // Pick our hook out of the ones Mongoose/plugins register (timestamps, audit).
  const ours = (hooks) => hooks.find(h => /restrictcard|decryptRestrictCards/.test(h.fn.toString())).fn;
  const postHook = (name) => ours(merchantSchema.s.hooks._posts.get(name));
  const preHook = (name) => ours(merchantSchema.s.hooks._pres.get(name));

  it('post find decrypts every card on every merchant and keeps legacy plaintext', async () => {
    const docs = [
      { monitoring: { restrictcard: [{ value: cryptoService.encrypt('4111111111111111') }, { value: '5500000000000004' }] } },
      { monitoring: { restrictcard: [{ value: cryptoService.encrypt('340000000000009') }] } },
      { monitoring: {} },
    ];

    await postHook('find').call({}, docs);

    expect(docs[0].monitoring.restrictcard.map(c => c.value)).toEqual(['4111111111111111', '5500000000000004']);
    expect(docs[1].monitoring.restrictcard[0].value).toBe('340000000000009');
  });

  it('post findOne decrypts a single document', async () => {
    const doc = { monitoring: { restrictcard: [{ value: cryptoService.encrypt('4111111111111111') }] } };

    await postHook('findOne').call({}, doc);

    expect(doc.monitoring.restrictcard[0].value).toBe('4111111111111111');
  });

  it('pre findOneAndUpdate encrypts cards so the sync decrypt() can read them', async () => {
    const query = { _update: { monitoring: { restrictcard: [{ value: '4111111111111111' }] } } };

    await preHook('findOneAndUpdate').call(query);

    const stored = query._update.monitoring.restrictcard[0].value;
    expect(stored).not.toBe('4111111111111111');
    expect(cryptoService.decrypt(stored)).toBe('4111111111111111');
  });
});
