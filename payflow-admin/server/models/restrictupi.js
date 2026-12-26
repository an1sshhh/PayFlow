const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const restrictUPISchema = new mongoose.Schema({
    value: { type: String, required: true, unique: true },
    expiry: { type: Number }
}, { timestamps: true });

restrictUPISchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("restrictupi", restrictUPISchema);