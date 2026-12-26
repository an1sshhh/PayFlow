const mongoose = require("mongoose");

const loginSchema = new mongoose.Schema({
    email: { type: String },
    userAgent: { type: Object },
    ipAddress: { type: String },
    success: { type: Boolean }
}, { timestamps: true });

// login() filters this collection by email(+success) 3-4x per attempt.
loginSchema.index({ email: 1, success: 1 });

module.exports = mongoose.model("login_attempts", loginSchema);