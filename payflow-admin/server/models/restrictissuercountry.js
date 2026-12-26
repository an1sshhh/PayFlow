const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const restrictIssuerCountrySchema = new mongoose.Schema({
    value: { type: String, required: true, unique: true },
    expiry: { type: Number }
}, { timestamps: true });

restrictIssuerCountrySchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("restrictissuercountry", restrictIssuerCountrySchema);