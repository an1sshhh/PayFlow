const nodemailer = require('nodemailer');

/**
 * Create and return nodemailer transporter
 */
function createTransporter(smtpSettings) {
    return nodemailer.createTransport({
        host: smtpSettings.Server,
        port: Number(smtpSettings.PORT || smtpSettings.Port),
        secure: Number(smtpSettings.PORT || smtpSettings.Port) === 465,
        auth: {
            user: smtpSettings.User,
            pass: smtpSettings.Password
        },
        connectionTimeout: 10000,
        socketTimeout: 10000
    });
}

/**
 * Send email with attachments
 */
async function sendMail(transporter, mailOptions) {
    return await transporter.sendMail(mailOptions);
}

module.exports = {
    createTransporter,
    sendMail
};
