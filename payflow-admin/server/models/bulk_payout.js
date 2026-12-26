const mongoose = require("mongoose");

const payoutCSVSchema = new mongoose.Schema({
    fileName: { type: String },
    original_filename: { type: String },
    status: { type: String },
    channel: { type: String, enum: ["ADMIN", "MERCHANT"], default: "ADMIN" },
    created_by: { type: Object },
    merchant: {
        id: { type: mongoose.Schema.Types.ObjectId },
        name: { type: String }
    }
}, { timestamps: true });

module.exports = mongoose.model("bulk_payout", payoutCSVSchema, "bulk_payout");