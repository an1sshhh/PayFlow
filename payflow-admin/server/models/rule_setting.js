const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const ruleSettingSchema = new mongoose.Schema({
    parmanent: { type: Object, default: {} },
    temporary: { type: Object, default: {} },
    billing_risk: { type: Object, default: {} },
    type: { type: String, required: true }
}, { timestamps: true });

ruleSettingSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("rule_setting", ruleSettingSchema);