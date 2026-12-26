const { isIP } = require('node:net');

const lookup = require('country-code-lookup');
const mongoose = require('mongoose');

const { startTxnIpAudit } = require('./txnIpAudit.js');
const geoip = require('../../geoip/lib/geoip.js');
const { getCache, setCache, deleteCache } = require('../cache/index.js');
const ApiError = require('../core/ApiError.js');
const Merchant = require('../database/models/merchant.js');
const Order = require('../database/models/order.js');
const { TXN_IP_AUDIT_COMMENTS, TXN_IP_AUDIT_TYPES } = require('../database/models/txnIpAudit.js');
const { createIntentSchema } = require('../schema/intent.js');
const { reconBulkSchema } = require('../schema/reconTxn.js');
const { logType } = require('../shared/loggers/types.js');
const { generateHashFromPayload } = require('../shared/utils/hash.js');
const { formatZodErrors } = require('../shared/utils/index');
const { enrichLogWithOrder } = require('../shared/utils/logger.js');
const { StepStatus } = require('../types/stepStatus.js');

const MERCHANT_DETAILS_CACHE_TTL_SECONDS = 60 * 60 * 24; // 1 day

// Full route paths (mount + route) whose requests get a transaction IP audit row, and the row type.
const TXN_IP_AUDIT_ROUTES = new Map([
	['/api/payment/intents', TXN_IP_AUDIT_TYPES.INTENT],
	['/api/payment/intents/direct', TXN_IP_AUDIT_TYPES.INTENT],
	['/api/payment/refund', TXN_IP_AUDIT_TYPES.REFUND],
	['/api/payment/refundv1.0', TXN_IP_AUDIT_TYPES.REFUND],
	['/api/payment/refundv12', TXN_IP_AUDIT_TYPES.REFUND],
	['/api/payment/v1.1/refund', TXN_IP_AUDIT_TYPES.REFUND],
	['/api/ENBD/balance-inquiry/:txnId', TXN_IP_AUDIT_TYPES.BALANCE_INQUIRY],
	['/api/ENBD/points-redeem', TXN_IP_AUDIT_TYPES.POINTS_REDEEM],
	['/api/ENBD/cancel-redeem', TXN_IP_AUDIT_TYPES.CANCEL_REDEEM],
]);

/**
 * Check if a client IP matches a whitelist entry.
 * Supports exact match (entry.value === clientIP) and range match
 * when entry.range_end is provided (value = start IP, range_end = end IP).
 */
function isIPInWhitelist(clientIP, entry) {
	if (entry.range_end) {
		const current = clientIP.split('.').map(Number);
		const from = entry.value.trim().split('.').map(Number);
		const to = entry.range_end.trim().split('.').map(Number);
		if (current.length !== 4 || from.length !== 4 || to.length !== 4) return false;
		for (let i = 0; i < 4; i++) {
			if (current[i] < from[i] || current[i] > to[i]) return false;
		}
		return true;
	}
	return entry.value === clientIP;
}

/**
 * Second IP check. Reads the address the caller declares in the X-Client-Ip-Address header (first value if it is a
 * comma-separated list), normalised the same way as the primary client IP. Returns undefined when the header is absent,
 * which means the second check is not applied to that request.
 */
function getClientIpHeader(req) {
	let ip = String(req.headers['x-client-ip-address'] || '')
		.split(',')[0]
		.trim();
	if (!ip) return undefined;
	if (ip === '::1' || ip === '::ffff:127.0.0.1') ip = '127.0.0.1';
	else if (ip.startsWith('::ffff:')) ip = ip.replace('::ffff:', '');
	return ip;
}

/**
 * True when the address a caller reports in X-Client-Ip-Address must be rejected: it is not an IP address, or it matches an
 * Inactive (blocked) entry. The primary check (x-forwarded-for / socket IP) has already passed, so this one only acts on
 * an address the list actually mentions: a match with an Active entry passes, and an address that no entry mentions is
 * skipped (allowed). An Inactive match wins over an Active one, as in the primary check.
 */
function isClientIpHeaderRejected(ip, whitelist) {
	if (isIP(ip) === 0) return true;
	return whitelist.some((entry) => entry.status === 'Inactive' && isIPInWhitelist(ip, entry));
}

