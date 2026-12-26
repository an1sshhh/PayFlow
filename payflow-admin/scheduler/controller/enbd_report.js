const ENBDReportService = require('../sevices/enbd_report');
const RefundReportService = require('../sevices/refund_report');
const PGPEncryptionService = require('../sevices/pgp_encryption');
const SFTPUploadService = require('../sevices/sftp_upload');
const CronJob = require('../models/cron_job');
const SchedulerJourneyLog = require('../models/scheduler_journey_log');
const config = require('../config');
const path = require('path');
const fs = require('fs');
const nodemailer = require('nodemailer');

/**
 * Log a step in the scheduler journey
 * @param {ObjectId} jobId - The cron job ID
 * @param {string} step - The step name
 * @param {string} status - The step status
 * @param {Object} options - Additional options (log_message, file_path, file_name, retry)
 * @returns {Promise<Object>} Journey log document
 */
async function logJourneyStep(jobId, step, status, options = {}) {
    const { log_message = '', file_path = '', file_name = '', retry = 0, error_details = null } = options;
    
    try {
        // Find existing log for this job and step
        let journeyLog = await SchedulerJourneyLog.findOne({ job_id: jobId, step });
        
        if (journeyLog) {
            // Update existing log
            journeyLog.step_status = status;
            journeyLog.log_message = log_message;
            journeyLog.retry = retry;
            journeyLog.file_path = file_path || journeyLog.file_path;
            journeyLog.file_name = file_name || journeyLog.file_name;
            journeyLog.error_details = error_details;
            if (status === 'success' || status === 'failed') {
                journeyLog.completed_at = new Date();
            }
            await journeyLog.save();
        } else {
            // Create new log
            journeyLog = await SchedulerJourneyLog.create({
                job_id: jobId,
                step,
                step_status: status,
                log_message,
                retry,
                file_path,
                file_name,
                error_details,
                started_at: new Date(),
                completed_at: status === 'success' || status === 'failed' ? new Date() : null
            });
        }
        
        return journeyLog;
    } catch (error) {
        console.error('Error logging journey step:', error);
        throw error;
    }
}

/**
 * Send email notification
 * @param {Array} email_to - Array of email addresses
 * @param {Object} data - Email template data
 * @param {string} attachmentPath - Optional file path to attach
 * @returns {Promise<Object>} Email send result
 */
