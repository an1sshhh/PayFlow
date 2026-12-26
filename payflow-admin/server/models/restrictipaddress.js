const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const restrictIPAddressSchema = new mongoose.Schema({
    value: { type: String, required: true, unique: true },
    expiry: { type: Number }
}, { timestamps: true });

restrictIPAddressSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("restrictipaddress", restrictIPAddressSchema);