/**
 * Normalize a phone number to a comparable digit-only string.
 * Strips all non-digit characters ("+", spaces, dashes, etc.) and any leading
 * trunk-prefix zeros, so "+91 98221 43222", "919822143222" and "09822143222"
 * all normalize to the same comparable form.
 */
function normalizeMobileNumber(value) {
	return String(value || '')
		.replace(/\D/g, '')
		.replace(/^0+/, '');
}

/**
 * Check whether a customer mobile number matches a merchant-level blocked mobile
 * list. The stored value may be in international format ("+91 98221 43222") while
 * the incoming request may omit the country code ("9822143222") or drop
 * separators ("919822143222") — match on normalized digits, allowing one side to
 * be the country-code-prefixed form of the other (suffix match).
 */
function isMobileNumberBlocked(customerMobile, restrictedMobiles) {
	const normalizedMobile = normalizeMobileNumber(customerMobile);
	if (!normalizedMobile) return false;
	return (restrictedMobiles || []).some((item) => {
		const normalizedRestricted = normalizeMobileNumber(item?.value);
		if (!normalizedRestricted) return false;
		if (normalizedRestricted === normalizedMobile) return true;
		const longer = normalizedRestricted.length >= normalizedMobile.length ? normalizedRestricted : normalizedMobile;
		const shorter = normalizedRestricted.length >= normalizedMobile.length ? normalizedMobile : normalizedRestricted;
		return longer.endsWith(shorter);
	});
}

/**
 * Extract the hostname from an Origin-style header value.
 * Accepts "google.com", "https://google.com", "https://www.google.com:443/path",
 * etc. Returns a lowercase hostname without trailing dot, or '' if unparseable.
 */
function extractDomain(value) {
	const raw = String(value || '').trim();
	if (!raw) return '';
	const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw) ? raw : `http://${raw}`;
	try {
		return new URL(withScheme).hostname.toLowerCase().replace(/\.$/, '');
	} catch (err) {
		return raw.split(/[/:]/)[0].toLowerCase();
	}
}

/**
 * Check whether an X-Client-Origin domain matches a merchant-level blocked
 * domain list. Matches the exact hostname only (after normalizing scheme, www.
 * and trailing dot) — subdomains are not blocked.
 */
function isDomainBlocked(clientOrigin, restrictedDomains) {
	const hostname = extractDomain(clientOrigin);
	if (!hostname) return false;
	return (restrictedDomains || []).some((item) => {
		const blocked = String(item?.value || '')
			.trim()
			.toLowerCase()
			.replace(/^www\./, '')
			.replace(/\.$/, '');
		if (!blocked) return false;
		const normalizedHost = hostname.replace(/^www\./, '');
		return normalizedHost === blocked;
	});
}

// Helper function to validate merchant services and minimum amount
const validateMerchantServicesAndAmount = async (req, merchantDetails, amount, order, res, next) => {
	const services = merchantDetails.services || {};
	const noOnlineServices =
		!services.creditcards?.selected &&
		!services.debitcards?.selected &&
		!services.upis?.selected &&
		!services.wallets?.selected &&
		!services.banks?.selected &&
		!merchantDetails.is_qr_code;

	const bankTransferOnly = merchantDetails.is_bank_transfer === true;
	const minAmount = merchantDetails.min_bank_transfer_amt;

	if (noOnlineServices && bankTransferOnly && minAmount && amount / 100 < minAmount) {
		let resp = {
			message: `Invalid Request, Amount should be more than ${minAmount} amount`,
		};
		// log
		await enrichLogWithOrder(order, res, req.body, resp, StepStatus.INVALID_REQUEST, logType.error);
		return next(ApiError.notAcceptable(`Invalid Request, Amount should be more than ${minAmount} amount`));
	}

	return null; // No error, continue processing
};

