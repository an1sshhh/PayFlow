const crypto = require('crypto');

const { getCache } = require('../../cache'); // Only getCache is needed here
const { CacheKey } = require('../../cache/types');
const { enabledEndpoints } = require('../../config.js');
const SecurityConfig = require('../../database/models/securityConfig.js');
const { AcqName, Type } = require('../../modules/payment/acquirers/acqNames.js');
// Module-scoped variable to store the active security settings.
// Initialized with sensible defaults, then updated by initializeActiveSecurityConfig
// and loadAndApplyDbSecurityConfig.
let activeSecuritySettings = {
	allowedOrigins: [],
	csp: {
		scriptSrc: ["'self'"],
		styleSrc: ["'self'"],
		imgSrc: ["'self'"],
		fontSrc: ["'self'"],
		connectSrc: ["'self'"],
	},
	// Add other default security properties if necessary
};

// Default security settings, used by initializeActiveSecurityConfig
const defaultSecuritySettings = {
	csp: {
		scriptSrc: ["'self'"],
		styleSrc: ["'self'"],
		imgSrc: ["'self'"],
		connectSrc: ["'self'"],
		fontSrc: ["'self'"],
	},
	allowedOrigins: [],
};

/**
 * Initializes the active security settings with the provided default settings.
 * Typically called once at application startup.
 * @param {object} defaults - The default security settings (e.g., from a config file).
 */
function initializeActiveSecurityConfig(defaults) {
	// Deep copy to ensure activeSecuritySettings is independent
	activeSecuritySettings = JSON.parse(JSON.stringify(defaults || defaultSecuritySettings));
}

/**
 * Loads security configuration from the database, merges it with the
 * current activeSecuritySettings, updates activeSecuritySettings, and returns the merged config.
 * This function is the source of truth for DB-based configuration.
 * @returns {Promise<object>} The fully resolved security configuration.
 */
async function loadAndApplyDbSecurityConfig() {
	//NOSONAR
	let configToApply = JSON.parse(JSON.stringify(activeSecuritySettings)); // Start with current (likely defaults)

	try {
		const dbStoredConfig = await SecurityConfig.findOne({ configName: 'active' });
		if (dbStoredConfig) {
			// Merge DB config: Prioritize DB values.
			if (dbStoredConfig.allowedOrigins && dbStoredConfig.allowedOrigins.length > 0) {
				configToApply.allowedOrigins = dbStoredConfig.allowedOrigins;
			}

			const defaultCsp = configToApply.csp; // Current CSP, likely defaults
			configToApply.csp = {
				scriptSrc:
					dbStoredConfig.csp?.scriptSrc && dbStoredConfig.csp.scriptSrc.length > 0
						? dbStoredConfig.csp.scriptSrc
						: defaultCsp.scriptSrc,
				styleSrc:
					dbStoredConfig.csp?.styleSrc && dbStoredConfig.csp.styleSrc.length > 0
						? dbStoredConfig.csp.styleSrc
						: defaultCsp.styleSrc,
				imgSrc:
					dbStoredConfig.csp?.imgSrc && dbStoredConfig.csp.imgSrc.length > 0
						? dbStoredConfig.csp.imgSrc
						: defaultCsp.imgSrc,
				fontSrc:
					dbStoredConfig.csp?.fontSrc && dbStoredConfig.csp.fontSrc.length > 0
						? dbStoredConfig.csp.fontSrc
						: defaultCsp.fontSrc,
				connectSrc:
					dbStoredConfig.csp?.connectSrc && dbStoredConfig.csp.connectSrc.length > 0
						? dbStoredConfig.csp.connectSrc
						: defaultCsp.connectSrc,
			};
		} else {
			console.warn(
				'No active security configuration found in database. Using current settings (defaults or previously loaded).'
			);
		}
	} catch (error) {
		console.error('Error loading security configuration from database. Using current settings.', error);
	}
	// Update the module-scoped activeSecuritySettings with the potentially merged config
	activeSecuritySettings = JSON.parse(JSON.stringify(configToApply));
	return activeSecuritySettings; // Return the resolved config
}

