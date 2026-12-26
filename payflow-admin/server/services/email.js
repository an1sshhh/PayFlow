const nodemailer = require('nodemailer');
let ejs = require('ejs');
let mongoose = require('mongoose');
const smtp_config = require("../models/smtp_config");

exports.sendMail = async (to, subject, template) => {
    const smtp_config_details = await smtp_config.findOne().lean();
    if (smtp_config_details && template) {
        let transporter = nodemailer.createTransport({
            host: smtp_config_details.Server,
            port: smtp_config_details.PORT,
            auth: {
                user: smtp_config_details.User, // generated ethereal user
                pass: smtp_config_details.Password, // generated ethereal password
            },
        });
        transporter.verify().then(console.log("verified")).catch(console.log("Error"));
        let info = await transporter.sendMail({
            from: smtp_config_details.from_email, // sender address
            to: to, // list of receivers
            subject: subject, // Subject line
            bcc: smtp_config_details.Bcc,
            html: template
        });

        console.log("Message sent: %s", info.messageId);
        console.log("Preview URL: %s", nodemailer.getTestMessageUrl(info));
        return true;
    } else {
        console.log("SMTP details not found");
        return false;
    }
};