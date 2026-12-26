const mongoose = require("mongoose");

const userResetPasswordSchema = new mongoose.Schema({
    email: { type: String, required: true, unique: true },
    // SHA-256 of the token in the emailed reset link (never the raw token).
    token: { type: String, required: true },
    expiresAt: { type: Date, },

    count: {
        type: Number,
        default: 1
    },
    expiryAt: {
        type: Date,
        default: null
    }
}, { timestamps: true });

userResetPasswordSchema.index({ createdAt: 1 }, { expireAfterSeconds: 36000 });
module.exports = mongoose.model("user_reset_password", userResetPasswordSchema);