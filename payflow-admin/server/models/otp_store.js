
const mongoose = require('mongoose');
const { createLegacyCipher } = require('../utils/legacyCipher');
const keystore = require("../services/keystore");
const config = require("../config.js");


const OTPSchema = new mongoose.Schema({
    // Legacy plain/encrypted OTP. The email service now writes only otpHash.
    otp: { type: String },
    // HMAC-SHA256 of the OTP (services/otpHash.js).
    otpHash: { type: String },
    email: { type: String, unique: true },
    // NOTE: despite the name, this holds the time the OTP was ISSUED. The
    // email service writes it; checkOtp adds config.otp_expiry minutes.
    expiresAt: {
        type: Date,
        required: true
    },
    // Failed verification attempts against the OTP issued at `otpFailedFor`.
    // Keyed by issue time so a freshly issued OTP starts from zero without the
    // email service having to reset the counter.
    otpFailedCount: { type: Number, default: 0 },
    otpFailedFor: { type: Date },
    // One-time proof that OTP verification passed. /auth/login requires the
    // matching ticket before it creates a session. Only the SHA-256 is stored.
    loginTicketHash: { type: String },
    loginTicketExpiresAt: { type: Date }
}, { timestamps: true });



OTPSchema.pre('save', function (next) {
    if (!this.otp) return next();
    const encryptionKey = keystore.decrypt(config.encrypt_password);
    const cipher = createLegacyCipher('aes-256-cbc', encryptionKey);
    let encrypted = cipher.update(this.otp, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    this.otp = encrypted;
    next();
});



OTPSchema.pre('updateOne', function (next) {
    if (this._update && this._update.otp) {
        const encryptionKey = keystore.decrypt(config.encrypt_password);
        const cipher = createLegacyCipher('aes-256-cbc', encryptionKey);
        let encrypted = cipher.update(this._update.otp, 'utf8', 'hex');
        encrypted += cipher.final('hex');
        this._update.otp = encrypted;
    }
    next();
});

module.exports = mongoose.model("otp_store", OTPSchema);