const moment = require('moment-timezone');
const path = require('path');
const mongoose = require('mongoose');

const Merchant = require('../models/merchant');
const smtp_config = require('../models/smtp_config');
const InstantEmailLog = require('../models/instant_email_log');
const EmailTemplate = require('../models/email_template');
const orders_model = require('../models/order_model');

const { generateReportDataForDateRange,generateReportDataForDateRangeForSummary, generateDownloadableReport,getMerchantDailySummary,getDailyMerchantReport,getMerchantMonthlyReport,getFunnelReport } = require('../services/report.service');
const { createTransporter, sendMail } = require('../services/smtp.service');
const { ensureReportsDirectory, cleanupReportsDirectory } = require('../utils/fileHelper');
const { timezone } = require('../utils/dateHelper');
const logger = require('../services/logger.service');

const moduleName = 'instant_report.controller';

/**
 * Generate combined report for multiple merchants
 */
async function generateCombinedReport(merchantIds, startDate, endDate) {
    const objectIds = merchantIds.map(id => new mongoose.Types.ObjectId(id));
    const ordersData = await orders_model.aggregate([
        {
            $match: {
                'merchant.id': { $in: objectIds },
                createdAt: { $gte: startDate, $lte: endDate }
            }
        },
        {
            $lookup: {
                from: 'merchants',
                localField: 'merchant.id',
                foreignField: '_id',
                as: 'merchantDetails'
            }
        },
        { $unwind: '$merchantDetails' },
        {
            $group: {
                _id: {
                    date: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone } },
                    merchantName: '$merchantDetails.name',
                    currency: '$curr_code'
                },
                totalTransactions: { $sum: 1 },
                capturedTransactions: { $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, 1, 0] } },
                totalVolume: { $sum: '$amount' },
                capturedVolume: { $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, '$amount', 0] } }
            }
        },
        { $sort: { '_id.date': 1 } }
    ]);

    let combinedReportData = ordersData.map(data => ({
        merchantName: data._id.merchantName,
        date: moment(data._id.date).format('DD-MM-YYYY'),
        currency: data._id.currency,
        totalTransactions: data.totalTransactions,
        capturedTransactions: data.capturedTransactions,
        totalVolume: ((data.totalVolume || 0) / 100).toFixed(2),
        capturedVolume: ((data.capturedVolume || 0) / 100).toFixed(2)
    }));

    if (combinedReportData.length === 0) {
        combinedReportData = [{
            merchantName: 'Combined',
            date: `${moment(startDate).format('DD-MM-YYYY HH:mm:ss')} to ${moment(endDate).format('DD-MM-YYYY HH:mm:ss')}`,
            currency: 'N/A',
            totalTransactions: 0,
            capturedTransactions: 0,
            totalVolume: 0,
            capturedVolume: 0
        }];
    }

    return combinedReportData;
}



/**
 * Validate instant report request data
 */
function validateInstantReportRequest(data) {
    const { merchant_id, acquirer_id, from, till, email_ids, doc_format } = data;
    if ((!merchant_id && !acquirer_id) || !from || !till || !email_ids || !doc_format) {
        return { isValid: false, error: 'Missing required fields' };
    }
    return { isValid: true };
}

/**
 * Get supported formats from doc_format object
 */
function getSupportedFormats(doc_format) {
    const formats = [];
    if (doc_format.csv) formats.push('csv');
    if (doc_format.pdf) formats.push('pdf');
    return formats;
}

/**
 * Generate reports for all merchants and formats
 */
async function generateReports({ acquirerIds, merchantIds, startDate, endDate, supportedFormats, type }) {
    const attachments = [];
   
         let report_type = type
         let reportData = [];
         let merchantName ='';
          if (report_type === "Day_Month_Report") {
            reportData = await orders_model.aggregate(getMerchantDailySummary(startDate, endDate,merchantIds));
          } else if (report_type === "Daily_Merchant_Report") {
            reportData = await orders_model.aggregate(getDailyMerchantReport(startDate, endDate, merchantIds));
          } else if (report_type === "Monthly_Merchant_Report") {
            reportData = await orders_model.aggregate(getMerchantMonthlyReport(merchantIds, startDate, endDate));
          }else if (report_type === "Funnel_Report") {
            reportData = await getFunnelReport(startDate, endDate,acquirerIds);
          }
          else if (report_type === "Summary_Report") {
            reportData = await generateReportDataForDateRangeForSummary(startDate, endDate, merchantIds);
          } 
         
          if(merchantIds.length >1){ 
            merchantName = 'All_Merchants'; 
          }else if(acquirerIds.length >1){
            merchantName = 'All_Acquirers';
          }else{
            merchantName = reportData?.[0]?.Merchant_Name ??  reportData?.[0]?.merchantName ?? reportData?.[0]?.Name ?? 'Merchant';
          }
        const summaryAttachments = await generateReportsForFormats({//start
            data: reportData,
            formats: supportedFormats,
            merchantName,
            reportType: 'instant',
            startDate,
            endDate,
            type,
        });
        attachments.push(...summaryAttachments);
       
    return attachments;
}

/**
 * Generate reports for all specified formats
 */
async function generateReportsForFormats({ data, formats, merchantName, reportType, startDate, endDate, type }) {
    const attachments = [];
    for (const format of formats) {
        const reportPath = await generateDownloadableReport({
            data,
            format,
            merchantName,
            reportType,
            startDate,
            endDate,
            type
        });
        attachments.push({ filename: path.basename(reportPath), path: reportPath });
    }
    return attachments;
}



