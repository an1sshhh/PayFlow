const mongoose = require("mongoose");

const merchantResetPasswordSchema = new mongoose.Schema({
    email: { type: String, required: true, unique: true },
    // SHA-256 of the token in the emailed set-password link (never the raw token).
    token: { type: String },
    expiresAt: { type: Date }
}, { timestamps: true });

// TTL index to expire documents after 10 hours (36000 seconds) from creation
merchantResetPasswordSchema.index({ createdAt: 1 }, { expireAfterSeconds: 36000 });

module.exports = mongoose.model("merchant_reset_password", merchantResetPasswordSchema);