const Merchant = require('../models/merchant');
const CronJob = require('../models/cron_job');
const SchedulerJourneyLog = require('../models/scheduler_journey_log');
const PGPDecryptionLog = require('../models/pgp_decryption_log');
const path = require('path');
const fs = require('fs');

/**
 * List of available scheduler handlers
 */
const AVAILABLE_HANDLERS = [
    {
        id: 'PGP_DECRYPTION',
        name: 'PGP Decryption',
        description: 'Decrypts PGP encrypted files from source SFTP and uploads to destination SFTP',
        icon: 'key-fill'
    },
    {
        id: 'ENBD_REPORT',
        name: 'ENBD Report',
        description: 'Generates and sends ENBD reports',
        icon: 'file-earmark-pdf'
    },
    {
        id: 'STATUS_CHECK',
        name: 'Status Check',
        description: 'Polls status of PENDING/INPROGRESS transactions via the hosted page API every 5 minutes',
        icon: 'hourglass-split'
    },
    {
        id: 'TXN_NOTIFICATION',
        name: 'Transaction Notification',
        description: 'Sends email notifications for transaction status changes every 1 minute',
        icon: 'envelope'
    },
    {
        id: 'ENBD_EOD',
        name: 'ENBD EOD',
        description: 'Processes ENBD End-of-Day reports',
        icon: 'clock'
    }
];

/**
 * Get all available handlers
 */
exports.getHandlers = async (req, res) => {
    try {
        return res.status(200).json({
            status: true,
            message: 'Handlers retrieved successfully',
            data: AVAILABLE_HANDLERS
        });
    } catch (error) {
        return res.status(500).json({
            status: false,
            message: error.message || 'Failed to fetch handlers'
        });
    }
};

/**
 * Execute PGP Decryption Handler
 * This handler integrates with the scheduler framework
 * Configuration loads dynamically from Merchant PGP settings
 */
exports.executePgpDecryptionHandler = async (config) => {
    let cronJob = null;

    try {
        // Load merchant PGP configuration
        if (!config.merchant_id) {
            throw new Error('Merchant ID is required for PGP decryption handler');
        }

        const merchant = await Merchant.findById(config.merchant_id)
            .select('pgpDecryption name')
            .lean();


        if (!merchant) {
            throw new Error(`Merchant not found: ${config.merchant_id}`);
        }

        const pgpConfig = merchant.pgpDecryption;
        if (!pgpConfig || !pgpConfig.enabled) {
            return {
                status: 'skipped',
                message: 'PGP Decryption is not enabled for this merchant',
                merchantId: merchant._id,
                merchantName: merchant.name
            };
        }

        // Validate PGP configuration
        if (!pgpConfig.privatekeyKey || !pgpConfig.passphrase) {
            throw new Error('PGP private key or passphrase not configured');
        }

        if (!pgpConfig.sourceSftp || !pgpConfig.sourceSftp.host) {
            throw new Error('Source SFTP configuration incomplete');
        }

        if (!pgpConfig.destinationSftp || !pgpConfig.destinationSftp.host) {
            throw new Error('Destination SFTP configuration incomplete');
        }

        // Create job entry
        const jobDate = new Date();
        const formattedDate = jobDate.toISOString().split('T')[0].split('-').reverse().join('-');
        const jobName = `pgp_decrypt_${config.merchant_id}_${formattedDate}`;

        // Check if job already exists for today
        const existingJob = await CronJob.findOne({
            name: jobName,
            status: { $in: ['pending', 'in_progress'] }
        });

        cronJob = existingJob || await CronJob.create({
            name: jobName,
            job_date: jobDate,
            status: 'in_progress',
            started_at: new Date()
        });


        // Here we would call the actual PGP decryption logic
        // For now, this is a placeholder that shows the integration pattern
        // The actual implementation would call the pgp_decrypt_transfer.js logic

        const result = await executePgpDecryptionForMerchant(
            merchant,
            pgpConfig,
            cronJob._id
        );

        // Update cron job
        const jobStatus = result.failedFiles && result.failedFiles.length === 0 ? 'completed' : 'completed_with_errors';
        
        await CronJob.findByIdAndUpdate(cronJob._id, {
            status: jobStatus,
            completed_at: new Date(),
            metadata: {
                merchantId: merchant._id,
                merchantName: merchant.name,
                totalFiles: result.totalFiles,
                successCount: result.successCount,
                failureCount: result.failureCount
            }
        });

        // Update merchant PGP statistics
        if (result.successCount > 0 || result.failureCount > 0) {
            await Merchant.findByIdAndUpdate(merchant._id, {
                $set: {
                    'pgpDecryption.lastExecutionTime': new Date(),
                    'pgpDecryption.lastExecutionStatus': jobStatus,
                    'pgpDecryption.lastExecutionMessage': result.message
                },
                $inc: {
                    'pgpDecryption.totalExecutions': 1,
                    ...(result.successCount > 0 && { 'pgpDecryption.successfulExecutions': result.successCount }),
                    ...(result.failureCount > 0 && { 'pgpDecryption.failedExecutions': result.failureCount })
                }
            });
        }

        return result;

    } catch (error) {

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
            jobId: cronJob ? cronJob._id : null
        };
    }
};

/**
 * Internal function to execute PGP decryption for a specific merchant
 * This would integrate with the existing pgp_decrypt_transfer logic
 */
async function executePgpDecryptionForMerchant(merchant, pgpConfig, jobId) {
    try {
        // Placeholder for actual PGP decryption logic
        // In production, this would call the SFTP download, decryption, and upload services
        // similar to pgp_decrypt_transfer.js but triggered by the scheduler
        // TODO: Integrate with actual PGP decryption service
        // For now, log and return success
        await SchedulerJourneyLog.create({
            job_id: jobId,
            step: 'pgp_decryption_handler_init',
            step_status: 'success',
            log_message: `PGP Decryption handler initialized for merchant: ${merchant.name}`
        });

        return {
            status: 'success',
            message: 'PGP Decryption executed successfully',
            merchantId: merchant._id,
            merchantName: merchant.name,
            totalFiles: 0,
            successCount: 0,
            failureCount: 0,
            jobId: jobId
        };

    } catch (error) {
        console.error('   ❌ Error executing PGP decryption:', error);
        throw error;
    }
}

/**
 * Route handler for executing a specific scheduler configuration
 * Dynamically calls the appropriate handler based on handler type
 */
exports.executeScheduler = async (req, res) => {
    try {
        const { configId } = req.params;

        if (!configId) {
            return res.status(400).json({
                status: false,
                message: 'Configuration ID is required'
            });
        }

        const SchedulerConfig = require('../models/scheduler_configuration');
        const config = await SchedulerConfig.findById(configId);

        if (!config) {
            return res.status(404).json({
                status: false,
                message: 'Scheduler configuration not found'
            });
        }


        if (!config.enabled) {
            return res.status(400).json({
                status: false,
                message: 'Scheduler is disabled'
            });
        }

        let result;

        // Route to appropriate handler
        switch (config.handler) {
            case 'PGP_DECRYPTION':
                result = await exports.executePgpDecryptionHandler(config);
                break;
            // Add other handlers as needed
            default:
                return res.status(400).json({
                    status: false,
                    message: `Unknown handler: ${config.handler}`
                });
        }

        return res.status(200).json({
            status: true,
            message: 'Scheduler executed successfully',
            data: result
        });

    } catch (error) {
        console.error('Error executing scheduler:', error);
        return res.status(500).json({
            status: false,
            message: error.message || 'Failed to execute scheduler'
        });
    }
};

module.exports = exports;
