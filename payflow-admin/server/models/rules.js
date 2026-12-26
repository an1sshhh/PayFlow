const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const ruleSchema = new mongoose.Schema({
    data: { type: Object, required: true, default: {} },
    status: { type: String, required: true, default: "active" }
}, { timestamps: true });

ruleSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("rules", ruleSchema);