/**
 * Fetches the security configuration, intended to be used by preloadCache.
 * This relies on loadAndApplyDbSecurityConfig to get the most up-to-date config from the DB
 * and update the in-memory activeSecuritySettings.
 * @returns {Promise<object>} The security configuration to be cached.
 */
async function fetchSecurityConfigForCaching() {
	// loadAndApplyDbSecurityConfig fetches from DB, updates activeSecuritySettings, and returns the config.
	return loadAndApplyDbSecurityConfig();
}

/**
 * Gets the current active security settings.
 * Tries to get it from cache first. If not in cache, returns the
 * in-memory activeSecuritySettings (which should be up-to-date due to initialization
 * and potential calls to loadAndApplyDbSecurityConfig/fetchSecurityConfigForCaching).
 * @returns {object} A deep copy of the active security settings.
 */
function getActiveSecurityConfig() {
	const cachedConfig = getCache(CacheKey.SECURITY_CONFIG);
	if (cachedConfig) {
		return JSON.parse(JSON.stringify(cachedConfig)); // Return a copy
	}

	// console.warn('Security config not in cache. Returning in-memory activeSecuritySettings.');
	// Fallback to the module-scoped activeSecuritySettings.
	// Ensure a deep copy is returned to prevent external modification.
	return JSON.parse(JSON.stringify(activeSecuritySettings));
}

/**
 * Checks if the given error is an instance of ApiError.
 * @param {any} error - The error object to check.
 * @returns {boolean} True if the error is an ApiError, false otherwise.
 */
function isApiError(error) {
	return error?.constructor?.name === 'ApiError';
}

/**
 * Extracts the client's IP address from the request object.
 * It checks for 'x-forwarded-for' header first (taking the first IP if multiple are present),
 * then 'x-real-ip', and finally falls back to `req.socket.remoteAddress`.
 *
 * @param {object} req - The HTTP request object. Expected to have `headers` and `socket` properties.
 * @returns {string | undefined} The client's IP address, or undefined if not found.
 */
function extractIp(req) {
	if (!req) {
		return undefined;
	}

	const xForwardedFor = req.headers && (req.headers['x-forwarded-for'] || req.headers['X-Forwarded-For']);
	if (xForwardedFor) {
		// 'x-forwarded-for' can be a comma-separated list (e.g., "client, proxy1, proxy2")
		// The first IP in the list is the original client IP.
		const ips = xForwardedFor.split(',');
		return ips[0].trim();
	}

	const xRealIp = req.headers && (req.headers['x-real-ip'] || req.headers['X-Real-IP']);
	if (xRealIp) {
		return xRealIp.trim();
	}

	if (req?.socket?.remoteAddress) {
		return req.socket.remoteAddress;
	}

	// Fallback for environments where remoteAddress might be on req.connection
	if (req?.connection?.remoteAddress) {
		return req.connection.remoteAddress;
	}

	return undefined;
}

/**
 * Masks an email address.
 * e.g., "test@example.com" becomes "t***t@example.com".
 * If the name part of the email is less than 2 characters, it returns the original email.
 * @param {string} email - The email address to mask.
 * @returns {string} The masked email address.
 */
function maskEmail(email) {
	const [name, domain] = email.split('@');
	if (!name || !domain || name.length < 2) return email;

	const masked = name[0] + '***' + name[name.length - 1];
	return `${masked}@${domain}`;
}

/**
 * Masks a phone number.
 * e.g., "1234567890" becomes "********90" with default parameters.
 * @param {string|number} phone - The phone number to mask.
 * @param {string} [mask='*'] - The character to use for masking.
 * @param {number} [visibleDigits=2] - The number of digits to keep visible from the end.
 * @returns {string} The masked phone number.
 */
function maskPhone(phone, mask = '*', visibleDigits = 2) {
	const str = phone.toString();
	if (str.length <= visibleDigits) return str;

	return str.slice(0, -visibleDigits).replace(/./g, mask) + str.slice(-visibleDigits);
}

/**
 * Masks a card number, showing only the last 4 digits.
 * e.g., "1234567812345678" becomes "************5678".
 * @param {string|number} cardNumber - The card number to mask.
 * @param {string} [mask='*'] - The character to use for masking.
 * @returns {string} The masked card number.
 */
