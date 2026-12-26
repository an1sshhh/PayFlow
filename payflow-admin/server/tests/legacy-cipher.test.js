/**
 * Legacy cipher shim — replacement for the crypto.createCipher / createDecipher
 * functions that were removed in Node 22.
 *
 * The expected ciphertexts below were produced by the REAL crypto.createCipher
 * on Node 20 (and the first one is also what
 * `openssl enc -aes-256-cbc -md md5 -nosalt -k testpass` prints), so these
 * tests prove the shim stays byte-compatible with data already stored in the DB
 * (OTPs, card numbers).
 *
 * 1. Encrypting reproduces the exact bytes the old createCipher produced
 * 2. Decrypting reads data that the old createCipher wrote
 * 3. Round-trips for assorted plaintext lengths / passwords
 * 4. Unknown ciphers fail loudly
 */

import { describe, it, expect } from 'vitest';

const { createLegacyCipher, createLegacyDecipher } = require('../utils/legacyCipher');

const VECTORS = [
  { password: 'testpass', plain: '123456', hex: '0d410bfc352815b82521a3dcb248bfb1' },
  {
    password: 'Pässwörd-密码',
    plain: '4111111111111111',
    hex: '2e704f52dd4db4a5a50e1e412f63a3b82c436d60ecb068dc4ebb372b57406e0e',
  },
  {
    password: 'a'.repeat(64),
    plain: 'a'.repeat(33),
    hex: 'e76d5aa3c53f29acf965c5320acbc12b320e0c0429b0fc31628a729b93a32f310787551b09c8d5abd948d2dc5fbee1a7',
  },
];

const encrypt = (password, plain) => {
  const cipher = createLegacyCipher('aes-256-cbc', password);
  return cipher.update(plain, 'utf8', 'hex') + cipher.final('hex');
};

const decrypt = (password, hex) => {
  const decipher = createLegacyDecipher('aes-256-cbc', password);
  return decipher.update(hex, 'hex', 'utf8') + decipher.final('utf8');
};

describe('createLegacyCipher()', () => {
  it.each(VECTORS)('reproduces the old createCipher output for "$plain"', ({ password, plain, hex }) => {
    expect(encrypt(password, plain)).toBe(hex);
  });

  it('accepts a Buffer password the same way as the old API', () => {
    expect(encrypt(Buffer.from('testpass'), '123456')).toBe(VECTORS[0].hex);
  });

  it('throws for an unknown cipher', () => {
    expect(() => createLegacyCipher('not-a-cipher', 'pw')).toThrow(/Unknown cipher/);
  });
});

describe('createLegacyDecipher()', () => {
  it.each(VECTORS)('decrypts data written by the old createCipher ("$plain")', ({ password, plain, hex }) => {
    expect(decrypt(password, hex)).toBe(plain);
  });

  it('round-trips plaintexts around the AES block size', () => {
    for (const length of [0, 1, 15, 16, 17, 32, 100]) {
      const plain = 'x'.repeat(length);
      expect(decrypt('some-password', encrypt('some-password', plain))).toBe(plain);
    }
  });

  it('fails to decrypt with the wrong password', () => {
    expect(() => decrypt('wrong-password', VECTORS[0].hex)).toThrow();
  });
});
