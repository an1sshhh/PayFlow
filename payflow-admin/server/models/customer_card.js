const mongoose = require("mongoose");

const customerCardSchema = new mongoose.Schema({
    customer_id: { type: String },
    card_no: { type: String },
    expiry_year: { type: String },
    expiry_month: { type: String },
    card_type: { type: String },
    name_on_card: { type: String },
    checksum: { type: String, unique: true },
    merchant_id: { type: String },
    customer_token: { type: String },
    card_token: { type: String }
}, { timestamps: true });

// Ensure index on checksum for uniqueness
customerCardSchema.index({ checksum: 1 }, { unique: true });

module.exports = mongoose.model("customer_cards", customerCardSchema);