const mongoose = require("mongoose");

const bankaccountSchema = new mongoose.Schema({
    acc_no: { type: String, required: true },
    ifsc: { type: String, required: true },
    name: { type: String, required: true },
    type: { type: String, required: true },
    note: { type: String },
    merchant: { type: String },
    isverified: { type: Boolean, default: false }
}, { timestamps: true });

module.exports = mongoose.model("settlement_bank_account", bankaccountSchema);