const validateIntent = async (req, res, next) => {
	const parsed = createIntentSchema.safeParse(req.body ?? {});
	const order = {
		merchant_order_token: req.body.merchant_order_token,
		amount: req.body.amount,
		curr_code: req.body.curr_code,
		merchant: { mid: req.headers.mid },
	};
	if (!parsed.success) {
		const errors = formatZodErrors(parsed.error);
		await enrichLogWithOrder(order, res, req.body, errors, StepStatus.INTENT_INVALID_REQ_BODY, logType.error);
		return next(ApiError.badRequest('Validation error', errors));
	}

	req.body = parsed.data;
	next();
};

// For routes the customer's own browser calls (balance check and cancel on the checkout page). The caller's IP is
// the customer's device, so the merchant's IP whitelist cannot apply. mid + password are still required.
const bypassIpWhitelist = (req, res, next) => {
	res.locals.bypassIpWhitelist = true;
	next();
};

const validateMerchant = async (req, res, next) => {
	const txnId = req.body.transaction_id || req.params.txnId;
	const order = {
		_id: txnId || undefined,
		merchant_order_token: req.body.merchant_order_token || txnId,
		trans_id: txnId || undefined,
		amount: req.body.amount,
		curr_code: req.body.curr_code,
		merchant: { mid: req.headers.mid },
	};
	try {
		const { mid, password } = req.headers;

		if (!mid || mid.trim() === '') {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MID_REQUIRED, logType.error);
			return next(
				ApiError.unauthorized('Missing mid in request headers.', { status: false, message: 'Unauthorized request' })
			);
		}
		if (!password || password.trim() === '') {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.PASSWORD_REQUIRED, logType.error);
			return next(
				ApiError.unauthorized('Missing password in request headers.', {
					status: false,
					message: 'Unauthorized request',
				})
			);
		}

		// Fetch merchant details directly from database
		const merchantDetails = await Merchant.findOne(
			{ mid, password, status: 'A' },
			{
				name: 1,
				is_qr_code: 1,
				services: 1,
				is_bank_transfer: 1,
				min_bank_transfer_amt: 1,
				whitelabel_id: 1,
				basecurrency: 1,
				status: 1,
				_id: 1,
				mid: 1,
				enable_hash_validation: 1,
				hash_secret: 1,
				hash_payload: 1,
				allow_refund: 1,
				acquirers: 1,
				payout_acquirers: 1,
				monitoring: 1,
			}
		).lean();

		if (!merchantDetails) {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_NOT_FOUND, logType.error);
			return next(
				ApiError.unauthorized('Unauthorized request (invalid credentials or inactive merchant).', {
					status: false,
					message: 'Unauthorized request',
				})
			);
		}

		// IP Whitelisting check
		const whitelist = merchantDetails?.monitoring?.whitelistipaddress || [];
		let clientIP;
		let clientIpHeader;
		let isIPNotWhitelisted = false;
		if (whitelist.length > 0) {
			clientIP =
				req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
				req.connection?.remoteAddress ||
				req.socket?.remoteAddress;
			if (clientIP === '::1' || clientIP === '::ffff:127.0.0.1') clientIP = '127.0.0.1';
			else if (clientIP?.startsWith('::ffff:')) clientIP = clientIP.replace('::ffff:', '');
			const activeIPs = whitelist.filter((e) => (e.status || 'Active') === 'Active');
			const inactiveIPs = whitelist.filter((e) => e.status === 'Inactive');
			const isBlocked = inactiveIPs.some((entry) => isIPInWhitelist(clientIP, entry));
			const isAllowed = activeIPs.length === 0 || activeIPs.some((entry) => isIPInWhitelist(clientIP, entry));
			isIPNotWhitelisted = isBlocked || !isAllowed;
			// Second check, only once the first has passed: the X-Client-Ip-Address header IP. An address the list does not
			// mention is skipped; only a blocked (Inactive) entry or a value that is not an IP rejects.
			if (!isIPNotWhitelisted) {
				clientIpHeader = getClientIpHeader(req);
				if (clientIpHeader) isIPNotWhitelisted = isClientIpHeaderRejected(clientIpHeader, whitelist);
			}
		}

		// Transaction IP audit for the intent, refund and ENBD loyalty routes only. Runs after the credentials check
		// and before the whitelist rejection, so whitelist-rejected requests are recorded too.
		const txnIpAuditType = TXN_IP_AUDIT_ROUTES.get(`${req.baseUrl}${req.route?.path}`);
		if (txnIpAuditType) {
			let txnIpAuditComment = TXN_IP_AUDIT_COMMENTS.IP_WHITELISTED;
			if (whitelist.length === 0) txnIpAuditComment = TXN_IP_AUDIT_COMMENTS.IP_WHITELIST_NOT_CONFIGURED;
			else if (isIPNotWhitelisted) txnIpAuditComment = TXN_IP_AUDIT_COMMENTS.IP_NOT_WHITELISTED;
			startTxnIpAudit(req, res, txnIpAuditType, merchantDetails.mid, txnIpAuditComment);
		}

		// The audit row above still records the IP outcome; bypassIpWhitelist only stops it from rejecting the request.
		if (isIPNotWhitelisted && !res.locals.bypassIpWhitelist) {
			await enrichLogWithOrder(
				order,
				res,
				{ clientIP, clientIpHeader },
				undefined,
				StepStatus.IP_NOT_WHITELISTED,
				logType.error
			);
			return next(
				ApiError.forbidden(
					'Your IP address is not whitelisted. Please contact your administrator for further assistance.',
					{
						status: false,
						message: 'Your IP address is not whitelisted. Please contact your administrator for further assistance.',
					}
				)
			);
		}

		// Email blocking check (merchant-level restrictemail config)
		const restrictedEmails = merchantDetails?.monitoring?.restrictemail || [];
		if (restrictedEmails.length > 0 && req.body?.customer_email) {
			const customerEmail = String(req.body.customer_email).trim().toLowerCase();
			const blockedEmail = restrictedEmails.find(
				(item) => item?.value && String(item.value).trim().toLowerCase() === customerEmail
			);
			if (blockedEmail) {
				await enrichLogWithOrder(
					order,
					res,
					{ email_blocked: true },
					undefined,
					StepStatus.EMAIL_BLOCKED,
					logType.error
				);
				return next(
					ApiError.forbidden(
						'Your email address is blocked. Please contact your administrator for further assistance.',
						{
							status: false,
							message: 'Your email address is blocked. Please contact your administrator for further assistance.',
						}
					)
				);
			}
		}

		// Mobile number blocking check (merchant-level restrictmobilenumber config)
		// The stored value may be in international format ("+91 9822143222") while the
		// request may send the number with or without country code/separators — both
		// are normalized to digits and matched (exact or country-code suffix).
		const restrictedMobiles = merchantDetails?.monitoring?.restrictmobilenumber || [];
		if (
			restrictedMobiles.length > 0 &&
			req.body?.customer_mobile &&
			isMobileNumberBlocked(req.body.customer_mobile, restrictedMobiles)
		) {
			await enrichLogWithOrder(
				order,
				res,
				{ mobile_blocked: true },
				undefined,
				StepStatus.MOBILE_BLOCKED,
				logType.error
			);
			return next(
				ApiError.forbidden('Your mobile number is blocked. Please contact your administrator for further assistance.', {
					status: false,
					message: 'Your mobile number is blocked. Please contact your administrator for further assistance.',
				})
			);
		}

		// Domain blocking check (merchant-level restrictdomain config)
		// The client sends its origin/domain via the X-Client-Origin header
		// (e.g. "https://google.com" or "google.com") — normalize both sides
		// (scheme, www., subdomain) before matching.
		const restrictedDomains = merchantDetails?.monitoring?.restrictdomain || [];
		const clientOrigin = req.headers['x-client-origin'];
		if (restrictedDomains.length > 0 && clientOrigin && isDomainBlocked(clientOrigin, restrictedDomains)) {
			await enrichLogWithOrder(
				order,
				res,
				{ domain_blocked: extractDomain(clientOrigin) },
				undefined,
				StepStatus.DOMAIN_BLOCKED,
				logType.error
			);
			return next(
				ApiError.forbidden('Your domain is blocked. Please contact your administrator for further assistance.', {
					status: false,
					message: 'Your domain is blocked. Please contact your administrator for further assistance.',
				})
			);
		}

		// User country blocking check (merchant-level restrictusercountry config)
		// geoip.lookup returns an ISO-2 code (e.g. "IN"). The value stored in
		// monitoring.restrictusercountry may be either the ISO-2 code (e.g. "IN")
		// or the full country name (e.g. "India") — normalize and match both.
		const restrictedCountries = merchantDetails?.monitoring?.restrictusercountry || [];
		if (restrictedCountries.length > 0) {
			let clientIP =
				req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
				req.connection?.remoteAddress ||
				req.socket?.remoteAddress;
			if (clientIP === '::1' || clientIP === '::ffff:127.0.0.1') clientIP = '127.0.0.1';
			else if (clientIP?.startsWith('::ffff:')) clientIP = clientIP.replace('::ffff:', '');
			let geoData = null;
			try {
				geoData = clientIP ? geoip.lookup(clientIP) : null;
			} catch (lookupErr) {
				geoData = null; // fail-open: never block on a geo lookup failure
			}
			const geoIsoCode = geoData?.country ? String(geoData.country).toUpperCase() : '';
			const geoCountryName = geoIsoCode ? lookup.byIso(geoIsoCode)?.country : undefined;
			if (geoData?.country) {
				const blockedCountry = restrictedCountries.find((item) => {
					const restrictedValue = String(item?.value || '')
						.trim()
						.toUpperCase();
					return (
						!!restrictedValue &&
						(restrictedValue === geoIsoCode || (geoCountryName && restrictedValue === geoCountryName.toUpperCase()))
					);
				});
				if (blockedCountry) {
					await enrichLogWithOrder(
						order,
						res,
						{ country_blocked: geoData.country, country_name: geoCountryName || '' },
						undefined,
						StepStatus.USER_COUNTRY_BLOCKED,
						logType.error
					);
					return next(
						ApiError.forbidden('Your country is blocked. Please contact your administrator for further assistance.', {
							status: false,
							message: 'Your country is blocked. Please contact your administrator for further assistance.',
						})
					);
				}
			}
		}

		const { amount } = req.body;

		// Validate merchant services and minimum amount
		const validationError = await validateMerchantServicesAndAmount(req, merchantDetails, amount, order, res, next);
		if (validationError) return;

		req.body.merchant = {
			id:
				merchantDetails._id instanceof mongoose.Types.ObjectId
					? merchantDetails._id.toString()
					: String(merchantDetails._id),
			name: merchantDetails.name,
			mid: req.headers.mid,
			basecurrency: merchantDetails.basecurrency,
			whitelabel_id: merchantDetails.whitelabel_id,
			enable_hash_validation: merchantDetails.enable_hash_validation || '',
			hash_secret: merchantDetails.hash_secret || '',
			hash_payload: merchantDetails.hash_payload || '',
			allow_refund: merchantDetails.allow_refund,
			acquirers: merchantDetails.acquirers,
			payout_acquirers: merchantDetails.payout_acquirers,
		};

		return next();
	} catch (err) {
		//log
		console.error('Error in validateMerchant:', err);
		await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
		return next(ApiError.internal(undefined, err));
	}
};

