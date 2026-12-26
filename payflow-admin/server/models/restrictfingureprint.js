const mongoose = require("mongoose");

const restrictfingureprintSchema = new mongoose.Schema({
    value: { type: String, required: true },
    expiry: { type: Number }
}, { timestamps: true });

module.exports = mongoose.model("restrictfingureprint", restrictfingureprintSchema);