async function sendEmailNotification(email_to, data, attachmentPath = null) {
    
    try {
        const SmtpConfig = require('../models/smtp_config');
        const smtp = await SmtpConfig.findOne();
        
        if (!smtp || !email_to || email_to.length === 0) {
            throw new Error('SMTP configuration or recipients not available');
        }
        
        // Clean and validate email addresses
        const cleanedRecipients = email_to
            .map(email => email.trim().replace(/['"`\[\]]/g, '')) // Remove quotes and brackets
            .filter(email => {
                // Basic email validation
                const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                return emailRegex.test(email);
            });
        
        if (cleanedRecipients.length === 0) {
            throw new Error('No valid email recipients after validation');
        }
                
        // Setup SMTP credentials
        const credentials = {
            host: smtp.Server,
            port: parseInt(smtp.PORT),
            auth: {
                user: smtp.User,
                pass: smtp.Password
            }
        };
                
        const smtpTransport = nodemailer.createTransport(credentials);
        
        // Create basic HTML template
        const htmlTemplate = `
<!DOCTYPE html>
<html>
<head>
    <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
        .container { max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background-color: #4CAF50; color: white; padding: 20px; text-align: center; }
        .content { background-color: #f9f9f9; padding: 20px; border: 1px solid #ddd; }
        .info-row { margin: 10px 0; padding: 10px; background-color: white; border-left: 4px solid #4CAF50; }
        .label { font-weight: bold; color: #555; }
        .value { color: #333; }
        .footer { text-align: center; padding: 20px; color: #777; font-size: 12px; }
        .status-success { color: #4CAF50; font-weight: bold; }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h2>Refund Report Notification</h2>
        </div>
        <div class="content">
            <p>Dear Team,</p>
            <p>The refund report has been successfully generated and processed. Please find the details below:</p>
            
            <div class="info-row">
                <span class="label">Job Name:</span> <span class="value">${data.JOB_NAME || 'N/A'}</span>
            </div>
            <div class="info-row">
                <span class="label">Report Date:</span> <span class="value">${data.REPORT_DATE || 'N/A'}</span>
            </div>
            <div class="info-row">
                <span class="label">Transaction Count:</span> <span class="value">${data.TRANSACTION_COUNT || 'N/A'}</span>
            </div>
            <div class="info-row">
                <span class="label">File Name:</span> <span class="value">${data.FILE_NAME || 'N/A'}</span>
            </div>
            ${data.ENCRYPTED_FILE && data.ENCRYPTED_FILE !== 'N/A' ? `
            <div class="info-row">
                <span class="label">Encrypted File:</span> <span class="value">${data.ENCRYPTED_FILE}</span>
            </div>
            ` : ''}
            ${data.UPLOADED_FILE && data.UPLOADED_FILE !== 'N/A' ? `
            <div class="info-row">
                <span class="label">Uploaded File:</span> <span class="value">${data.UPLOADED_FILE}</span>
            </div>
            ` : ''}
            <div class="info-row">
                <span class="label">Status:</span> <span class="value status-success">${data.STATUS || 'N/A'}</span>
            </div>
            <div class="info-row">
                <span class="label">Timestamp:</span> <span class="value">${data.TIMESTAMP || new Date().toLocaleString()}</span>
            </div>
            <p style="margin-top: 15px; padding: 10px; background-color: #FFF3E0; border-left: 4px solid #FF9800; color: #E65100;">
                <strong>Important:</strong> The attached report file is password-protected. Please use the password to open it.
            </p>
            
            <p style="margin-top: 20px;">This is an automated notification. Please do not reply to this email.</p>
        </div>
        <div class="footer">
            <p>© ${new Date().getFullYear()} Report System. All rights reserved.</p>
        </div>
    </div>
</body>
</html>
        `;
        
        // Send to each recipient
        const emailPromises = cleanedRecipients.map(recipient => {
            const message = {
                from: smtp.from_email,
                to: recipient,
                subject: 'ENBD Refund Report - ' + (data.STATUS || 'Notification'),
                html: htmlTemplate
            };
            
            // Add BCC only if it's a valid email
            if (smtp.Bcc && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(smtp.Bcc.trim())) {
                message.bcc = smtp.Bcc.trim();
            }
            
            // Add attachment if file path is provided and exists
            if (attachmentPath && fs.existsSync(attachmentPath)) {
                message.attachments = [{
                    filename: path.basename(attachmentPath),
                    path: attachmentPath
                }];
            }
            
            return smtpTransport.sendMail(message);
        });
        
        await Promise.all(emailPromises);
                
        return {
            success: true,
            message: `Email sent to ${cleanedRecipients.length} recipient(s)`,
            recipients: cleanedRecipients
        };
        
    } catch (error) {
        console.error('❌ Email sending failed:', error.message);
        throw error;
    }
}

/**
 * Execute a step with retry logic
 * @param {ObjectId} jobId - The cron job ID
 * @param {string} stepName - The step name
 * @param {Function} stepFunction - The function to execute
 * @param {Object} context - Context object containing file paths and other data
 * @returns {Promise<Object>} Step execution result
 */
async function executeStepWithRetry(jobId, stepName, stepFunction, context = {}) {
    const maxRetries = config.schedulerMaxRetries || 3;
    let lastError = null;
    
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {            
            // Log step as pending/in-progress
            await logJourneyStep(jobId, stepName, 'pending', {
                retry: attempt,
                file_path: context.filePath || '',
                file_name: context.fileName || ''
            });
            
            // Execute the step
            const result = await stepFunction(context);
            
            // Log success
            await logJourneyStep(jobId, stepName, 'success', {
                retry: attempt,
                file_path: result.filePath || context.filePath || '',
                file_name: result.fileName || context.fileName || '',
                log_message: result.message || 'Step completed successfully'
            });
            
            return { success: true, result, attempt };
            
        } catch (error) {
            lastError = error;
            console.error(`❌ Step ${stepName} failed (Attempt ${attempt + 1}/${maxRetries + 1}):`, error.message);
            
            // Log failure
            await logJourneyStep(jobId, stepName, 'failed', {
                retry: attempt,
                file_path: context.filePath || '',
                file_name: context.fileName || '',
                log_message: error.message,
                error_details: {
                    message: error.message,
                    stack: error.stack,
                    timestamp: new Date()
                }
            });
            
            // If we've exhausted all retries, break
            if (attempt >= maxRetries) {
                console.error(`🚫 Step ${stepName} failed after ${maxRetries + 1} attempts`);
                break;
            }
            
            // Wait before retrying (exponential backoff: 2s, 4s, 8s, etc.)
            const waitTime = Math.pow(2, attempt) * 1000 * 60;
            await new Promise(resolve => setTimeout(resolve, waitTime));
        }
    }
    
    // If we reach here, all retries failed
    throw new Error(`Step ${stepName} failed after ${maxRetries + 1} attempts: ${lastError.message}`);
}

/**
 * Retry a failed job from a specific step
 * @param {string} jobId - The cron job ID to retry
 * @param {string} fromStep - Optional: specific step to retry from ('report_generation', 'pgp_encryption', 'sftp_upload')
 * @returns {Promise<Object>} Retry execution result
 */
module.exports.retryJob = async (jobId, fromStep = null) => {
    const enbdReportService = new ENBDReportService();
    
    try {
        // Find the job
        const cronJob = await CronJob.findById(jobId);
        if (!cronJob) {
            throw new Error(`Job not found with ID: ${jobId}`);
        }

        // Find failed or pending steps for this job
        const journeyLogs = await SchedulerJourneyLog.find({ 
            job_id: jobId 
        }).sort({ started_at: 1 });

        if (journeyLogs.length === 0) {
            throw new Error('No journey logs found for this job');
        }

        // Determine which step to start from
        let startFromStep = fromStep;
        let reportFilePath = null;
        let reportFileName = null;
        let encryptedFilePath = null;
        let encryptedFileName = null;
        let orderIds = [];

        if (!startFromStep) {
            // Find the first failed step
            const failedLog = journeyLogs.find(log => log.step_status === 'failed');
            if (failedLog) {
                startFromStep = failedLog.step;
            } else {
                throw new Error('No failed steps found. Job may have already completed successfully.');
            }
        }

        // Extract file paths from previous successful steps
        for (const log of journeyLogs) {
            if (log.step === 'report_generation' && log.step_status === 'success') {
                reportFilePath = log.file_path;
                reportFileName = log.file_name;
            } else if (log.step === 'pgp_encryption' && log.step_status === 'success') {
                encryptedFilePath = log.file_path;
                encryptedFileName = log.file_name;
            }
        }

        // Update job status to in_progress
        await CronJob.findByIdAndUpdate(jobId, {
            status: 'in_progress'
        });

        const finalResult = {
            status: 'success',
            jobId: cronJob._id,
            jobName: cronJob.name,
            retriedFrom: startFromStep
        };

        const mid = config.enbdMid;
        const liabilityId = config.enbdLiabilityId;

        // Execute steps based on where we're starting from
        if (startFromStep === 'report_generation') {
            // Step 1: Generate Report
            const reportContext = { mid, liabilityId, jobId: cronJob._id };
            const reportStep = await executeStepWithRetry(
                cronJob._id,
                'report_generation',
                async (ctx) => {
                    const result = await enbdReportService.generateReport(ctx.mid, ctx.liabilityId, false, null, ctx.jobId);
                    if (!result.success) {
                        throw new Error(result.error || 'Report generation failed');
                    }
                    return {
                        success: true,
                        filePath: result.filePath,
                        fileName: path.basename(result.filePath),
                        message: result.message,
                        reportDate: result.reportDate,
                        transactionCount: result.transactionCount,
                        orderIds: result.orderIds
                    };
                },
                reportContext
            );

            finalResult.reportGeneration = reportStep.result;
            reportFilePath = reportStep.result.filePath;
            reportFileName = reportStep.result.fileName;
            orderIds = reportStep.result.orderIds;
        }

        if (startFromStep === 'report_generation' || startFromStep === 'pgp_encryption') {
            // Step 2: PGP Encryption
            if (!reportFilePath) {
                throw new Error('Report file path not found. Cannot proceed with encryption.');
            }

            const encryptionContext = {
                filePath: reportFilePath,
                fileName: reportFileName
            };
            
            const encryptionStep = await executeStepWithRetry(
                cronJob._id,
                'pgp_encryption',
                async (ctx) => {
                    const encryptionService = new PGPEncryptionService();
                    
                    const encryptedReportsDir = path.join(__dirname, '..', 'encrypted_reports');
                    if (!fs.existsSync(encryptedReportsDir)) {
                        fs.mkdirSync(encryptedReportsDir, { recursive: true });
                    }

                    const nodeEnv = config.nodeEnv || 'SIT';
                    const publicKeyPath = path.join(__dirname, '..', 'pgp_enc_keys', nodeEnv, 'public.key');
                    
                    if (!fs.existsSync(publicKeyPath)) {
                        throw new Error(`Public key not found for environment: ${nodeEnv} at ${publicKeyPath}`);
                    }
                    
                    const encryptionResult = await encryptionService.encryptFile(
                        ctx.filePath,
                        publicKeyPath,
                        encryptedReportsDir
                    );

                    if (!encryptionResult.success) {
                        throw new Error(encryptionResult.error || 'Encryption failed');
                    }

                    return {
                        success: true,
                        filePath: encryptionResult.encryptedFile,
                        fileName: encryptionResult.encryptedFileName,
                        message: 'File encrypted successfully'
                    };
                },
                encryptionContext
            );

            finalResult.encryption = encryptionStep.result;
            encryptedFilePath = encryptionStep.result.filePath;
            encryptedFileName = encryptionStep.result.fileName;
        }

        // Step 3: SFTP Upload
        if (!encryptedFilePath) {
            throw new Error('Encrypted file path not found. Cannot proceed with upload.');
        }

        const uploadContext = {
            filePath: encryptedFilePath,
            fileName: encryptedFileName
        };
        
        const uploadStep = await executeStepWithRetry(
            cronJob._id,
            'sftp_upload',
            async (ctx) => {
                const sftpService = new SFTPUploadService();
                
                const sftpConfig = {
                    host: config.sftp.host,
                    port: config.sftp.port,
                    username: config.sftp.enbd.username,
                    password: config.sftp.enbd.password,
                    remotePath: config.sftp.enbd.remotePath
                };

                const uploadResult = await sftpService.uploadFile(
                    ctx.filePath,
                    sftpConfig
                );

                if (!uploadResult.success) {
                    throw new Error(uploadResult.error || 'SFTP upload failed');
                }

                // Update order status after successful upload
                if (orderIds && orderIds.length > 0) {
                    await enbdReportService.updateSFTPStatusForOrders(orderIds);
                }

                return {
                    success: true,
                    filePath: ctx.filePath,
                    fileName: ctx.fileName,
                    remoteFile: uploadResult.remoteFile,
                    uploadedAt: uploadResult.uploadedAt,
                    message: 'File uploaded to SFTP successfully'
                };
            },
            uploadContext
        );

        finalResult.upload = uploadStep.result;

        // Step 4: Send Email Notification (if enabled)
        if (config.emailNotification.enabled && config.emailNotification.recipients.length > 0) {
            const emailContext = {
                recipients: config.emailNotification.recipients,
                reportData: {
                    jobName: cronJob.name,
                    reportDate: cronJob.job_date.toISOString().split('T')[0],
                    transactionCount: 'N/A',
                    fileName: reportFileName || 'N/A',
                    encryptedFileName: encryptedFileName || 'N/A',
                    reportFilePath: reportFilePath,
                    uploadedFile: uploadStep.result.remoteFile || 'N/A',
                    status: 'Success (Retry)'
                }
            };
            
            const emailStep = await executeStepWithRetry(
                cronJob._id,
                'email_notification',
                async (ctx) => {
                    const emailData = {
                        JOB_NAME: ctx.reportData.jobName,
                        REPORT_DATE: ctx.reportData.reportDate,
                        TRANSACTION_COUNT: ctx.reportData.transactionCount,
                        FILE_NAME: ctx.reportData.fileName,
                        ENCRYPTED_FILE: ctx.reportData.encryptedFileName,
                        UPLOADED_FILE: ctx.reportData.uploadedFile,
                        STATUS: ctx.reportData.status,
                        TIMESTAMP: new Date().toLocaleString()
                    };
                    
                    const result = await sendEmailNotification(
                        ctx.recipients,
                        emailData,
                        ctx.reportData.reportFilePath
                    );
                    
                    return {
                        success: true,
                        message: result.message,
                        recipients: result.recipients
                    };
                },
                emailContext
            );
            
            finalResult.emailNotification = emailStep.result;
        }

        // Update cron job as completed
        await CronJob.findByIdAndUpdate(cronJob._id, {
            status: 'completed',
            completed_at: new Date()
        });

        return finalResult;

    } catch (error) {
        console.error('\n❌ Error in job retry:', error);
        
        // Update cron job as failed
        await CronJob.findByIdAndUpdate(jobId, {
            status: 'failed',
            error_message: error.message
        });
        
        return {
            status: 'error',
            error: error.message,
            stack: error.stack,
            jobId: jobId
        };
    }
};

/**
 * Execute ENBD report generation
 * @returns {Promise<Object>} Execution result
 */
module.exports.execute = async () => { // NOSONAR
    const enbdReportService = new ENBDReportService();
    let cronJob = null;
    
    try {
        // Create job entry with current date
        const jobDate = new Date();
        const formattedDate = jobDate.toISOString().split('T')[0].split('-').reverse().join('-'); // DD-MM-YYYY
        const jobName = `enbd_report_${formattedDate}`;
        
        // Check if job already exists for today
        const existingJob = await CronJob.findOne({ 
            name: jobName,
            status: { $in: ['pending', 'in_progress'] }
        });
        
        if (existingJob) {
            cronJob = existingJob;
        } else {
            cronJob = await CronJob.create({
                name: jobName,
                job_date: jobDate,
                status: 'in_progress',
                started_at: new Date()
            });
        }
        
        // Get MID and Liability ID from config
        const mid = config.enbdMid;
        const liabilityId = config.enbdLiabilityId;

        if (!mid) {
            const errorMsg = 'ENBD_MID not configured in .env file';
            console.error('❌', errorMsg);
            
            await CronJob.findByIdAndUpdate(cronJob._id, {
                status: 'failed',
                completed_at: new Date(),
                error_message: errorMsg
            });
            
            return {
                status: 'error',
                error: errorMsg,
                jobId: cronJob._id
            };
        }

        if (!liabilityId) {
            console.error('⚠️  ENBD_LIABILITY_ID not configured in .env file');
        }

        const finalResult = {
            status: 'success',
            jobId: cronJob._id,
            jobName: jobName
        };

        // Get report password
        const reportPassword = config.enbdReportPassword;

        // Step 1a: Generate Report with MASKED card details for Email (no password during generation)
        const reportMaskedContext = { mid, liabilityId, enableMasking: true, password: null, jobId: cronJob._id };
        const reportMaskedStep = await executeStepWithRetry(
            cronJob._id,
            'report_generation_masked',
            async (ctx) => {
                const result = await enbdReportService.generateReport(ctx.mid, ctx.liabilityId, ctx.enableMasking, ctx.password, ctx.jobId);
                if (!result.success) {
                    throw new Error(result.error || 'Report generation failed');
                }
                return {
                    success: true,
                    filePath: result.filePath,
                    fileName: path.basename(result.filePath),
                    message: result.message + ' (Masked for Email)',
                    reportDate: result.reportDate,
                    transactionCount: result.transactionCount,
                    orderIds: result.orderIds
                };
            },
            reportMaskedContext
        );

        finalResult.reportGenerationMasked = reportMaskedStep.result;
        const reportMaskedFilePath = reportMaskedStep.result.filePath;
        const reportMaskedFileName = reportMaskedStep.result.fileName;

        // Step 1b: Apply PASSWORD ENCRYPTION to masked report for Email attachment
        let passwordEncryptedFilePath = null;
        let passwordEncryptedFileName = null;
        
        try {
            // Use archiver-zip-encrypted to create password-protected ZIP
            const archiver = require('archiver');
            const zipPassword = reportPassword;
            const encryptedReportsDir = path.join(__dirname, '..', 'encrypted_reports');
            
            if (!fs.existsSync(encryptedReportsDir)) {
                fs.mkdirSync(encryptedReportsDir, { recursive: true });
            }

            // Format filename as: RewardsHub_Daily_redemption_Report_DDMMYYYY_MID_LiabilityID.zip
            let reportDateObj = new Date(reportMaskedStep.result.reportDate || Date.now());
            if (isNaN(reportDateObj.getTime())) {
                // fallback to current date if provided report date is invalid
                reportDateObj = new Date();
            }
            const day = String(reportDateObj.getDate()).padStart(2, '0');
            const month = String(reportDateObj.getMonth() + 1).padStart(2, '0');
            const year = reportDateObj.getFullYear();
            const formattedDate = `${day}${month}${year}`;
            
            const passwordEncryptedFileName_temp = `RewardsHub_Daily_redemption_Report_${formattedDate}_${liabilityId}_PayFlow.zip`;
            const passwordEncryptedFilePath_temp = path.join(encryptedReportsDir, passwordEncryptedFileName_temp);

            // Try to register the zip-encrypted format
            try {
                archiver.registerFormat('zip-encrypted', require('archiver-zip-encrypted'));
            } catch (e) {
                // Format already registered, ignore
            }

            // Create password-encrypted ZIP
            const output = fs.createWriteStream(passwordEncryptedFilePath_temp);
            const archive = archiver('zip-encrypted', {
                zlib: { level: 9 },
                encryptionMethod: 'aes256',
                password: zipPassword
            });

            await new Promise((resolve, reject) => {
                // Resolve when the output stream closes successfully
                output.on('close', resolve);
                // Reject if the output stream itself errors (disk full / permissions etc.)
                output.on('error', reject);
                // Archiver-level error: reject the promise
                archive.on('error', reject);
                // Archiver warnings: treat non-ENOENT warnings as errors
                archive.on('warning', (err) => {
                    if (err?.code === 'ENOENT') {
                        // non-fatal missing entry warning - log and continue
                        console.warn('Archiver warning (ignored):', err);
                    } else {
                        reject(err);
                    }
                });
                archive.pipe(output);
                archive.file(reportMaskedFilePath, { name: path.basename(reportMaskedFilePath) });
                archive.finalize();
            });

            passwordEncryptedFilePath = passwordEncryptedFilePath_temp;
            passwordEncryptedFileName = passwordEncryptedFileName_temp;

        } catch (passwordEncryptError) {
            console.error('⚠️  Password encryption failed (non-blocking):', passwordEncryptError.message);
            // If password encryption fails, use the original file
            passwordEncryptedFilePath = reportMaskedFilePath;
            passwordEncryptedFileName = reportMaskedFileName;
        }

        // Step 1c: Generate Refund Report (Plain card numbers for Email only) - INDEPENDENT PROCESS
        let refundReportFilePath = null;
        let refundReportFileName = null;
        let refundReportSkipped = false;
        
        try {
            const refundReportService = new RefundReportService();
            const refundReportContext = { mid, liabilityId, password: reportPassword, jobId: cronJob._id };
            const refundReportStep = await executeStepWithRetry(
                cronJob._id,
                'refund_report_generation',
                async (ctx) => {
                    const result = await refundReportService.generateReport(ctx.mid, ctx.liabilityId, ctx.password, ctx.jobId);
                    return {
                        success: true,
                        filePath: result.filePath,
                        fileName: result.fileName,
                        reportDate: result.reportDate,
                        transactionCount: result.transactionCount,
                        message: 'Refund report generated successfully'
                    };
                },
                refundReportContext
            );

            finalResult.refundReport = refundReportStep.result;
            refundReportFilePath = refundReportStep.result.filePath;
            refundReportFileName = refundReportStep.result.fileName;
            refundReportSkipped = false; // Always send email, even for empty reports

            // Step 1d: Send Refund Report Email immediately after generation (if enabled)
            if (config.emailNotification.enabled && config.emailNotification.recipients.length > 0) {
                const refundEmailContext = {
                    recipients: config.emailNotification.recipients,
                    reportData: {
                        jobName: jobName,
                        reportDate: refundReportStep.result.reportDate,
                        transactionCount: refundReportStep.result.transactionCount,
                        fileName: refundReportFileName,
                        reportFilePath: refundReportFilePath,
                        status: refundReportStep.result.transactionCount === 0 ? 'Success (No Transactions)' : 'Success',
                        password: reportPassword,
                        isEmpty: refundReportStep.result.transactionCount === 0
                    }
                };
                
                try {
                    const refundEmailStep = await executeStepWithRetry(
                        cronJob._id,
                        'refund_email_notification',
                        async (ctx) => {
                            const emailData = {
                                JOB_NAME: `${ctx.reportData.jobName} (Refund)`,
                                REPORT_DATE: ctx.reportData.reportDate,
                                TRANSACTION_COUNT: ctx.reportData.transactionCount,
                                FILE_NAME: ctx.reportData.fileName,
                                STATUS: ctx.reportData.status,
                                TIMESTAMP: new Date().toLocaleString(),
                                PASSWORD: ctx.reportData.password || null
                            };
                            
                            const result = await sendEmailNotification(
                                ctx.recipients,
                                emailData,
                                ctx.reportData.reportFilePath
                            );
                            
                            return {
                                success: true,
                                message: result.message,
                                recipients: result.recipients
                            };
                        },
                        refundEmailContext
                    );
                    
                    finalResult.refundEmailNotification = refundEmailStep.result;
                    
                } catch (refundEmailError) {
                    console.error('⚠️  Refund Email notification failed (non-blocking):', refundEmailError.message);
                    finalResult.refundEmailNotification = {
                        success: false,
                        error: refundEmailError.message
                    };
                    // Continue execution - don't fail the entire process
                }
            }
            
        } catch (refundReportError) {
            console.error('⚠️  Refund Report generation failed (non-blocking):', refundReportError.message);
            finalResult.refundReport = {
                success: false,
                error: refundReportError.message
            };
            // Continue execution - don't fail the entire process
        }

        // Step 2: PGP Encryption with retry logic (use SFTP report - no password version)
        const encryptionContext = {
            filePath: reportMaskedFilePath,
            fileName: reportMaskedFileName
        };
        
        const encryptionStep = await executeStepWithRetry(
            cronJob._id,
            'pgp_encryption',
            async (ctx) => {
                const encryptionService = new PGPEncryptionService();
                
                // Ensure encrypted_reports directory exists
                const encryptedReportsDir = path.join(__dirname, '..', 'encrypted_reports');
                if (!fs.existsSync(encryptedReportsDir)) {
                    fs.mkdirSync(encryptedReportsDir, { recursive: true });
                }

                // Encrypt the file
                const nodeEnv = config.nodeEnv || 'SIT';
                const publicKeyPath = path.join(__dirname, '..', 'pgp_enc_keys', nodeEnv, 'public.key');
                
                // Validate public key exists for the environment
                if (!fs.existsSync(publicKeyPath)) {
                    throw new Error(`Public key not found for environment: ${nodeEnv} at ${publicKeyPath}`);
                }
                
                const encryptionResult = await encryptionService.encryptFile(
                    ctx.filePath,
                    publicKeyPath,
                    encryptedReportsDir
                );

                if (!encryptionResult.success) {
                    throw new Error(encryptionResult.error || 'Encryption failed');
                }

                return {
                    success: true,
                    filePath: encryptionResult.encryptedFile,
                    fileName: encryptionResult.encryptedFileName,
                    message: 'File encrypted successfully'
                };
            },
            encryptionContext
        );

        finalResult.encryption = encryptionStep.result;
        const encryptedFilePath = encryptionStep.result.filePath;
        const encryptedFileName = encryptionStep.result.fileName;

        // Step 3: SFTP Upload with retry logic - INDEPENDENT PROCESS
        try {
            const uploadContext = {
                filePath: encryptedFilePath,
                fileName: encryptedFileName
            };
            
            const uploadStep = await executeStepWithRetry(
                cronJob._id,
                'sftp_upload',
                async (ctx) => {
                    const sftpService = new SFTPUploadService();
                    
                    // Use ENBD SFTP credentials
                    const sftpConfig = {
                        host: config.sftp.host,
                        port: config.sftp.port,
                        username: config.sftp.enbd.username,
                        password: config.sftp.enbd.password,
                        remotePath: config.sftp.enbd.remotePath
                    };

                    const uploadResult = await sftpService.uploadFile(
                        ctx.filePath,
                        sftpConfig
                    );

                    if (!uploadResult.success) {
                        throw new Error(uploadResult.error || 'SFTP upload failed');
                    }

                    // Update order status after successful upload
                    await enbdReportService.updateSFTPStatusForOrders(reportMaskedStep.result.orderIds);

                    return {
                        success: true,
                        filePath: ctx.filePath,
                        fileName: ctx.fileName,
                        remoteFile: uploadResult.remoteFile,
                        uploadedAt: uploadResult.uploadedAt,
                        message: 'File uploaded to SFTP successfully'
                    };
                },
                uploadContext
            );

            finalResult.upload = uploadStep.result;
            
        } catch (uploadError) {
            console.error('⚠️  SFTP Upload failed (non-blocking):', uploadError.message);
            finalResult.upload = {
                success: false,
                error: uploadError.message
            };
            // Continue execution - job should still complete even if SFTP fails
        }

        // Step 4: Secondary SFTP Upload for Masked Report (No Encryption) - INDEPENDENT PROCESS
        try {
            const secondaryUploadContext = {
                filePath: reportMaskedFilePath,
                fileName: reportMaskedFileName
            };
            
            const secondaryUploadStep = await executeStepWithRetry(
                cronJob._id,
                'secondary_sftp_upload',
                async (ctx) => {
                    const sftpService = new SFTPUploadService();
                    
                    // Use Secondary SFTP credentials from environment (Unencrypted masked report)
                    const secondarySftpConfig = {
                        host: config.sftp.secondary.host,
                        port: config.sftp.secondary.port,
                        username: config.sftp.secondary.username,
                        password: config.sftp.secondary.password,
                        remotePath: config.sftp.secondary.remotePath
                    };

                    const uploadResult = await sftpService.uploadFile(
                        ctx.filePath,
                        secondarySftpConfig
                    );

                    if (!uploadResult.success) {
                        throw new Error(uploadResult.error || 'Secondary SFTP upload failed');
                    }

                    return {
                        success: true,
                        filePath: ctx.filePath,
                        fileName: ctx.fileName,
                        remoteFile: uploadResult.remoteFile,
                        uploadedAt: uploadResult.uploadedAt,
                        message: 'Masked report uploaded to secondary SFTP successfully'
                    };
                },
                secondaryUploadContext
            );

            finalResult.secondaryUpload = secondaryUploadStep.result;
            
        } catch (secondaryUploadError) {
            console.error('⚠️  Secondary SFTP Upload failed (non-blocking):', secondaryUploadError.message);
            finalResult.secondaryUpload = {
                success: false,
                error: secondaryUploadError.message
            };
            // Continue execution - job should still complete even if secondary SFTP fails
        }

        // Step 5: Send ENBD Report Email after SFTP completes (regardless of SFTP outcome) - INDEPENDENT PROCESS
        // This below code is currently commented out as per original code, but can be enabled if email notification is desired even when SFTP upload fails. It will use the available data to send the email and include the SFTP upload status in the email content. 
        // if (config.emailNotification.enabled && config.emailNotification.recipients.length > 0) {
        //     const uploadedFile = finalResult.upload?.success 
        //         ? (finalResult.upload?.remoteFile || 'Unknown remote location')
        //         : 'Pending SFTP upload';

        //     const enbdEmailContext = {
        //         recipients: config.emailNotification.recipients,
        //         reportData: {
        //             jobName: jobName,
        //             reportDate: reportMaskedStep.result.reportDate,
        //             transactionCount: reportMaskedStep.result.transactionCount,
        //             fileName: passwordEncryptedFileName,
        //             encryptedFileName: encryptedFileName,
        //             reportFilePath: passwordEncryptedFilePath,
        //             uploadedFile: uploadedFile,
        //             uploadStatus: finalResult.upload?.success ? 'Completed' : 'Failed/Pending',
        //             status: 'Success',
        //             password: reportPassword
        //         }
        //     };
            
        //     try {
        //         const enbdEmailStep = await executeStepWithRetry(
        //             cronJob._id,
        //             'enbd_email_notification',
        //             async (ctx) => {
        //                 const emailData = {
        //                     JOB_NAME: ctx.reportData.jobName,
        //                     REPORT_DATE: ctx.reportData.reportDate,
        //                     TRANSACTION_COUNT: ctx.reportData.transactionCount,
        //                     FILE_NAME: ctx.reportData.fileName,
        //                     ENCRYPTED_FILE: ctx.reportData.encryptedFileName,
        //                     UPLOADED_FILE: ctx.reportData.uploadedFile,
        //                     STATUS: ctx.reportData.status,
        //                     TIMESTAMP: new Date().toLocaleString(),
        //                     PASSWORD: ctx.reportData.password || null
        //                 };
                        
        //                 const result = await sendEmailNotification(
        //                     ctx.recipients,
        //                     emailData,
        //                     ctx.reportData.reportFilePath
        //                 );
                        
        //                 return {
        //                     success: true,
        //                     message: result.message,
        //                     recipients: result.recipients
        //                 };
        //             },
        //             enbdEmailContext
        //         );
                
        //         finalResult.enbdEmailNotification = enbdEmailStep.result;
                
        //     } catch (emailError) {
        //         console.error('⚠️  ENBD Email notification failed (non-blocking):', emailError.message);
        //         finalResult.enbdEmailNotification = {
        //             success: false,
        //             error: emailError.message
        //         };
        //         // Continue execution - job should still complete even if email fails
        //     }
        // }

        // Update cron job as completed
        await CronJob.findByIdAndUpdate(cronJob._id, {
            status: 'completed',
            completed_at: new Date(),
            metadata: {
                reportDate: reportMaskedStep.result.reportDate,
                transactionCount: reportMaskedStep.result.transactionCount,
                encryptedFile: encryptedFileName,
                uploadedFile: finalResult.upload?.remoteFile || 'N/A',
                emailSent: config.emailNotification.enabled,
                maskedReportFile: reportMaskedFileName,
                unmaskedReportFile: 'N/A',
                refundReportFile: refundReportFileName || 'N/A',
                refundTransactionCount: finalResult.refundReport?.transactionCount || 0
            }
        });

        return finalResult;

    } catch (error) {
        console.error('\n❌ Error in ENBD report execution:', error);
        
        // Update cron job as failed
        if (cronJob) {
            await CronJob.findByIdAndUpdate(cronJob._id, {
                status: 'failed',
                completed_at: new Date(),
                error_message: error.message
            });
        }
        
        return {
            status: 'error',
            error: error.message,
            stack: error.stack,
            jobId: cronJob ? cronJob._id : null
        };
    }
};
