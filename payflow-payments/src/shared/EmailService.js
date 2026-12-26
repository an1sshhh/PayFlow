const nodemailer = require('nodemailer');
const { z } = require('zod');

const { appUrl } = require('../config');
const EmailTemplate = require('../database/models/emailTemplate.js');
const siteConfig = require('../database/models/siteConfig.js');
const smtpConfig = require('../database/models/smtpConfig.js');

class EmailService {
	constructor() {
		this.transporter = null;
		this.initialized = false;

		// Define Zod schemas
		this.emailParamsSchema = z.object({
			templateCode: z.string().min(1, 'Template code is required'),
			emailTo: z.string().email('Invalid email format'),
			data: z.object({}).optional().default({}),
		});
	}

	/**
	 * Initialize SMTP configuration
	 */
	async initialize() {
		try {
			const smtp = await smtpConfig.findOne();
			if (!smtp) {
				throw new Error('SMTP configuration not found');
			}

			this.transporter = nodemailer.createTransport({
				host: smtp.Server,
				port: smtp.PORT,
				secure: smtp.PORT === 465, // true for 465, false for other ports
				auth: {
					user: smtp.User,
					pass: smtp.Password,
				},
				pool: true, // Enable connection pooling
				maxConnections: 5,
				maxMessages: 100,
			});

			// Verify connection
			await this.transporter.verify();
			this.initialized = true;

			return { success: true };
		} catch (error) {
			// Log the code and message only; the full nodemailer error can carry the
			// SMTP server's response.
			console.error('SMTP initialization failed:', error.code || '', error.message);
			return { success: false, error: error.message };
		}
	}

	/**
	 * Get formatted timestamp
	 */
	getFormattedTimestamp(timezone = 'UTC') {
		try {
			const now = new Date();

			if (timezone === 'UTC') {
				return now.toISOString().slice(0, 19).replace('T', ' ');
			}

			// For other timezones, use toLocaleString with timezone option
			return now.toLocaleString('sv-SE', {
				timeZone: timezone,
				year: 'numeric',
				month: '2-digit',
				day: '2-digit',
				hour: '2-digit',
				minute: '2-digit',
				second: '2-digit',
				hour12: false,
			});
		} catch (error) {
			console.error('Timezone formatting error:', error);
			return new Date().toISOString().slice(0, 19).replace('T', ' ');
		}
	}

	/**
	 * Replace template variables with actual data
	 */
	async processTemplate(template, data = {}) {
		try {
			let processedTemplate = template;
			// Get site configuration
			const site = await siteConfig.findOne({}, { name: 1 });
			const siteName = site?.name || 'Application';
			const logo = `${appUrl}/assets/images/logo.png`;

			// Replace application-level variables
			processedTemplate = processedTemplate.replace(/{{APPLICATION_NAME}}/gi, siteName).replace(/{{LOGO}}/gi, logo);

			// Replace custom data variables
			Object.entries(data).forEach(([key, value]) => {
				const regex = new RegExp(`{{${key}}}`, 'gi');
				processedTemplate = processedTemplate.replace(regex, value || '');
			});
			return processedTemplate;
		} catch (error) {
			console.error('Template processing error:', error);
			throw new Error('Failed to process email template');
		}
	}

	/**
	 * Validate email parameters
	 */
	validateEmailParams(templateCode, emailTo, data = {}) {
		try {
			this.emailParamsSchema.parse({
				templateCode,
				emailTo,
				data,
			});

			return {
				isValid: true,
				errors: [],
			};
		} catch (error) {
			if (error instanceof z.ZodError) {
				return {
					isValid: false,
					errors: error.errors.map((err) => `${err.path.join('.')}: ${err.message}`),
				};
			}

			return {
				isValid: false,
				errors: ['Validation failed'],
			};
		}
	}

