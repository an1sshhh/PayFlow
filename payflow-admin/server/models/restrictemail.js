const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const restrictEmailSchema = new mongoose.Schema({
    value: { type: String, required: true, unique: true },
    expiry: { type: Number }
}, { timestamps: true });

restrictEmailSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("restrictemail", restrictEmailSchema);