function maskCardNumber(cardNumber, mask = '*') {
	const str = cardNumber ? cardNumber.toString() : '';
	if (str.length <= 4) return str;
	return mask.repeat(str.length - 4) + str.slice(-4);
}

/**
 * Formats a Date object into 'YYYY-MM-DD HH:mm:ss' format.
 * @param date - The Date object to format.
 * @returns A formatted timestamp string.
 */
function formatTimestamp(date) {
	if (!(date instanceof Date)) {
		throw new TypeError('Expected a Date object');
	}
	return date
		.toLocaleString('en-GB', {
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
		})
		.replace(',', '');
}

function isEndpointEnabled(apiEndPoint) {
	if (!(apiEndPoint && typeof apiEndPoint === 'string')) {
		throw new TypeError('Expected apiEndPoint to be a non-empty string');
	}
	return enabledEndpoints.some((endpoint) => {
		if (endpoint.includes('*')) {
			// Convert wildcard to regex and test
			const regex = new RegExp(`^${endpoint.replace('*', '.*')}$`);
			return regex.test(apiEndPoint);
		}
		return apiEndPoint.startsWith(endpoint);
	});
}

/**
 * Generates a random alphanumeric string of the specified length.
 *
 * Uses cryptographically secure random bytes to select characters from
 * the set [A-Za-z0-9].
 *
 * @param {number} length - The length of the generated string.
 * @returns {string} A random alphanumeric string of the given length.
 */
function makeid(length) {
	const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	const charactersLength = characters.length;
	let result = '';
	const randomBytes = crypto.randomBytes(length);
	for (let i = 0; i < length; i++) {
		result += characters.charAt(randomBytes[i] % charactersLength);
	}
	return result;
}

function maskCardDetails(order) {
	if (order.type === 'CARD') {
		order.card_details.card_number = order.card_details.card_number
			? maskPhone(order.card_details.card_number.toString(), '*', '4')
			: '';
		delete order.card_details.exp_date;
		delete order.card_details.card_cvv;
		delete order.card_details.card_holder_name;
	}
	return order;
}

function isValidMongoId(data) {
	const checkForHexRegExp = /^(?=[a-f\d]{24}$)(\d+[a-f]|[a-f]+\d)/i;
	return checkForHexRegExp.test(data);
}

/**
 * Converts refund amount to the correct format based on acquirer requirements.
 * Some acquirers expect amounts in cents, others in decimal format.
 *
 * @param {number} refundAmount - The refund amount (typically in cents from the system)
 * @param {string} acqName - The acquirer name (e.g., 'urbanledger', 'themap')
 * @param {string} type - The transaction type (e.g., 'nonseamless', 'seamless')
 * @returns {number} The converted amount in the format expected by the acquirer
 */