	/**
	 * Send email with improved error handling and validation
	 */
	async sendEmail(templateCode, emailTo, data = {}) {
		try {
			// Validate input parameters
			const validation = this.validateEmailParams(templateCode, emailTo, data);
			if (!validation.isValid) {
				return {
					status: false,
					statusCode: 400,
					message: 'Validation failed',
					errors: validation.errors,
				};
			}

			// Initialize if not already done
			if (!this.initialized) {
				const initResult = await this.initialize();
				if (!initResult.success) {
					return {
						status: false,
						statusCode: 500,
						message: 'SMTP initialization failed',
						error: initResult.error,
					};
				}
			}

			// Get email template
			const emailTemplate = await EmailTemplate.findOne({ tmp_code: templateCode }, { tmp_template: 1, subject: 1 });

			if (!emailTemplate) {
				return {
					status: false,
					statusCode: 404,
					message: 'Email template not found',
				};
			}

			// Process template and subject
			const [processedHtml, processedSubject] = await Promise.all([
				this.processTemplate(emailTemplate.tmp_template, data),
				this.processTemplate(emailTemplate.subject, data),
			]);

			// Get SMTP configuration for from email and BCC
			const smtp = await smtpConfig.findOne();

			const mailOptions = {
				from: smtp.from_email,
				to: emailTo,
				subject: processedSubject,
				html: processedHtml,
				...(smtp.Bcc && { bcc: smtp.Bcc }),
			};

			// Send email
			const info = await this.transporter.sendMail(mailOptions);

			return {
				status: true,
				statusCode: 200,
				message: 'Email sent successfully',
				messageId: info.messageId,
			};
		} catch (error) {
			console.error('Email sending error:', error.code || '', error.message);
			return {
				status: false,
				statusCode: 500,
				message: 'Failed to send email',
				error: error.message,
			};
		}
	}

	/**
	 * Send acquirer switch notification email
	 */
	async sendAcquirerEmail(response, merchantInfo, timezone = 'UTC') {
		try {
			// Validate input parameters
			if (!response?.acquirer?.name) {
				return {
					status: false,
					statusCode: 400,
					message: 'Invalid response data: acquirer name is required',
				};
			}

			if (!merchantInfo?.email || !merchantInfo?.name) {
				return {
					status: false,
					statusCode: 400,
					message: 'Invalid merchant info: email and name are required',
				};
			}

			const emailData = {
				acq_data: response.acquirer.name,
				timestamp: this.getFormattedTimestamp(timezone),
				full_name: merchantInfo.name,
			};

			return await this.sendEmail('ACQ_SWITCH', merchantInfo.email, emailData);
		} catch (error) {
			console.error('Acquirer email error:', error);
			return {
				status: false,
				statusCode: 500,
				message: 'Failed to send acquirer email',
				error: error.message,
			};
		}
	}

	/**
	 * Send a one-off email to a single recipient, without a DB template and
	 * without the configured BCC. For security mail (sign-in codes) that must
	 * reach only its owner.
	 */
	async sendPrivateEmail({ to, subject, html, text }) {
		try {
			if (!this.initialized) {
				const initResult = await this.initialize();
				if (!initResult.success) {
					return { status: false, statusCode: 500, message: 'SMTP initialization failed', errorCode: 'SMTP_INIT' };
				}
			}
			const smtp = await smtpConfig.findOne({}, { from_email: 1 });
			const info = await this.transporter.sendMail({ from: smtp.from_email, to, subject, html, text });
			return { status: true, statusCode: 200, message: 'Email sent successfully', messageId: info.messageId };
		} catch (error) {
			return {
				status: false,
				statusCode: 500,
				message: 'Failed to send email',
				errorCode: error.code || 'SEND_FAILED',
			};
		}
	}

	/**
	 * Close email service connections
	 */
	async close() {
		if (this.transporter) {
			this.transporter.close();
			this.initialized = false;
		}
	}
}

// Export singleton instance
const emailService = new EmailService();
module.exports = emailService;

// Usage examples:
// const emailService = require('./utils/emailService');
//
// // Send acquirer email
// const result = await emailService.sendAcquirerEmail(response, merchantInfo, 'America/New_York');
//
// // Send custom email
// const result = await emailService.sendEmail('WELCOME', 'user@example.com', { username: 'John' });
