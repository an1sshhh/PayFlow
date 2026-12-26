/**
 * decryptCached — process-wide cache for decrypted auth tokens
 *
 * Cryptr.decrypt runs a synchronous 100k-iteration PBKDF2 (~35-50ms) that blocks
 * the event loop. A session sends the same ciphertext on every request, so the
 * result is cached across requests.
 *
 * 1. Real round trip: returns the plaintext and runs PBKDF2 only once per token
 * 2. A repeat call from a different request (or no request) hits the cache
 * 3. Different tokens are decrypted independently
 * 4. Entries expire after the TTL
 * 5. The cache is bounded and evicts the least recently used token
 * 6. A failed decrypt is never cached (invalid tokens keep throwing)
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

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
  vi.useRealTimers();
});

describe('decryptCached() with the real Cryptr implementation', () => {
  it('returns the plaintext and runs PBKDF2 only once across requests', () => {
    const token = cryptoService.encrypt('header.payload.signature');
    const pbkdf2 = vi.spyOn(nodeCrypto, 'pbkdf2Sync');

    const first = cryptoService.decryptCached({}, token);
    const second = cryptoService.decryptCached({}, token); // a different request object
    const third = cryptoService.decryptCached(null, token); // no request at all

    expect(first).toBe('header.payload.signature');
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(pbkdf2).toHaveBeenCalledTimes(1);
  });
});

describe('decryptCached() cache behaviour', () => {
  let decrypt;

  beforeEach(() => {
    decrypt = vi.spyOn(cryptoService, 'decrypt').mockImplementation((m) => `plain:${m}`);
  });

  it('decrypts different tokens independently', () => {
    expect(cryptoService.decryptCached(null, 'tok-a')).toBe('plain:tok-a');
    expect(cryptoService.decryptCached(null, 'tok-b')).toBe('plain:tok-b');
    expect(cryptoService.decryptCached(null, 'tok-a')).toBe('plain:tok-a');
    expect(decrypt).toHaveBeenCalledTimes(2);
  });

  it('expires entries after the TTL', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    cryptoService.decryptCached(null, 'tok-ttl');
    vi.setSystemTime(new Date('2026-01-01T00:04:59Z'));
    cryptoService.decryptCached(null, 'tok-ttl');
    expect(decrypt).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2026-01-01T00:05:01Z'));
    cryptoService.decryptCached(null, 'tok-ttl');
    expect(decrypt).toHaveBeenCalledTimes(2);
  });

  it('is bounded and evicts the least recently used token', () => {
    for (let i = 0; i < 500; i++) cryptoService.decryptCached(null, `lru-${i}`);
    expect(decrypt).toHaveBeenCalledTimes(500);

    // Touch lru-0 so it becomes the most recently used, then overflow the cap.
    cryptoService.decryptCached(null, 'lru-0');
    cryptoService.decryptCached(null, 'lru-500');
    expect(decrypt).toHaveBeenCalledTimes(501);

    cryptoService.decryptCached(null, 'lru-0'); // still cached
    expect(decrypt).toHaveBeenCalledTimes(501);

    cryptoService.decryptCached(null, 'lru-1'); // was evicted
    expect(decrypt).toHaveBeenCalledTimes(502);
  });

  it('does not cache a failed decrypt', () => {
    decrypt
      .mockImplementationOnce(() => {
        throw new Error('bad token');
      })
      .mockImplementationOnce(() => 'recovered');

    expect(() => cryptoService.decryptCached(null, 'tok-bad')).toThrow('bad token');
    expect(cryptoService.decryptCached(null, 'tok-bad')).toBe('recovered');
    expect(decrypt).toHaveBeenCalledTimes(2);
  });
});
