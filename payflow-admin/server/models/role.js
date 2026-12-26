const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const roleSchema = new mongoose.Schema({
    name: { type: String, required: true },
    desc: { type: String },
    status: { type: Boolean, default: true },
    access: { type: Object, default: {} }
}, { timestamps: true });

roleSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("role", roleSchema);