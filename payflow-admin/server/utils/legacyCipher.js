'use strict';

const crypto = require('crypto');

/**
 * crypto.createCipher / crypto.createDecipher were removed in Node 22, so on
 * Node 22+ every call throws "crypto.createCipher is not a function".
 *
 * They derived the key and IV from the password with OpenSSL's EVP_BytesToKey
 * (MD5, no salt, 1 iteration). Data already stored with that scheme (OTPs,
 * card numbers) can only be read back with the same derivation, so these
 * helpers reproduce it on top of createCipheriv/createDecipheriv and produce
 * byte-identical output to the removed functions.
 *
 * Keep this for reading/writing EXISTING data. New code should use a random IV
 * and a proper KDF instead.
 */

// OpenSSL EVP_BytesToKey(md5, salt=none, count=1)
function evpBytesToKey(password, keyLength, ivLength) {
    const pw = Buffer.isBuffer(password) ? password : Buffer.from(String(password), 'utf8');
    const needed = keyLength + ivLength;
    const blocks = [];
    let previous = Buffer.alloc(0);
    let length = 0;

    while (length < needed) {
        previous = crypto.createHash('md5').update(Buffer.concat([previous, pw])).digest(); // NOSONAR - required for compatibility with the removed createCipher
        blocks.push(previous);
        length += previous.length;
    }

    const derived = Buffer.concat(blocks);
    return {
        key: derived.subarray(0, keyLength),
        iv: derived.subarray(keyLength, keyLength + ivLength),
    };
}

function deriveKeyAndIv(algorithm, password) {
    const info = crypto.getCipherInfo(algorithm);
    if (!info) {
        throw new Error(`Unknown cipher: ${algorithm}`);
    }
    const ivLength = info.ivLength || 0;
    const { key, iv } = evpBytesToKey(password, info.keyLength, ivLength);
    return { key, iv: ivLength ? iv : null };
}

function createLegacyCipher(algorithm, password) {
    const { key, iv } = deriveKeyAndIv(algorithm, password);
    return crypto.createCipheriv(algorithm, key, iv); // NOSONAR - IV is derived from the password for backward compatibility
}

function createLegacyDecipher(algorithm, password) {
    const { key, iv } = deriveKeyAndIv(algorithm, password);
    return crypto.createDecipheriv(algorithm, key, iv);
}

module.exports = { createLegacyCipher, createLegacyDecipher, evpBytesToKey };
