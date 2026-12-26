const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const restrictBinRangeSchema = new mongoose.Schema({
    from: { type: Number, required: true },
    to: { type: Number, required: true },
    value: { type: String, required: true, unique: true },
    expiry: { type: Number },
    description: { type: String, default: '' }
}, { timestamps: true });

restrictBinRangeSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("restrictbinrange", restrictBinRangeSchema);