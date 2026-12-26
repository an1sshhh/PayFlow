const path = require('path');

const dotenv = require('dotenv');

const DbLogger = require('./shared/loggers/DbLogger');
const WinstonLogger = require('./shared/loggers/WinstonLogger');

dotenv.config();

const environment = process.env.NODE_ENV ?? 'SIT';
const port = process.env.PORT;
const appUrl = process.env.APP_URL;
const appPath = process.env.APP_PATH; // Default path if not set
const encrypt_password = process.env.ENCRYPT_PASSWORD;

const dbConfig = {
	SIT: {
		name: process.env.SIT_DB_NAME ?? '',
		host: process.env.SIT_DB_HOST ?? '',
		port: process.env.SIT_DB_PORT ?? '',
		user: process.env.SIT_DB_USER ?? '',
		password: process.env.SIT_DB_USER_PWD ?? '',
		minPoolSize: parseInt(process.env.SIT_DB_MIN_POOL_SIZE ?? '5'),
		maxPoolSize: parseInt(process.env.SIT_DB_MAX_POOL_SIZE ?? '10'),
	},
	UAT: {
		name: process.env.UAT_DB_NAME ?? '',
		host: process.env.UAT_DB_HOST ?? '',
		port: process.env.UAT_DB_PORT ?? '',
		user: process.env.UAT_DB_USER ?? '',
		password: process.env.UAT_DB_USER_PWD ?? '',
		minPoolSize: parseInt(process.env.UAT_DB_MIN_POOL_SIZE ?? '5'),
		maxPoolSize: parseInt(process.env.UAT_DB_MAX_POOL_SIZE ?? '10'),
	},
	PROD: {
		name: process.env.PROD_DB_NAME ?? '',
		host: process.env.PROD_DB_HOST ?? '',
		port: process.env.PROD_DB_PORT ?? '',
		user: process.env.PROD_DB_USER ?? '',
		password: process.env.PROD_DB_USER_PWD ?? '',
		minPoolSize: parseInt(process.env.PROD_DB_MIN_POOL_SIZE ?? '5'),
		maxPoolSize: parseInt(process.env.PROD_DB_MAX_POOL_SIZE ?? '10'),
	},
};

const db = dbConfig[environment.toUpperCase()] ?? dbConfig.SIT;

// PayFlow change: DB_URL takes a full address, because MongoDB Atlas (mongodb+srv) cannot be written as host and port.
const dbUrl =
	process.env.DB_URL ||
	`mongodb://${db.user}:${db.password}@${db.host}:${db.port}/${db.name}?authMechanism=DEFAULT&retryWrites=true&w=majority`;

const corsUrl = process.env.CORS_URL;

const logDirectory = process.env.LOG_DIR || path.resolve('./logs');
const logFileName = process.env.LOG_FILE_NAME || 'payflow_host_page';

const enabledLoggers = ['winston']; // if needed add 'db' to enable DbLogger

const availableLoggers = {
	db: () => new DbLogger(),
	winston: () => new WinstonLogger(logDirectory, logFileName),
};

const site = process.env.SITE;

const siteConfig = {
	login_page: process.env.LOGIN_PAGE,
	registration_page: process.env.REGISTRATION_PAGE,
	contact: process.env.CONTACT,
	support_email: process.env.SUPPORT_EMAIL,
	location: process.env.LOCATION,
	copy_rights: process.env.COPY_RIGHTS,
};

// --- Security Configuration from .env ---
const loadSecurityConfigFromDb = (process.env.LOAD_SECURITY_CONFIG_FROM_DB || 'false').toLowerCase() === 'true';

/**
 * Parses a comma-separated string from .env into an array of strings.
 * @param {string | undefined} envVar - The environment variable string.
 * @returns {string[]} An array of strings, or an empty array if envVar is undefined.
 */
const parseEnvStringArray = (envVar) => (envVar ? envVar.split(',').map((item) => item.trim()) : []);