const simpleValidateMerchant = async (req, res, next) => {
	const identifier = req.body?.identifier;
	const order = {
		_id: identifier || undefined,
		merchant_order_token: req.body?.merchant_order_token || identifier,
		trans_id: identifier || undefined,
		amount: req.body?.amount,
		curr_code: req.body?.curr_code,
		merchant: { mid: req.headers.mid },
	};
	try {
		const { mid, password } = req.headers;
		if (!mid || !password) {
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MID_REQUIRED, logType.error);
			return next(
				ApiError.unauthorized('Unauthorized request', {
					status: false,
					message: 'Unauthorized request',
				})
			);
		}
		const checkmerchant = await Merchant.findOne(
			{ mid, password, status: 'A' },
			{
				name: 1,
				is_qr_code: 1,
				services: 1,
				is_bank_transfer: 1,
				min_bank_transfer_amt: 1,
				whitelabel_id: 1,
				basecurrency: 1,
				status: 1,
				_id: 1,
				mid: 1,
				monitoring: 1,
				mask_status_response: 1,
				skip_status_check_rate_limit: 1,
			}
		).lean();
		if (checkmerchant) {
			// IP Whitelisting check
			const whitelist = checkmerchant?.monitoring?.whitelistipaddress || [];
			if (whitelist.length > 0) {
				let clientIP =
					req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
					req.connection?.remoteAddress ||
					req.socket?.remoteAddress;
				if (clientIP === '::1' || clientIP === '::ffff:127.0.0.1') clientIP = '127.0.0.1';
				else if (clientIP?.startsWith('::ffff:')) clientIP = clientIP.replace('::ffff:', '');
				const activeIPs = whitelist.filter((e) => (e.status || 'Active') === 'Active');
				const inactiveIPs = whitelist.filter((e) => e.status === 'Inactive');
				const isBlocked = inactiveIPs.some((entry) => isIPInWhitelist(clientIP, entry));
				const isAllowed = activeIPs.length === 0 || activeIPs.some((entry) => isIPInWhitelist(clientIP, entry));
				// Second check, only once the first has passed: the X-Client-Ip-Address header IP. An address the list does not
				// mention is skipped; only a blocked (Inactive) entry or a value that is not an IP rejects.
				const clientIpHeader = isBlocked || !isAllowed ? undefined : getClientIpHeader(req);
				if (isBlocked || !isAllowed || (clientIpHeader && isClientIpHeaderRejected(clientIpHeader, whitelist))) {
					await enrichLogWithOrder(
						order,
						res,
						{ clientIP, clientIpHeader },
						undefined,
						StepStatus.IP_NOT_WHITELISTED,
						logType.error
					);
					return next(
						ApiError.forbidden(
							'Your IP address is not whitelisted. Please contact your administrator for further assistance.',
							{
								status: false,
								message:
									'Your IP address is not whitelisted. Please contact your administrator for further assistance.',
							}
						)
					);
				}
			}

			req.body = req.body || {};
			req.body.merchant = {
				id: checkmerchant._id,
				name: checkmerchant.name,
				mid: req.headers.mid,
				basecurrency: checkmerchant.basecurrency,
				whitelabel_id: checkmerchant.whitelabel_id,
				mask_status_response: checkmerchant.mask_status_response || false,
				// Strict: only a stored true skips the status-check limit (see modules/order/statusCheckLimit.js).
				skip_status_check_rate_limit: checkmerchant.skip_status_check_rate_limit === true,
			};
			return next();
		} else {
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
			return next(
				ApiError.unauthorized('Unauthorized request', {
					status: false,
					message: 'Unauthorized request',
				})
			);
		}
	} catch (err) {
		console.error('Error in simpleValidateMerchant:', err);
		return next(ApiError.internal('Internal server error', err));
	}
};

