const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const restrictMobileSchema = new mongoose.Schema({
    value: { type: String, required: true, unique: true },
    expiry: { type: Number }
}, { timestamps: true });

restrictMobileSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("restrictmobilenumber", restrictMobileSchema);