const mongoose = require('mongoose');
const SiteConfigSchema = new mongoose.Schema({
    name: String,
    desc: String,
    fevicon:
    {
        data: Buffer,
        contentType: String,
        size: Number,
        encoding: String
    },
    logo:
    {
        data: Buffer,
        contentType: String,
        size: Number,
        encoding: String
    }
});
module.exports = new mongoose.model('sites_config', SiteConfigSchema);