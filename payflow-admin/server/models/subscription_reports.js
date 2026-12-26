const mongoose = require("mongoose");

const subscriptionReportsSchema = new mongoose.Schema({
    fileName: { type: String },
    filter: { type: String },
    status: { type: String, enum: ["INITIATED", "COMPLETED"], default: "INITIATED" },
    channel: { type: String, enum: ["ADMIN", "MERCHANT"], default: "ADMIN" },
    merchant_id: { type: mongoose.Schema.Types.ObjectId }
}, { timestamps: true });

subscriptionReportsSchema.index({ createdAt: 1 }, { expireAfterSeconds: 3600000 });
module.exports = mongoose.model("subscription_reports", subscriptionReportsSchema, "subscription_reports");