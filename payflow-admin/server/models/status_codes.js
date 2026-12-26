const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const statusCodesSchema = new mongoose.Schema({
    code: { type: String, required: true, maxlength: 25, unique: true },
    desc: { type: String, required: true },
    abbreviation: { type: String, required: true },
    message: { type: String },
    status: { type: Boolean, default: true }
}, { timestamps: true });

statusCodesSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("status_codes", statusCodesSchema);