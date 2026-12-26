const nodemailer = require('nodemailer');
const emailTemp = require('../models/email_template');
const smtp_config = require('../models/smtp_config');
const site_config = require('../models/site_config');
const { otpStoreFor } = require('../models/otp_store');
const config = require('../config');
const { generateOTP, hashOTP } = require('../utils/otpHelper');
const { createTransporter } = require('./smtp.service');
const logger = require('./logger.service');

const moduleName = 'email.service';

/**
 * Replace template placeholders with actual data
 */
function replaceTemplatePlaceholders(template, data) {
    let result = template;
    if (data) {
        for (const key of Object.keys(data)) {
            const replacer = new RegExp(`{{${key}}}`, 'ig');
            result = result.replace(replacer, data[key]);
        }
    }
    return result;
}

/**
 * Send email with template
 */
async function sendEmail(tmpcode, email_to, data) {
    try {
        logger.info(moduleName, 'Sending email', { tmpcode, email_to });

        const smtp = await smtp_config.findOne();
        if (!smtp || !email_to) {
            return {
                status: false,
                statuscode: 400,
                message: 'SMTP configuration invalid or email missing'
            };
        }

        // Get email template
        const email_info = await emailTemp.findOne({ tmp_code: tmpcode }, { tmp_template: 1, subject: 1 });
        if (!email_info) {
            return {
                status: false,
                statuscode: 400,
                message: 'TEMPLATE IS NOT AVAILABLE'
            };
        }

        let html_temp = email_info.tmp_template;
        let subject = email_info.subject;

        // Get site config
        const site = await site_config.findOne({}, { name: 1 });
        const logo = config.hosted_page_url + '/assets/images/logo.png';
        const applicationName = (data && data.APPLICATION_NAME) || (site && site.name) || '';

        html_temp = html_temp.replace(/{{APPLICATION_NAME}}/ig, applicationName);
        subject = subject.replace(/{{APPLICATION_NAME}}/ig, applicationName);
        html_temp = html_temp.replace(/{{LOGO}}/ig, logo);

        // Replace custom placeholders
        html_temp = replaceTemplatePlaceholders(html_temp, data);

        const transporter = createTransporter(smtp);

        const message = {
            from: smtp.from_email,
            to: email_to,
            bcc: smtp.Bcc,
            subject: subject,
            html: html_temp
        };

        await transporter.sendMail(message);

        logger.info(moduleName, 'Email sent successfully', { email_to });
        return {
            status: true,
            statuscode: 200,
            message: 'EMAIL SENT'
        };

    } catch (error) {
        logger.error(moduleName, 'Error sending email', { error: error.message });
        return {
            status: false,
            statuscode: 500,
            error: 'EMAIL NOT SENT'
        };
    }
}

/**
 * Send email verification
 */
async function sendEmailVerification(name, email, confirmationCode) {
    try {
        logger.info(moduleName, 'Sending email verification', { email });

        const smtp = await smtp_config.findOne();
        if (!smtp) {
            return {
                status: false,
                message: 'SMTP configuration invalid'
            };
        }

        const transporter = createTransporter(smtp);

        const message = {
            from: smtp.from_email,
            to: email,
            bcc: smtp.Bcc,
            subject: 'Please confirm your Email account',
            html: `<h1>Email Confirmation</h1>
        <h2>Hello ${name}</h2>
        <p>Thank you for sign up. Please confirm your email by clicking on the following link</p>
        <a href=http://localhost:3001/confirm/${confirmationCode}> Click here</a>`
        };

        await transporter.sendMail(message);

        return {
            status: true,
            statuscode: 200,
            message: 'EMAIL SENT'
        };

    } catch (error) {
        logger.error(moduleName, 'Error sending verification email', { error: error.message });
        return {
            status: false,
            statuscode: 500,
            error: 'EMAIL NOT SENT'
        };
    }
}

/**
 * Send OTP verification email
 */
async function sendOTPVerifyEmail(tmpcode, email_to, panel) {
    try {
        logger.info(moduleName, 'Sending OTP verification email', { tmpcode, email_to, panel: panel || 'admin' });

        const smtp = await smtp_config.findOne();
        if (!smtp || !email_to) {
            return {
                status: false,
                message: 'SMTP configuration invalid'
            };
        }

        // Get email template
        const email_info = await emailTemp.findOne({ tmp_code: tmpcode }, { tmp_template: 1, subject: 1 });
        if (!email_info) {
            return {
                status: false,
                statuscode: 400,
                message: 'TEMPLATE IS NOT AVAILABLE'
            };
        }

        let html_temp = email_info.tmp_template;
        let subject = email_info.subject;

        // Get site config
        const site = await site_config.findOne({}, { name: 1 });
        const logo = config.hosted_page_url + '/assets/images/logo.png';

        html_temp = html_temp.replace(/{{APPLICATION_NAME}}/ig, site.name);
        html_temp = html_temp.replace(/{{LOGO}}/ig, logo);

        // Generate OTP
        const otp = generateOTP(config.otp_length);
        html_temp = html_temp.replace(/{{otp}}/ig, otp);

        const transporter = createTransporter(smtp);

        const message = {
            from: smtp.from_email,
            to: email_to,
            bcc: smtp.Bcc,
            subject: subject,
            html: html_temp
        };

        // Save the OTP BEFORE sending, so a user never receives a code the
        // server doesn't know about. Only a keyed hash is stored; the plain
        // `otp` field is removed. Both the admin panel and the merchant panel
        // (feature/application-security) verify against `otpHash`.
        // `expiresAt` holds the issue time, taken from the DATABASE clock
        // ($$NOW): the panels check expiry against the same clock, so drift
        // between this service and the panel servers can't expire codes early.
        // Each panel has its own store (see models/otp_store.js).
        await otpStoreFor(panel).updateOne(
            { email: email_to },
            [
                {
                    $set: {
                        otpHash: hashOTP(email_to, otp),
                        expiresAt: '$$NOW',
                        updatedAt: '$$NOW',
                        createdAt: { $ifNull: ['$createdAt', '$$NOW'] }
                    }
                },
                { $unset: ['otp'] }
            ],
            // updatePipeline: required by Mongoose 9 for an aggregation-pipeline update.
            { upsert: true, timestamps: false, updatePipeline: true }
        );

        await transporter.sendMail(message);

        logger.info(moduleName, 'OTP email sent successfully', { email_to });
        return {
            status: true,
            statuscode: 200,
            message: 'EMAIL SENT'
        };

    } catch (error) {
        logger.error(moduleName, 'Error sending OTP email', { error: error.message });
        return {
            status: false,
            statuscode: 500,
            error: error
        };
    }
}

module.exports = {
    sendEmail,
    sendEmailVerification,
    sendOTPVerifyEmail
};
