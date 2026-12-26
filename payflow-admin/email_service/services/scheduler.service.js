const moment = require('moment-timezone');
const path = require('path');
const EmailTemplate = require('../models/email_template');
const smtp_config = require('../models/smtp_config');
const { createTransporter, sendMail } = require('./smtp.service');
const {generateSummaryReportDataByFrequency, generateDownloadableReport } = require('./report.service');
const { ensureReportsDirectory, cleanupReportsDirectory } = require('../utils/fileHelper');
const { timezone } = require('../utils/dateHelper');
const logger = require('./logger.service');

const moduleName = 'scheduler.service';



async function  prepareEmailTemplate(tmpCode, emailDate, emailFrequency, reportData,is_multiple,report_type) {
    try {
        if (report_type) {
            tmpCode = 'TRANSACTION_SUMMARY_SCHEDULER';
        }

        const template = await EmailTemplate.findOne({ tmp_code: tmpCode });
        if (!template || !template.tmp_template || !template.subject) {
            return { htmlContent: null, subject: null };
        }

        if(report_type==="Summary_Report"){
          report_type = `${emailFrequency}_${report_type}`;
        }



        let htmlContent = template.tmp_template
            .replace(/\$\{emailDate\}/g, emailDate)
            .replace(/\$\{type\}/g, report_type)

        /**
         * 👉 If summary email: do NOT render table
         */

            htmlContent = htmlContent.replace(
                /\$\{tableRows\}/g,
                `
                // <tr>
                //   <td colspan="4" style="border:1px solid #dddddd;padding:12px;
                //       font-family:'Roboto',sans-serif;text-align:center;">
                //     Please refer to the attached document for the detailed summary.
                //   </td>
                // </tr>
                `
            );
        let name=""
        if(is_multiple){
            name = "All Merchants"
        }else{
         name = reportData?.[0]?.Merchant_Name ??  reportData?.[0]?.merchantName ?? reportData?.[0]?.Name ?? 'Merchant';
        }
          
   
        const subject = template.subject
             .replace(/\$\{type\}/g, report_type)
            .replace(/\$\{name\}/g, name);

        return { htmlContent, subject };

    } catch (err) {
        logger.error(moduleName, 'Error fetching email template', { error: err });
        return { htmlContent: null, subject: null };
    }
}


/**
 * Generate attachments for report
 */
async function generateAttachments(config, reportData, frequencyType, startDate, endDate, sendName,type) {
    const supportedFormats = ['csv', 'pdf'];
    const attachments = [];

    for (const format of supportedFormats) {
        if (config.doc_format[format]) {
            const reportPath = await generateDownloadableReport({
                data: reportData,
                format,
                merchantName: sendName,
                reportType: 'scheduled',
                frequency: frequencyType,
                startDate,
                endDate,
                type
            });
            attachments.push({ filename: path.basename(reportPath), path: reportPath });
        }
    }

    return attachments;
}

/**
 * Send scheduled email with report
 */
async function  sendScheduledEmail(config, frequencyType, tmpCode, emailFrequency, LogModel) {
    const attempt = 1;
    try {
        logger.info(moduleName, `Sending ${frequencyType} email for ${config.name}`, { attempt });

        const { merchant_id, name, email_ids, is_multiple, merchant_ids,report_type,frequency } = config;

        ensureReportsDirectory();

        // Fetch report data
        let reportData, startDate, endDate,type;
        
        if(report_type){
            const merchantid_orids = is_multiple ? merchant_ids : [merchant_id];
            const summaryResult= await generateSummaryReportDataByFrequency(frequencyType, merchantid_orids,report_type,frequency.monthly.date);
            reportData = summaryResult.reportData;
            startDate = summaryResult.startDate;
            endDate = summaryResult.endDate;
            type = summaryResult.report_type;
        }
        
        let sendName = "";
        if(is_multiple){
            sendName = "All Merchants"
        }else{
            sendName = name;
        }
        

        // Format email date
        let emailDate;
        if (frequencyType === 'daily') {
            emailDate = moment(startDate).tz(timezone).format('dddd, MMMM Do YYYY');
        } else {
            emailDate = `from ${moment(startDate).tz(timezone).format('MMMM Do YYYY')} to ${moment(endDate).tz(timezone).format('MMMM Do YYYY')}`;
        }

        // Generate attachments
        const attachments = await generateAttachments(config, reportData, frequencyType, startDate, endDate, sendName,report_type);

        if (attachments.length === 0) {
            logger.warn(moduleName, `No attachments generated for ${sendName}`, { frequency: frequencyType });
            cleanupReportsDirectory();
            return;
        }

        // Prepare email template
        const { htmlContent, subject } = await prepareEmailTemplate(tmpCode, emailDate, emailFrequency, reportData,is_multiple,report_type);

        // Get SMTP settings
        const smtpSettings = await smtp_config.findOne();
        if (!smtpSettings) throw new Error('SMTP configuration not found');

        const transporter = createTransporter(smtpSettings);

        // Prepare mail options
        const mailOptions = {
            from: smtpSettings.from_email,
            to: email_ids.join(','),
            subject: subject || `${emailFrequency} Report for ${sendName}`,
            attachments
        };

        if (htmlContent) {
            mailOptions.html = htmlContent;
        } else {
            mailOptions.text = `Dear User,\n\nPlease find attached the ${emailFrequency} Transaction Summary ${emailDate}.\n\nBest Regards,\nPayFlow`;
        }

        // Send email
        await sendMail(transporter, mailOptions);
        logger.info(moduleName, `${emailFrequency} email sent successfully`, { email_ids, attachments: attachments.length });

        // Log success
        await LogModel.create({
            emailSchedulerConfig: config._id,
            scheduleType: frequencyType,
            emailIds: email_ids,
            subject: `${emailFrequency} Report for ${sendName}`,
            status: 'success',
            attachments: attachments.map(a => ({ filename: a.filename, path: a.path })),
            sentAt: new Date(),
            attempt
        });

        cleanupReportsDirectory();

    } catch (error) {
        logger.error(moduleName, `Error sending ${frequencyType} report for ${config.name}`, { error: error.message, attempt });

        await LogModel.create({
            emailSchedulerConfig: config._id,
            scheduleType: frequencyType,
            emailIds: config.email_ids,
            subject: `${emailFrequency} Report for ${config.name}`,
            status: 'failed',
            attachments: [],
            errorMessage: error.message,
            sentAt: new Date(),
            attempt
        });

        // Retry after 3 minutes
        logger.info(moduleName, `Retrying ${frequencyType} email after 3 minutes`, { config: config.name, attempt: attempt + 1 });
        setTimeout(() => sendScheduledEmail(config, frequencyType, tmpCode, emailFrequency, LogModel), 1 * 60 * 1000);
    }
}

module.exports = {
    sendScheduledEmail,
    prepareEmailTemplate,
    generateAttachments
};
