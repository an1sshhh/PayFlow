const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const restrictcustomerSchema = new mongoose.Schema({
    value: { type: String, required: true },
    expiry: { type: Number }
}, { timestamps: true });

restrictcustomerSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("restrictcustomer", restrictcustomerSchema);