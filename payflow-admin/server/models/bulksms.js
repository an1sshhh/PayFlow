const mongoose = require("mongoose");

const bulksmsSchema = new mongoose.Schema({
    smsid: { type: String },
    sender: { type: String },
    message: { type: String, unique: true },
    status: { type: String }
}, { timestamps: true });

// Set TTL index for automatic document expiration (15 days)
bulksmsSchema.index({ createdAt: 1 }, { expireAfterSeconds: 1296000 });

module.exports = mongoose.model("bulksms", bulksmsSchema);