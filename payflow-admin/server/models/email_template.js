const mongoose = require('mongoose');
const { adminLogsPlugin } = require("../middleware/audit");

const emailSchema = new mongoose.Schema({
    tmp_code: { type: String, required: true, maxlength: 100, unique: true },
    tmp_desc: { type: String },
    subject: { type: String },
    tmp_template: { type: String }
}, { timestamps: true });

emailSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("email_template", emailSchema);