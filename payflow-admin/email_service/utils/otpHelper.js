const crypto = require('crypto');
const randomstring = require('randomstring');

/**
 * Generate OTP with specified length
 */
function generateOTP(otpLength) {
    return randomstring.generate({
        length: otpLength,
        charset: 'numeric'
    });
}

/**
 * Keyed hash of an OTP, so the database never holds a usable code.
 * Must match server/services/otpHash.js (same key, same message format).
 * Key: ENCRYPT_PASSWORD, shared by the API server and the email service.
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

module.exports = {
    generateOTP,
    hashOTP
};
