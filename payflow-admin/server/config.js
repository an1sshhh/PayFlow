require('dotenv').config();
const path = require('path');



const config = {
    port: process.env.PORT || 3001,
    mongoDB: process.env.MONGODB_URI,
    mongoDB1: process.env.MONGODB1,
    mongoDB2: process.env.MONGODB2,
    resend_count: process.env.RESEND_COUNT || 3,
    resend_time_limit_minutes: process.env.RESEND_TIME_LIMIT_MINUTES || 10,
    JWT_KEY: process.env.JWT_KEY,
    AES_SECRET: process.env.AES_SECRET,
    dirpath: process.env.DIRPATH,
    hosted_page_url: process.env.HOSTED_PAGE_URL,
    hosted_page_url1: process.env.HOSTED_PAGE_URL1,
    location: process.env.LOCATION,
    email_location: process.env.EMAIL_LOCATION,
    currency: {
        code: process.env.CURRENCY_CODE,
        name: process.env.CURRENCY_NAME,
        symbol: process.env.CURRENCY_SYMBOL
    },
    is_pii: process.env.IS_PII,
    platform_country: process.env.PLATFORM_COUNTRY,
    encrypt_password: process.env.ENCRYPT_PASSWORD,
    // Password expiry: days a password is valid after it is set, and how many
    // days before that the app starts warning the user.
    password_expiry_days: parseInt(process.env.PASSWORD_EXPIRY_DAYS) || 15,
    password_expiry_warning_days: parseInt(process.env.PASSWORD_EXPIRY_WARNING_DAYS) || 5,
    // bcrypt cost for new password hashes (existing hashes keep their own cost).
    bcrypt_rounds: parseInt(process.env.BCRYPT_ROUNDS) || 12,
    otp_expiry: process.env.OTP_EXPIRY || 5,
    reset_link_count: process.env.RESET_LINK_COUNT || 3,
    reset_link_time_limit_minutes: process.env.RESET_LINK_TIME_LIMIT_MINUTES || 15,
    reset_link_expiry_minutes: process.env.RESET_LINK_EXPIRY_MINUTES || 15,
    env: process.env.ENV,
    merchant_location: process.env.MERCHANT_LOCATION,
    diskpath: process.env.DISKPATH,
    password_validation: process.env.PASSWORD_VALIDATION === 'true',
    // Logger configuration
    logDirectory: path.join(__dirname, 'logs'),
    logFileName: 'payflow_admin_panel',
    rsa_private_key: process.env.RSA_PRIVATE_KEY,
    rsa_public_key: process.env.RSA_PUBLIC_KEY,
    encryption_enabled: process.env.ENCRYPTION_STATUS,
    // Email domains allowed to sign in to the admin panel (comma-separated).
    allowed_login_domains: String(process.env.ALLOWED_LOGIN_DOMAINS || 'payflow.local,payflow.test')
        .split(',').map(d => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
    loginMaxAttempts: 6,
    loginLockTimeMinutes: 30,
    // Session management configuration
    maxConcurrentSessions: parseInt(process.env.MAX_CONCURRENT_SESSIONS) || 1, // Default: 1 devices
    sessionExpiryDays: parseInt(process.env.SESSION_EXPIRY_DAYS) || 1, // Default: 1 days
    // A session with no API activity for this long is ended server-side, even if
    // the tab was closed and its auth cookies are still valid. PCI DSS 8.2.8: 15 min.
    sessionIdleTimeoutMinutes: parseInt(process.env.SESSION_IDLE_TIMEOUT_MINUTES) || 15,
    enforceSessionLimit: process.env.ENFORCE_SESSION_LIMIT !== 'false', // Default: true
    enbdMid: process.env.ENBD_MID,
    merchant_aes_key: process.env.MERCHANT_AES_KEY,
    goldenOtpEnvs: ['SIT', 'DEVELOPMENT'],
    enbd_eod_report_mid: process.env.ENBD_EOD_REPORT_MID,
    // DB migration API credentials (no fallback — fail closed if unset)
    db_migration_id: process.env.DB_MIGRATION_ID,
    db_migration_password: process.env.DB_MIGRATION_PASSWORD,
    // Shared secret for internal service-to-service calls (e.g. email_service)
    internal_api_token: process.env.INTERNAL_API_TOKEN,
    chromium_path: process.env.CHROMIUM_PATH || '',
    debug_crypt: process.env.DEBUG_CRYPT === 'true',
    diskUsageThreshold:parseInt(process.env.DISK_USAGE_THRESHOLD, 10) || 85
};

// Logger setup
const WinstonLogger = require('./shared/loggers/WinstonLogger');

const enabledLoggers = ['winston'];
const availableLoggers = {
    winston: () => new WinstonLogger(config.logDirectory, config.logFileName),
    // db: () => new DbLogger(), // if you have a DB logger
};
config.enabledLoggers = enabledLoggers;
config.availableLoggers = availableLoggers;


module.exports = config;