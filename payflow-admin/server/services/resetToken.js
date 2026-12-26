'use strict';

/**
 * Password reset / set-password link tokens.
 *
 * The emailed link carries a 256-bit random token. Only its SHA-256 is stored
 * (in user_reset_password.token / merchant_reset_password.token), so a DB read
 * does not reveal usable links. Lookups are by hash, so there is nothing to
 * guess from database ids (the old links used the record's ObjectId).
 */
const crypto = require('crypto');

const TOKEN_RE = /^[a-f0-9]{64}$/;

function hashResetToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** Returns { token, tokenHash }. Put `token` in the link, store `tokenHash`. */
function generateResetToken() {
    const token = crypto.randomBytes(32).toString('hex');
    return { token, tokenHash: hashResetToken(token) };
}

function isWellFormedResetToken(token) {
    return typeof token === 'string' && TOKEN_RE.test(token);
}

module.exports = { generateResetToken, hashResetToken, isWellFormedResetToken };
