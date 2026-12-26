const mongoose = require("mongoose");

const payoutCSVEventSchema = new mongoose.Schema({
    fileName: { type: String },
    bulk_payout_id: { type: mongoose.Schema.Types.ObjectId },
    status: { type: String },
    merchant: {
        id: { type: mongoose.Schema.Types.ObjectId },
        name: { type: String }
    },
    amount: { type: Number },
    purpose: { type: String },
    customer_phone_number: { type: String },
    transfer_details: { type: Object },
    payout_order_trans_id: { type: String },
    message: { type: mongoose.Schema.Types.Mixed }
}, { timestamps: true });

module.exports = mongoose.model("bulk_payout_event", payoutCSVEventSchema, "bulk_payout_event");