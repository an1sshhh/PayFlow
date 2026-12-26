const mongoose = require('mongoose');

const OTPSchema = new mongoose.Schema({
    // Legacy plain OTP (no longer written). New records use otpHash.
    otp: {
        type: String
    },
    // HMAC-SHA256 of the OTP, see utils/otpHelper.hashOTP.
    otpHash: {
        type: String
    },
    email: {
        type: String,
        unique: true
    },
    // Issue time (despite the name), stamped with the DATABASE clock ($$NOW)
    // so the panels' expiry check is not affected by server clock drift.
    expiresAt: {
        type: Date,
        required: true
    }
}, { timestamps: true });

// Each panel keeps its own OTPs, so signing in to the admin panel and the
// merchant panel with the same email at the same time can't overwrite each
// other's code (or login ticket).
//   admin    -> otp_stores           (unchanged)
//   merchant -> merchant_otp_stores  (merchant panel server/models/otp_store.js)
const AdminOtpStore = mongoose.model("otp_store", OTPSchema);
const MerchantOtpStore = mongoose.model("merchant_otp_store", OTPSchema, "merchant_otp_stores");

/** OTP store for the panel that asked; anything but "merchant" is the admin panel. */
function otpStoreFor(panel) {
    return panel === 'merchant' ? MerchantOtpStore : AdminOtpStore;
}

module.exports = AdminOtpStore;
module.exports.otpStoreFor = otpStoreFor;
