const mongoose = require("mongoose");

const utrSchema = new mongoose.Schema({
    orderid: { type: String, required: true },
    utrid: { type: String, required: true },
    status: { type: Boolean, default: false },
    description: { type: String }
}, { timestamps: true });

module.exports = mongoose.model("utr_confirmation", utrSchema);