const defaultSecuritySettings = {
	allowedOrigins: parseEnvStringArray(process.env.DEFAULT_ALLOWED_ORIGINS),
	csp: {
		scriptSrc: parseEnvStringArray(process.env.DEFAULT_CSP_SCRIPT_SRC),
		styleSrc: parseEnvStringArray(process.env.DEFAULT_CSP_STYLE_SRC),
		imgSrc: parseEnvStringArray(process.env.DEFAULT_CSP_IMG_SRC),
		fontSrc: parseEnvStringArray(process.env.DEFAULT_CSP_FONT_SRC),
		connectSrc: parseEnvStringArray(process.env.DEFAULT_CSP_CONNECT_SRC),
	},
};
// Ensure default arrays are not empty, providing minimal safe fallbacks if .env is misconfigured
if (defaultSecuritySettings.allowedOrigins.length === 0) {
	defaultSecuritySettings.allowedOrigins = ['http://localhost:3000']; // Minimal fallback
}
if (defaultSecuritySettings.csp.scriptSrc.length === 0) {
	defaultSecuritySettings.csp.scriptSrc = ["'self'"];
}
if (defaultSecuritySettings.csp.styleSrc.length === 0) {
	defaultSecuritySettings.csp.styleSrc = ["'self'"];
}
if (defaultSecuritySettings.csp.imgSrc.length === 0) {
	defaultSecuritySettings.csp.imgSrc = ["'self'"];
}
if (defaultSecuritySettings.csp.fontSrc.length === 0) {
	defaultSecuritySettings.csp.fontSrc = ["'self'"];
}
if (defaultSecuritySettings.csp.connectSrc.length === 0) {
	defaultSecuritySettings.csp.connectSrc = ["'self'"];
}
// --- End Security Configuration ---

const enabledEndpoints = [
	'/api/payment/intent',
	'/core/capture/*',
	'/core/payment/response/*',
	'/core/payment/refund',
	'/api/intent/check/status',
	'/core/payment/charge',
	'/core/payment/authcapture',
	'/core/acquirer_webhook/*',
	'/api/payment/refund',
	'/api/payment/refundv1.0',
	'/api/payment/v1.1/refund',
	'/api/payment/capture',
	'/core/process/payment/',
	'/core/quick/link/*',
	'/core/utr/link/*',
	'/api/ENBD/balance-inquiry',
	'/api/ENBD/points-redeem',
	'/api/ENBD/cancel-redeem',
	'/api/ENBD/oauth/token',
	'/api/payment/cancel/byuser',
	'/payoutapi/payout/transfer',
];

// --- Environment-based API Restriction ---
// NODE_ENV resolved for restriction purposes only: a missing/blank value is
// treated as PROD (fail safe). This is deliberately independent of
// `environment` above, which falls back to SIT for DB selection.
const restrictionEnvironment = (process.env.NODE_ENV ?? '').trim().toUpperCase() || 'PROD';

// Environments where `restrictedEndpoints` stay reachable. Any other value
// (PROD, typos, unknown names) is treated as restricted. TEST is Jest's default.
const unrestrictedEnvironments = ['DEV', 'TEST', 'SIT', 'UAT'];

const isRestrictedEnvironment = !unrestrictedEnvironments.includes(restrictionEnvironment);

// APIs blocked (404) in restricted environments. Matching is case-insensitive
// on the path (query string ignored): an entry matches the exact path and any
// sub-path, and '*' is a wildcard, e.g. '/test/*'.
const restrictedEndpoints = ['/api/getRsaEncryption', '/api/getRsaDecryption'];
// --- End Environment-based API Restriction ---

const encryptionKey = process.env.ENCRYPTION_KEY ?? 'default_key';
const encryptionAlgorithm = process.env.ENCRYPTION_ALGORITHM ?? 'aes-256-cbc';

const isPII = process.env.IS_PII ? process.env.IS_PII.toLowerCase() === 'true' : false;

const payflow_aes_key = process.env.PAYFLOW_AES_KEY;
const merchant_aes_key = process.env.MERCHANT_AES_KEY;
const aes_secret = process.env.AES_SECRET;

const statusCheckLimit = parseInt(process.env.STATUS_CHECK_LIMIT, 10) || 50;

const diskUsageThreshold = parseInt(process.env.DISK_USAGE_THRESHOLD, 10) || 85;