function convertRefundAmount(refundAmount, acqName, type) {
	if (!acqName || typeof acqName !== 'string') {
		throw new Error('Acquirer name is required and must be a string.');
	}

	const normalizedAcqName = acqName.toUpperCase().trim();
	const normalizedType = (type || '').toUpperCase().trim();

	// Define acquirer-type combinations that expect decimal format (divide by 100)
	const decimalFormatCombinations = [
		// Airwallex `/pa/refunds/create` takes MAJOR units, same as the amount on
		// the payment intent. Verified live against the sandbox on 2026-08-05:
		// posting the raw cents value refunded 100x the intended amount.
		`${AcqName.airwallex}_${Type.nonseamless}`, // AIRWALLEX_NSL
		`${AcqName.airwallex}_${Type.seamless}`, // AIRWALLEX_SL
		// CCAvenue `refundOrder` takes MAJOR units — the same 100x trap as Airwallex,
		// and confirmed the same way. Verified live 2026-08-07: a refund request for
		// `amount: 100` (i.e. ₹1.00 in the API's minor units) reached CCAvenue as
		// `refund_amount: "100"` and was accepted as ₹100 — a 100x over-refund.
		//
		// These were previously on the raw path on the reasoning that `createOrder`
		// posts `order.amount` unconverted. That reasoning was wrong: captureOrder
		// (payment/service.js) divides order.amount by 100 BEFORE the client runs, so
		// the payment path is already major by then, whereas the refund path hands the
		// client the request's minor-unit amount untouched.
		`${AcqName.ccavenue}_${Type.nonseamless}`, // CCAVENUE_NSL
		`${AcqName.ccavenue}_${Type.seamless}`, // CCAVENUE_SL
		`${AcqName.urbanledger}_${Type.nonseamless}`, // URBANLEDGER_NSL
		`${AcqName.urbanledger}_${Type.seamless}`, // URBANLEDGER_SL
		`${AcqName.tap}_${Type.nonseamless}`, // TAP_NSL
		`${AcqName.tap}_${Type.seamless}`, // TAP_SL
		`${AcqName.curacaopay}_${Type.nonseamless}`, // CURACAOPAY_NSL
		`${AcqName.curacaopay}_${Type.seamless}`, // CURACAOPAY_SL
		`${AcqName.netauthorize}_${Type.seamless}`, // NETAUTHORIZE_SL
		`${AcqName.payu}_${Type.nonseamless}`, // PAYU_NSL
		`${AcqName.payu}_${Type.seamless}`, // PAYU_SL
		`${AcqName.ngenius}_${Type.nonseamless}`, // NGENIUS_NSL
		`${AcqName.paytabs}_${Type.nonseamless}`, // PAYTABS_NSL
		`${AcqName.hyperpay}_${Type.nonseamless}`, // HYPERPAY_NSL
		`${AcqName.hyperpay}_${Type.seamless}`, // HYPERPAY_SL
		`${AcqName.payglocal}_${Type.nonseamless}`, // PAYGLOCAL_NSL
		`${AcqName.rapyd}_${Type.seamless}`, // RAPYD_SL
		`${AcqName.rapyd}_${Type.nonseamless}`, // RAPYD_NSL
		// Nuvei amounts are MAJOR-unit decimal strings ("49.90") on every
		// endpoint, refundTransaction.do included, so the system's minor-unit
		// refund amount is divided by 100 (formatAmount then pads to 2 places).
		`${AcqName.nuvei}_${Type.nonseamless}`, // NUVEI_NSL
		`${AcqName.nuvei}_${Type.seamless}`, // NUVEI_SL
		// BNPL acquirers whose APIs take DECIMAL amounts (major units). System
		// refund amount is in cents, so divide by 100. Affirm/Atome use minor
		// units and are intentionally left on the raw-cents default below.
		// TODO(go-live): confirm decimal precision/currency per live merchant spec.
		`${AcqName.afterpay}_${Type.nonseamless}`, // AFTERPAY_NSL
		`${AcqName.afterpay}_${Type.seamless}`, // AFTERPAY_SL
		`${AcqName.tabby}_${Type.nonseamless}`, // TABBY_NSL
		`${AcqName.tabby}_${Type.seamless}`, // TABBY_SL
		`${AcqName.tamara}_${Type.nonseamless}`, // TAMARA_NSL
		`${AcqName.tamara}_${Type.seamless}`, // TAMARA_SL
		`${AcqName.kredivo}_${Type.nonseamless}`, // KREDIVO_NSL
		`${AcqName.kredivo}_${Type.seamless}`, // KREDIVO_SL
		`${AcqName.scalapay}_${Type.nonseamless}`, // SCALAPAY_NSL
		`${AcqName.scalapay}_${Type.seamless}`, // SCALAPAY_SL
		`${AcqName.zip}_${Type.nonseamless}`, // ZIP_NSL
		`${AcqName.zip}_${Type.seamless}`, // ZIP_SL
		`${AcqName.pace}_${Type.nonseamless}`, // PACE_NSL
		`${AcqName.pace}_${Type.seamless}`, // PACE_SL
		`${AcqName.billease}_${Type.nonseamless}`, // BILLEASE_NSL
		`${AcqName.billease}_${Type.seamless}`, // BILLEASE_SL
		`${AcqName.lipalater}_${Type.nonseamless}`, // LIPALATER_NSL
		`${AcqName.lipalater}_${Type.seamless}`, // LIPALATER_SL
		`${AcqName.valu}_${Type.nonseamless}`, // VALU_NSL
		`${AcqName.valu}_${Type.seamless}`, // VALU_SL
		`${AcqName.paidy}_${Type.nonseamless}`, // PAIDY_NSL (JPY zero-decimal, see client)
		`${AcqName.paidy}_${Type.seamless}`, // PAIDY_SL
		// Cybersource `orderInformation.amountDetails.totalAmount` is a MAJOR-unit
		// decimal string ("10.00") on every endpoint, `/pts/v2/payments/{id}/refunds`
		// included — the same 100x trap as Airwallex/CCAvenue. The payment path is
		// already major by the time the client runs, but the refund path hands the
		// client the request's minor-unit amount untouched, so divide by 100 here.
		`${AcqName.cybersource}_${Type.nonseamless}`, // CYBERSOURCE_NSL
		`${AcqName.cybersource}_${Type.seamless}`, // CYBERSOURCE_SL
	];

	// Define acquirer-type combinations that expect cents format (keep as is)
	const centsFormatCombinations = [
		`${AcqName.themap}_${Type.nonseamless}`, // THEMAP_NSL
		`${AcqName.themap}_${Type.seamless}`, // THEMAP_SL
		`${AcqName.myo}_${Type.nonseamless}`, // MYO_NSL
		`${AcqName.myo}_${Type.seamless}`, // MYO_SL
		`${AcqName.payer}_${Type.nonseamless}`, // PAYER_NSL
		`${AcqName.payer}_${Type.seamless}`, // PAYER_SL
		`${AcqName.checkout}_${Type.seamless}`, // CHECKOUT_SL
		`${AcqName.checkout}_${Type.nonseamless}`, // CHECKOUT_NSL
	];

	const rawFormatCombinations = [
		`${AcqName.razorpay}_${Type.nonseamless}`, // RAZORPAY_NSL
		`${AcqName.razorpay}_${Type.seamless}`, // RAZORPAY_SL
		`${AcqName.ngenius}_${Type.seamless}`, // NGENIUS_SL - NGenius expects minor units
		`${AcqName.cashfree}_${Type.nonseamless}`, // CASHFREE_NSL - order_amount/refund_amount both take order.amount as-is (decimal)
		`${AcqName.pinelabs}_${Type.nonseamless}`, // PINELABS_NSL - Pine Labs refunds in minor units (paise), same as order.amount
		`${AcqName.pinelabs}_${Type.seamless}`, // PINELABS_SL
	];

	// Create the combination key
	const combinationKey = `${normalizedAcqName}_${normalizedType}`;

	// Check if acquirer-type combination expects decimal format
	if (decimalFormatCombinations.includes(combinationKey)) {
		return refundAmount / 100;
	}
	if (combinationKey === `${AcqName.checkout}_${Type.seamless}`) {
		return refundAmount * 100;
	}
	// Stripe `/v1/refunds` takes MINOR units, and the refund path already hands the
	// client the request's minor-unit amount (100 = 1.00), so pass it through
	// unchanged. Multiplying here refunded 100x: verified on sandbox 2026-09-28, a
	// refund of `amount: 1` on a 1.00 charge reached Stripe as 100 and fully
	// refunded it, while `amount: 100` was rejected as 100.00 > 1.00.
	if (
		combinationKey === `${AcqName.stripe}_${Type.seamless}` ||
		combinationKey === `${AcqName.stripe}_${Type.nonseamless}`
	) {
		return Math.round(refundAmount);
	}
	// Adyen amounts are always in minor units (the `amount.value` field)
	if (
		combinationKey === `${AcqName.adyen}_${Type.seamless}` ||
		combinationKey === `${AcqName.adyen}_${Type.nonseamless}`
	) {
		return Math.round(refundAmount * 100);
	}
	// Checkout.com hosted (non-seamless) expects amounts in minor units, same as
	// the existing Checkout seamless case.
	if (combinationKey === `${AcqName.checkout}_${Type.nonseamless}`) {
		return refundAmount * 100;
	}
	// Minor-unit acquirers (verify per live spec): Magnati, NEOPAY, Worldpay
	// (Access `value`), and AFS all take the refund amount in minor units.
	if (
		combinationKey === `${AcqName.magnati}_${Type.seamless}` ||
		combinationKey === `${AcqName.magnati}_${Type.nonseamless}` ||
		combinationKey === `${AcqName.neopay}_${Type.seamless}` ||
		combinationKey === `${AcqName.neopay}_${Type.nonseamless}` ||
		combinationKey === `${AcqName.worldpay}_${Type.seamless}` ||
		combinationKey === `${AcqName.worldpay}_${Type.nonseamless}` ||
		combinationKey === `${AcqName.afs}_${Type.seamless}` ||
		combinationKey === `${AcqName.afs}_${Type.nonseamless}`
	) {
		return Math.round(refundAmount * 100);
	}
	// Check if acquirer-type combination expects cents format
	if (centsFormatCombinations.includes(combinationKey)) {
		if (typeof refundAmount === 'number' && !Number.isInteger(refundAmount)) {
			return refundAmount * 100;
		}
		return refundAmount;
	}

	if (rawFormatCombinations.includes(combinationKey)) {
		return refundAmount;
	}

	// Fallback: check acquirer name only (for backward compatibility)
	const decimalFormatAcquirers = [AcqName.urbanledger, AcqName.tap];
	const centsFormatAcquirers = [AcqName.themap, AcqName.payu, AcqName.myo, AcqName.payer, AcqName.curacaopay];

	if (decimalFormatAcquirers.includes(normalizedAcqName)) {
		return refundAmount / 100;
	}

	if (centsFormatAcquirers.includes(normalizedAcqName)) {
		if (typeof refundAmount === 'number' && Number.isInteger(refundAmount)) {
			return refundAmount * 100;
		}
		return refundAmount;
	}

	// Default behavior: return decimal format
	console.warn(
		`Unknown acquirer '${acqName}' with type '${type}' for refund amount conversion. Defaulting to decimal format.`
	);
	return refundAmount;
}