const validateMerchantWithCache = async (req, res, next) => {
	const identifier = req.body.identifier;
	const order = {
		_id: identifier || undefined,
		merchant_order_token: req.body.merchant_order_token || identifier,
		trans_id: identifier || undefined,
		amount: req.body.amount,
		curr_code: req.body.curr_code,
		merchant: { mid: req.headers.mid },
	};
	try {
		const { mid, password } = req.headers;

		if (!mid) {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MID_REQUIRED, logType.error);
			return next(ApiError.badRequest('Missing mid in request headers.'));
		}
		if (!password) {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.PASSWORD_REQUIRED, logType.error);
			return next(ApiError.badRequest('Missing password in request headers.'));
		}

		// Step 1: Authenticate and get the merchant's _id, ensure active status.
		const authenticatedMerchant = await Merchant.findOne({ mid, password, status: 'A' }, { _id: 1 }).lean();

		if (!authenticatedMerchant) {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
			return next(ApiError.unauthorized('Unauthorized request (invalid credentials or inactive merchant).'));
		}
		const merchantId = authenticatedMerchant._id;

		// Step 2: Try to get other merchant details from cache.
		// Using 'mid' in cache key for potential ease of external invalidation if 'mid' is primary identifier.
		const merchantDetailsCacheKey = `merchant_details_${mid}`;
		let merchantDetails = getCache(merchantDetailsCacheKey);

		// Step 3: Validate cached details if found.
		if (merchantDetails) {
			// Cache Hit: Verify consistency.
			// Cached _id must match authenticated _id, and status should be 'A'.
			if (merchantDetails._id.toString() !== merchantId.toString() || merchantDetails.status !== 'A') {
				console.warn(
					`Cache inconsistency for mid ${mid}. Auth ID: ${merchantId}, Cached ID: ${merchantDetails._id}, Cached Status: ${merchantDetails.status}. Refreshing cache.`
				);
				deleteCache(merchantDetailsCacheKey);
				merchantDetails = null;
			}
		}

		// Step 4: Fetch from DB if cache miss, stale, or inconsistent.
		if (!merchantDetails) {
			merchantDetails = await Merchant.findOne(
				{ _id: merchantId, status: 'A' },
				{
					name: 1,
					is_qr_code: 1,
					services: 1,
					is_bank_transfer: 1,
					min_bank_transfer_amt: 1,
					whitelabel_id: 1,
					basecurrency: 1,
					status: 1,
					_id: 1,
					mid: 1,
					monitoring: 1,
				}
			).lean();

			if (!merchantDetails) {
				console.error(
					`Data inconsistency: Merchant with _id ${merchantId} (mid: ${mid}) authenticated but details not found or inactive upon re-fetch.`
				);
				await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
				return next(ApiError.internal('Merchant data inconsistency. Please try again.'));
			}
			// Store the fetched (non-sensitive) details in cache.
			setCache(merchantDetailsCacheKey, merchantDetails, MERCHANT_DETAILS_CACHE_TTL_SECONDS);
		}

		// IP Whitelisting check
		const whitelist = merchantDetails?.monitoring?.whitelistipaddress || [];
		if (whitelist.length > 0) {
			let clientIP =
				req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
				req.connection?.remoteAddress ||
				req.socket?.remoteAddress;
			if (clientIP === '::1' || clientIP === '::ffff:127.0.0.1') clientIP = '127.0.0.1';
			else if (clientIP?.startsWith('::ffff:')) clientIP = clientIP.replace('::ffff:', '');
			const activeIPs = whitelist.filter((e) => (e.status || 'Active') === 'Active');
			const inactiveIPs = whitelist.filter((e) => e.status === 'Inactive');
			const isBlocked = inactiveIPs.some((entry) => isIPInWhitelist(clientIP, entry));
			const isAllowed = activeIPs.length === 0 || activeIPs.some((entry) => isIPInWhitelist(clientIP, entry));
			// Second check, only once the first has passed: the X-Client-Ip-Address header IP. An address the list does not
			// mention is skipped; only a blocked (Inactive) entry or a value that is not an IP rejects.
			const clientIpHeader = isBlocked || !isAllowed ? undefined : getClientIpHeader(req);
			if (isBlocked || !isAllowed || (clientIpHeader && isClientIpHeaderRejected(clientIpHeader, whitelist))) {
				await enrichLogWithOrder(
					order,
					res,
					{ clientIP, clientIpHeader },
					undefined,
					StepStatus.IP_NOT_WHITELISTED,
					logType.error
				);
				return next(
					ApiError.forbidden(
						'Your IP address is not whitelisted. Please contact your administrator for further assistance.',
						{
							status: false,
							message: 'Your IP address is not whitelisted. Please contact your administrator for further assistance.',
						}
					)
				);
			}
		}

		const { merchant_order_token, amount } = req.body;

		const existingOrder = await Order.findOne({
			'merchant.id': merchantDetails._id,
			merchant_order_token,
		});

		if (existingOrder) {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.INTENT_DUPLICATE_ORDER, logType.error);
			return next(ApiError.conflict('Duplicate request'));
		}

		// Validate merchant services and minimum amount
		const validationError = await validateMerchantServicesAndAmount(req, merchantDetails, amount, order, res, next);
		if (validationError) return;

		req.body.merchant = {
			id: merchantDetails._id,
			name: merchantDetails.name,
			mid: req.headers.mid,
			basecurrency: merchantDetails.basecurrency,
			whitelabel_id: merchantDetails.whitelabel_id,
		};

		return next();
	} catch (err) {
		//log
		console.error('Error in validateMerchant:', err);
		await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
		return next(ApiError.internal(undefined, err));
	}
};

