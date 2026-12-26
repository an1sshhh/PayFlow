const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const restrictUserCountrySchema = new mongoose.Schema({
    value: { type: String, required: true, unique: true },
    expiry: { type: Number }
}, { timestamps: true });

restrictUserCountrySchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("restrictusercountry", restrictUserCountrySchema);