/**
 * Prepare email options with template and subject
 */
async function prepareEmailOptions({ tmp_code, startDate, endDate, email_ids, attachments,type,merchantName }) {
    const smtpSettings = await smtp_config.findOne();
    if (!smtpSettings) {
        throw new Error('SMTP configuration not found');
    }

    const formattedStart = moment(startDate).format('MMMM Do YYYY, h:mm:ss A');
    const formattedEnd = moment(endDate).format('MMMM Do YYYY, h:mm:ss A');
    const emailDate = `from ${formattedStart} to ${formattedEnd}`;

    const htmlContent = await getEmailTemplate(tmp_code, emailDate,type);
    const subjectPrefix = `Manual_${type}`;

    const mailOptions = {
        from: smtpSettings.from_email,
        to: email_ids.join(','),
        subject: `${subjectPrefix} for ${merchantName} (${emailDate})`,
        attachments
    };

    if (htmlContent) {
        mailOptions.html = htmlContent;
    } else {
        mailOptions.text = `Dear User,\n\nPlease find attached the Manual Transaction Summary ${emailDate}.\n\nBest Regards,\nPayFlow`;
    }

    return { mailOptions, smtpSettings };
}

/**
 * Get email template with replacements
 */
async function getEmailTemplate(tmp_code, emailDate,type) {
    try {
        const tpl = await EmailTemplate.findOne({ tmp_code });
        if (tpl?.tmp_template) {
            return tpl.tmp_template
                .replace(/\$\{emailDate\}/g, emailDate)
                .replace(/\$\{emailFrequency\}/g, 'Manual')
                .replace(/\$\{emailFrequency\s*\}/g, 'Manual')
                .replace(/\$\{type\}/g, type);
        }
    } catch (err) {
        logger.error(moduleName, 'Error fetching email template', { error: err });
    }
    return null;
}

/**
 * Get subject prefix based on report type
 */

/**
 * Log email result (success or failure)
 */
async function logEmailResult({ merchantIds, email_ids, attachments, status, errorMessage, combined, seperate }) {
    const merchantNamesLog = [];

    if (combined) merchantNamesLog.push('Combined');

    if (seperate) {
        for (const mId of merchantIds) {
            const m = await Merchant.findById(mId);
            merchantNamesLog.push(m?.name || 'UnknownMerchant');
        }
    }

    await InstantEmailLog.create({
        merchantNames: merchantNamesLog,
        emailIDs: email_ids,
        status,
        attachments: attachments.map(a => a.filename),
        sentAt: new Date(),
        errorMessage: errorMessage || ''
    });
}

/**
 * Send instant combined report
 */
async function sendInstantReportCombined(req, res) {
    ensureReportsDirectory();
    logger.info(moduleName, 'sendInstantReportCombined request received', { body: req.body });

    let attachments = [];
    const tmp_code = req.body.tmp_code;

    try {
        // Validate request
        const validation = validateInstantReportRequest(req.body.data);
        if (!validation.isValid) {
            logger.error(moduleName, validation.error, { body: req.body.data });
            return res.status(400).json({ message: validation.error });
        }

        // Extract and parse data
        const { merchant_id, acquirer_id, from, till, email_ids, doc_format,report_type } = req.body.data;
        const merchantIds = merchant_id.split(',').map(id => id.trim());
        const acquirerIds = acquirer_id.split(',').map(id => id.trim());
        const startDate = moment.tz(from, timezone).toDate();
        const endDate = moment.tz(till, timezone).toDate();
        const supportedFormats = getSupportedFormats(doc_format);
        const reportType = report_type;


          let merchantName = '';
          if(merchantIds.length >1){ 
            merchantName = 'All_Merchants'
          }

        // Generate reports
        attachments = await generateReports({
            acquirerIds,
            merchantIds,
            startDate,
            endDate,
            supportedFormats,
            reportType:"instant",
            type:reportType
        });

        // Prepare and send email
        const { mailOptions, smtpSettings } = await prepareEmailOptions({
            tmp_code,
            startDate,
            endDate,
            email_ids,
            reportType:"instant",
            type:reportType,
            attachments,
            merchantName
        });

        const transporter = createTransporter(smtpSettings);
                await sendMail(transporter, mailOptions);

        logger.info(moduleName, 'Instant email sent successfully', { email_ids });
        res.status(200).json({ message: 'Instant report sent successfully' });

        // Background cleanup & logging
        (async () => {
            try {
                cleanupReportsDirectory();
                await logEmailResult({
                    merchantIds,
                    email_ids,
                    attachments,
                    status: 'Success',
                    errorMessage: '',
                });
            } catch (err) {
                logger.error(moduleName, 'Async cleanup/log failed', { error: err });
            }
        })();

    } catch (error) {
        logger.error(moduleName, 'Error sending instant report email', { error });

        try {
            const { merchant_id, email_ids, combined, seperate } = req.body.data;
            const merchantIds = merchant_id.split(',').map(id => id.trim());

            await logEmailResult({
                merchantIds,
                email_ids: email_ids || [],
                attachments,
                status: 'Failed',
                errorMessage: error.message,
                combined,
                seperate
            });

            cleanupReportsDirectory();
        } catch (logErr) {
            logger.error(moduleName, 'Error logging email failure', { error: logErr });
        }

        return res.status(500).json({ message: 'Internal server error', error: error.message });
    }
}

module.exports = {
    sendInstantReportCombined
};
