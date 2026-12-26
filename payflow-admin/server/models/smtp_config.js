let mongoose = require('mongoose');

const { adminLogsPlugin } = require("../middleware/audit");

let SMTPConfigSchema = new mongoose.Schema({
    Server: String,
    PORT: String,
    User: String,
    Password: String,
    from_email: String,
    To: String,
    Bcc: String,
    cc: String,
    subj:String
});

SMTPConfigSchema.plugin(adminLogsPlugin);

module.exports = new mongoose.model('smtp_config', SMTPConfigSchema);