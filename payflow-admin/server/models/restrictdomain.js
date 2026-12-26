const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const restrictDomainSchema = new mongoose.Schema({
    value: { type: String, required: true, unique: true },
    expiry: { type: Number }
}, { timestamps: true });

restrictDomainSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("restrictdomain", restrictDomainSchema);