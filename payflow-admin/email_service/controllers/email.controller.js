const emailService = require('../services/email.service');
const { successResponse, errorResponse } = require('../utils/responseHelper');

/**
 * Send email with template
 */
async function sendEmailService(req, res) {
    try {
        const { tempcode, email_to, data } = req.body;
        const respdata = await emailService.sendEmail(tempcode, email_to, data);

        if (respdata.status) {
            return successResponse(res, respdata, 'Email sent successfully');
        } else {
            return errorResponse(res, respdata.message, respdata.statuscode || 400);
        }
    } catch (error) {
        return errorResponse(res, 'Failed to send email', 500, error);
    }
}

/**
 * Send email verification
 */
async function sendEmailVerification(req, res) {
    try {
        const { name, email, confirmationCode } = req.body;
        const respdata = await emailService.sendEmailVerification(name, email, confirmationCode);

        if (respdata.status) {
            return successResponse(res, respdata, 'Verification email sent successfully');
        } else {
            return errorResponse(res, respdata.message, respdata.statuscode || 400);
        }
    } catch (error) {
        return errorResponse(res, 'Failed to send verification email', 500, error);
    }
}

/**
 * Send OTP verification email
 */
async function sendEmailOTPVerification(req, res) {
    try {
        const { tempcode, email_to, panel } = req.body;
        const respdata = await emailService.sendOTPVerifyEmail(tempcode, email_to, panel === 'merchant' ? 'merchant' : 'admin');

        if (respdata.status) {
            return successResponse(res, respdata, 'OTP email sent successfully');
        } else {
            return errorResponse(res, respdata.message, respdata.statuscode || 400);
        }
    } catch (error) {
        return errorResponse(res, 'Failed to send OTP email', 500, error);
    }
}

module.exports = {
    sendEmailService,
    sendEmailVerification,
    sendEmailOTPVerification
};
