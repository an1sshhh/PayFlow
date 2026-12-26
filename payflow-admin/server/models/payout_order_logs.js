const mongoose = require("mongoose");

const payoutOrderLogsSchema = new mongoose.Schema({
    order_id: { type: mongoose.Schema.Types.ObjectId, required: true },
    merchant_id: { type: mongoose.Schema.Types.ObjectId, required: true },
    mid: { type: String, required: true },
    title: { type: String, required: true },
    raw_data: { type: mongoose.Schema.Types.Mixed }
}, { timestamps: true });

payoutOrderLogsSchema.index({ createdAt: -1 });

module.exports = mongoose.model("payout_order_logs", payoutOrderLogsSchema, "payout_order_logs");