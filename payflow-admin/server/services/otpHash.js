'use strict';

const crypto = require('crypto');

/**
 * Keyed hash of an OTP. Must match email_service/utils/otpHelper.js hashOTP
 * (same key, same message format). The email service stores only this hash.
 */
function hashOTP(email, otp) {
    const key = process.env.ENCRYPT_PASSWORD;
    if (!key) {
        throw new Error('ENCRYPT_PASSWORD is not set; cannot hash OTP');
    }
    return crypto
        .createHmac('sha256', key)
        .update(`otp:v1:${String(email).trim().toLowerCase()}:${String(otp)}`)
        .digest('hex');
}

module.exports = { hashOTP };
