var mongoose = require('mongoose');
var SMTPConfigSchema = new mongoose.Schema({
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
module.exports = new mongoose.model('smtp_config', SMTPConfigSchema);