/**
 * Parses a positive integer from .env, falling back when the value is missing,
 * non-numeric, zero or negative.
 * @param {string | undefined} envVar - The environment variable string.
 * @param {number} fallback - Value to use when envVar is unusable.
 * @returns {number} A positive integer.
 */
const parseEnvPositiveInt = (envVar, fallback) => {
	const parsed = parseInt(envVar, 10);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

// --- API Rate Limiting ---
// `maxRequests` is counted per `windowMs`, so keep both in mind when tuning.
// The defaults below are 200 requests per 1 second window, per client IP, and
// are what applies when RATE_LIMIT_WINDOW_MS / RATE_LIMIT_MAX_REQUESTS are
// absent or unusable in .env.
const DEFAULT_RATE_LIMIT_WINDOW_MS = 1000; // 1 second
const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 200; // 200 req/sec at the default window

const rateLimitConfig = {
	windowMs: parseEnvPositiveInt(process.env.RATE_LIMIT_WINDOW_MS, DEFAULT_RATE_LIMIT_WINDOW_MS),
	maxRequests: parseEnvPositiveInt(process.env.RATE_LIMIT_MAX_REQUESTS, DEFAULT_RATE_LIMIT_MAX_REQUESTS),
};

const vac = {
	url: process.env.JUSPAY_VAC_URL,
	merchant_id: process.env.JUSPAY_VAC_MERCHANT_ID,
	key_id: process.env.JUSPAY_VAC_KEY_ID,
	private_key: process.env.JUSPAY_VAC_PRIVATE_KEY,
	public_key: process.env.JUSPAY_VAC_PUBLIC_KEY,
};

const currencyConfig = {
	code: process.env.CURRENCY_CODE ?? 'INR', // Default to INR if not defined
	name: process.env.CURRENCY_NAME ?? 'INR',
	symbol: process.env.CURRENCY_SYMBOL ?? '₹',
};

const ngeniusSdkUrlUAT = 'https://paypage.sandbox.ngenius-payments.com/hosted-sessions/sdk.js';
const ngeniusSdkUrlPROD = 'https://paypage.ngenius-payments.com/hosted-sessions/sdk.js';

const ngeniusSdkUrl =
	process.env.NGENIUS_SDK_URL || (environment.toUpperCase() === 'PROD' ? ngeniusSdkUrlPROD : ngeniusSdkUrlUAT);

const secretKey = process.env.SECRET_KEY;
const iv = process.env.IV;

const rsa_private_key = process.env.RSA_PRIVATE_KEY;
const rsa_public_key = process.env.RSA_PUBLIC_KEY;

const rsa_private_key_payout = process.env.RSA_PRIVATE_KEY_PAYOUT;
const rsa_public_key_payout = process.env.RSA_PUBLIC_KEY_PAYOUT;

// Checkout payload encryption (browser -> server). Private key only; the public key and kid are derived at boot.
const checkoutRsaPrivateKey = process.env.CHECKOUT_RSA_PRIVATE_KEY;
module.exports = {
	checkoutRsaPrivateKey,
	environment,
	port,
	appUrl,
	db,
	dbUrl,
	corsUrl, // This might be superseded by defaultSecuritySettings.allowedOrigins or DB config
	logDirectory,
	enabledLoggers,
	availableLoggers,
	enabledEndpoints,
	restrictionEnvironment,
	isRestrictedEnvironment,
	restrictedEndpoints,
	encryptionKey,
	encryptionAlgorithm,
	isPII,
	currencyConfig,
	loadSecurityConfigFromDb, // Export the flag
	defaultSecuritySettings, // Export the defaults
	appPath,
	secretKey,
	iv,
	site,
	siteConfig, // Export the defaults
	encrypt_password,
	aes_secret,
	payflow_aes_key,
	merchant_aes_key,
	ngeniusSdkUrl,
	vac,
	statusCheckLimit,
	rateLimitConfig,
	rsa_private_key,
	rsa_public_key,
	rsa_private_key_payout,
	rsa_public_key_payout,
	diskUsageThreshold,
};
