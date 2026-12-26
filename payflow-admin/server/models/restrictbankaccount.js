const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const restrictbankaccountSchema = new mongoose.Schema({
    value: { type: String, required: true },
    expiry: { type: Number }
}, { timestamps: true });

restrictbankaccountSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("restrictbankaccount", restrictbankaccountSchema);