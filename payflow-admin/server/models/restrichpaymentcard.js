const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const restrichpaymentcardSchema = new mongoose.Schema({
    value: { type: String, required: true },
    expiry: { type: Number }
}, { timestamps: true });

restrichpaymentcardSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("restrichpaymentcard", restrichpaymentcardSchema);