// Middleware to validate merchant using HMAC-based hash validation (or fallback to password)
// Helper: build payload string from payload definition
const buildPayloadFromDef = (body = {}, payloadDef = '', mid = '', password = '', secretKey = '') => {
	if (!payloadDef) return '';
	const keys = payloadDef.split('|').map((k) => k.trim());
	return keys
		.map((key) => {
			const lk = key.toLowerCase();
			if (lk === 'mid') return mid || '';
			if (lk === 'password') return password || '';
			if (lk === 'secret_key') return secretKey;
			const foundKey = Object.keys(body).find((bk) => bk.toLowerCase() === lk);
			return foundKey ? body[foundKey] : '';
		})
		.join('|');
};

// Helper: log and return an unauthorized error via next
const respondUnauthorized = async (order, res, next, stepStatus, message, details) => {
	await enrichLogWithOrder(order, res, undefined, undefined, stepStatus, logType.error);
	return next(ApiError.unauthorized(message, details));
};

const validateMerchantHash = async (req, res, next) => {
	const order = {
		merchant_order_token: req.body.merchant_order_token,
		amount: req.body.amount,
		curr_code: req.body.curr_code,
		merchant: { mid: req.headers.mid },
	};

	try {
		const { mid, password } = req.headers;
		const merchantInfo = req.body?.merchant || {};

		if (merchantInfo.enable_hash_validation && merchantInfo.enable_hash_validation !== '') {
			const secretKey = merchantInfo.hash_secret || '';
			const payloadDef = merchantInfo.hash_payload || '';

			if (!secretKey) {
				return await respondUnauthorized(
					order,
					res,
					next,
					StepStatus.MERCHANT_HASH_SECRET_KEY_NOT_CONFIGURED,
					'Merchant hash validation enabled but no hash secret key configured',
					{ status: false, message: 'Merchant hash validation enabled but no hash_secret configured' }
				);
			}

			if (!req.body.hash) {
				return await respondUnauthorized(
					order,
					res,
					next,
					StepStatus.MERCHANT_HASH_NOT_PROVIDED,
					'Missing hash in request body for hash validation.',
					{ status: false, message: 'Missing hash in request body for hash validation' }
				);
			}

			const payload = buildPayloadFromDef(req.body, payloadDef, mid, password, secretKey);
			const computed = generateHashFromPayload({ payload, secretKey });

			if (computed !== String(req.body.hash || '')) {
				return await respondUnauthorized(order, res, next, StepStatus.MERCHANT_INVALID_HASH, 'Invalid HASH.', {
					status: false,
					message: 'Invalid HASH',
				});
			}
		}

		return next();
	} catch (err) {
		console.error('Error in validateMerchantHash:', err);
		await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
		return next(ApiError.internal(undefined, err));
	}
};

