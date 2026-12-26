const mongoose = require('mongoose');
const { adminLogsPlugin } = require("../middleware/audit");

const SiteConfigSchema = new mongoose.Schema({
    name: { type: String, required: true },
    desc: { type: String },
    fevicon: {
        data: { type: Buffer },
        contentType: { type: String },
        size: { type: Number },
        encoding: { type: String }
    },
    logo: {
        data: { type: Buffer },
        contentType: { type: String },
        size: { type: Number },
        encoding: { type: String }
    }
});

SiteConfigSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model('sites_config', SiteConfigSchema);