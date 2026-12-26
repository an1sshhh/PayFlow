const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const ip_whitelistingSchema = new mongoose.Schema({
    merchant: { type: String },
    merchant_id: { type: String },
    type: { type: String },
    value: { type: String },
    from: { type: String },
    to: { type: String }
}, { timestamps: true });

ip_whitelistingSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("merchant_ip_whitelisting", ip_whitelistingSchema);