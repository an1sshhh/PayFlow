const dotenv = require('dotenv');
const path = require('path');

// Load environment variables from .env file
dotenv.config({ path: path.join(__dirname, '.env') });

const config = {
    // DB Connections
    mongoDB: process.env.MONGODB || (() => {
        throw new Error('MONGODB environment variable is not set. Please check your .env file.');
    })(),

    // URLs
    hosted_page_url: process.env.HOSTED_PAGE_URL,

    // Environment
    nodeEnv: process.env.NODE_ENV || 'SIT',

    // General Settings
    maxattempts: parseInt(process.env.MAX_ATTEMPTS) || 20,
    statuses: process.env.STATUSES ? process.env.STATUSES.split(',') : [],
    mids: process.env.TOKEN_MID ? process.env.TOKEN_MID.split(',').map(mid => mid.trim()) : [],
    retryMinutes: parseInt(process.env.RETRY_MINUTES) || 55,
    refundTime: parseInt(process.env.REFUND_TIME) || 48, // in hours,

    // ENBD Configuration
    enbdMid: process.env.ENBD_MID,
    enbdLiabilityId: process.env.ENBD_LIABILITY_ID,
    enbdReportFormat: (() => {
        const v = (process.env.ENBD_REPORT_FORMAT || 'csv').toString().trim().toLowerCase();
        return v === 'xlsx' ? 'xlsx' : 'csv';
    })(), // 'csv' or 'xlsx'    
    enbdReportPassword: process.env.ENBD_REPORT_PASSWORD,

    // Scheduler Retry Configuration
    schedulerMaxRetries: parseInt(process.env.SCHEDULER_MAX_RETRIES) || 3,

    // Email Notification Configuration
    emailNotification: {
        enabled: process.env.EMAIL_NOTIFICATION_ENABLED === 'true',
        recipients: process.env.EMAIL_NOTIFICATION_RECIPIENTS 
            ? process.env.EMAIL_NOTIFICATION_RECIPIENTS
                .split(',')
                .map(e => e.trim().replace(/['"`\[\]]/g, '')) // Remove quotes and brackets
                .filter(e => e.length > 0 && e.includes('@')) // Validate email format
            : [],
    },

    // AES Encryption Key for Card Details
    merchant_aes_key: process.env.MERCHANT_AES_KEY,

    // SFTP Server Configuration
    sftp: {
        host: process.env.SFTP_HOST,
        port: parseInt(process.env.SFTP_PORT),
        enbd: {
            username: process.env.SFTP_ENBD_USERNAME,
            password: process.env.SFTP_ENBD_PASSWORD,
            remotePath: process.env.SFTP_ENBD_REMOTE_PATH
        },
        ni: {
            username: process.env.SFTP_NI_USERNAME,
            password: process.env.SFTP_NI_PASSWORD,
            remotePath: process.env.SFTP_NI_REMOTE_PATH
        },
        secondary: {
            host: process.env.SFTP_SECONDARY_HOST,
            port: parseInt(process.env.SFTP_SECONDARY_PORT) || 22,
            username: process.env.SFTP_SECONDARY_USERNAME,
            password: process.env.SFTP_SECONDARY_PASSWORD,
            remotePath: process.env.SFTP_SECONDARY_REMOTE_PATH
        },
        // NI PROD SFTP Configuration for third job (downloading encrypted files)
        niProd: {
            username: process.env.SFTP_NI_PROD_USERNAME || process.env.SFTP_NI_USERNAME,
            password: process.env.SFTP_NI_PROD_PASSWORD || process.env.SFTP_NI_PASSWORD,
            remotePath: process.env.SFTP_NI_PROD_REMOTE_PATH || process.env.SFTP_NI_REMOTE_PATH
        },
        // EN-VER SFTP Configuration for third job (uploading decrypted files)
        enVer: {
            username: process.env.SFTP_EN_VER_USERNAME,
            password: process.env.SFTP_EN_VER_PASSWORD,
            workingDirectory: process.env.SFTP_EN_VER_WORKING_DIRECTORY
        }
    },

    // PGP Configuration
    pgpPrivateKeyPassphrase: process.env.PGP_PRIVATE_KEY_PASSPHRASE || '',

    // EOD / Weekly / Monthly Report Email Configuration
    // Reuses ENBD_EOD_REPORT_MID if the dedicated var is not set

    eodReportRecipients: process.env.EOD_REPORT_RECIPIENTS
        ? process.env.EOD_REPORT_RECIPIENTS
              .split(',')
              .map(e => e.trim().replace(/['"`\[\]]/g, ''))
              .filter(e => e.length > 0 && e.includes('@'))
        : [],

    // Set to "true" to enable weekly/monthly emails; daily is always on
    eodWeeklyReportEnabled:  process.env.EOD_WEEKLY_REPORT_ENABLED  === 'true',
    eodMonthlyReportEnabled: process.env.EOD_MONTHLY_REPORT_ENABLED === 'true',

};

module.exports = config;