const offerCheck = (req, res, next) => {
	if (req.headers.mid) {
		return simpleValidateMerchant(req, res, next);
	}
	next();
};

const validateProcessOrder = async (req, res, next) => {
	const { processOrderSchema } = require('../schema/processOrder.js');

	const parsed = processOrderSchema.safeParse(req.body ?? {});

	if (!parsed.success) {
		const errors = formatZodErrors(parsed.error);
		await enrichLogWithOrder(
			{ merchant_order_token: req.body.payment_token },
			res,
			req.body,
			errors,
			StepStatus.PAYMENT_CAPTURE_INVALID_BODY,
			logType.error
		);
		return next(ApiError.badRequest('Validation error', errors));
	}

	req.body = parsed.data;
	next();
};

const validateReconTxn = async (req, res, next) => {
	// Accept either a raw array or the wrapped { transactions: [...] } format
	const body = Array.isArray(req.body) ? { transactions: req.body } : (req.body ?? {});

	const result = reconBulkSchema.safeParse(body);

	if (!result.success) {
		const errors = formatZodErrors(result.error);
		return next(ApiError.badRequest('Validation error', errors));
	}

	// Normalize so the service always sees { transactions: [...] }
	req.body = result.data;
	next();
};

module.exports = {
	bypassIpWhitelist,
	validateIntent,
	validateMerchant,
	simpleValidateMerchant,
	validateMerchantWithCache,
	validateMerchantHash,
	offerCheck,
	validateProcessOrder,
	validateReconTxn,
};