/**
 * Generate cryptographically secure random index
 */
function getSecureRandomIndex(max) {
	const randomBytes = crypto.randomBytes(4);
	const randomValue = randomBytes.readUInt32BE(0);
	return randomValue % max;
}

/**
 * Generate cryptographically secure random phone number
 */
function phonenumber(length) {
	let result = '';
	const characters = '0123456789';
	const charactersLength = characters.length;

	for (let i = 0; i < length; i++) {
		const randomIndex = getSecureRandomIndex(charactersLength);
		result += characters.charAt(randomIndex);
	}
	return result;
}

const STATUS_PRIORITY = {
	CREATED: 1,
	INVALID: 1,
	INVALID_AMT: 1,
	'Acquirer service': 1,

	INPROGRESS: 2,
	PROCESSING: 2,
	PENDING: 2,

	AUTHORIZED: 3,

	CAPTURED: 5,
	SUCCESS: 5,
	APPROVED: 5,
	SETTLED: 5,

	REFUND_PENDING: 6,
	PARTIAL_REFUNDED: 6,
	REFUNDED: 6,
	REFUND_FAILED: 6,

	FAIL: 7,
	TIMEOUT: 7,
	DECLINED: 7,
	REJECT: 7,
	CANCEL: 7,
	DUPLICATE: 7,
};

/**
 * Validates if a status update is allowed based on priority hierarchy.
 * Higher priority statuses cannot be downgraded to lower priority ones.
 *
 * @param {string} current - The current status of the order
 * @param {string} incoming - The new status to be applied
 * @returns {boolean} True if the status update is valid, false otherwise
 */
function isValidStatusUpdate(current, incoming) {
	const currRank = STATUS_PRIORITY[current] || 0;
	const nextRank = STATUS_PRIORITY[incoming] || 0;
	return nextRank >= currRank;
}

module.exports = {
	isApiError,
	maskEmail,
	maskPhone,
	maskCardDetails,
	maskCardNumber,
	extractIp,
	formatTimestamp,
	isEndpointEnabled,
	initializeActiveSecurityConfig,
	loadAndApplyDbSecurityConfig,
	makeid,
	getActiveSecurityConfig,
	fetchSecurityConfigForCaching,
	isValidMongoId,
	defaultSecuritySettings, // Exporting defaults might be useful for server.js
	convertRefundAmount,
	getSecureRandomIndex,
	phonenumber,
	isValidStatusUpdate,
};
