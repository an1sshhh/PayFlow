const mongoose = require("mongoose");
const { adminLogsPlugin } = require('../middleware/audit');

const merchantTemplateSchema = new mongoose.Schema({
    id: { type: String, required: true, max: 100, unique: true },
    itemName: { type: String, required: true },
}, { timestamps: true });

merchantTemplateSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("merchant_templates", merchantTemplateSchema);
