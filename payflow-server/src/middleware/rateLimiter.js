const { ipKeyGenerator, rateLimit } = require('express-rate-limit');

const config = require('../config.js');
const ApiError = require('../core/ApiError.js');
const { isKnownLoginNetwork } = require('../database/dbo/userDBO.js');
const { validateLogin } = require('../schema/auth.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { sha256Hex } = require('../shared/utils/crypto.js');
const { IPV6_CLIENT_PREFIX } = require('../shared/utils/network.js');
const { ErrorCodes } = require('../types/errorCodes.js');
const { StepStatus } = require('../types/stepStatus.js');

const TOO_MANY_REQUESTS_MESSAGE = 'Too many requests, please try again later';

// Liveness / readiness probes must never be throttled.
const UNTHROTTLED_PREFIXES = ['/health'];

const isUnthrottled = (req) => {
	const path = `${req.baseUrl}${req.path}`;
	return UNTHROTTLED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
};

/**
 * Builds a limiter, per client (IP) unless `keyGenerator` says otherwise. A breach is logged
 * (RATE_LIMIT_EXCEEDED) and answered with 429 RATE_LIMITED through the standard error envelope,
 * with a `Retry-After` header: the seconds until the caller's window ends. Limiters are switched off while tests run (config.rateLimit.enabled).
 *
 * @param {{ windowMs?: number, max?: number, name?: string,
 *           keyGenerator?: (req: import('express').Request) => string|Promise<string>,
 *           skip?: (req: import('express').Request) => boolean,
 *           skipSuccessfulRequests?: boolean, rateLimitHeaders?: boolean }} [options]
 *        skip: requests this limiter ignores; rateLimitHeaders: send `RateLimit-*` (default true)
 * @returns {import('express').RequestHandler}
 */
function createRateLimiter(options = {}) {
	const windowMs = options.windowMs ?? config.rateLimit.windowMs;
	const max = options.max ?? config.rateLimit.max;
	const name = options.name ?? 'api';

	return rateLimit({
		windowMs,
		limit: max,
		standardHeaders: options.rateLimitHeaders === false ? false : 'draft-7',
		legacyHeaders: false,
		...(options.keyGenerator ? { keyGenerator: options.keyGenerator } : {}),
		skipSuccessfulRequests: options.skipSuccessfulRequests === true,
		skip: (req) => !config.rateLimit.enabled || isUnthrottled(req) || options.skip?.(req) === true,
		handler: (req, res, next) => {
			const resetAt = req.rateLimit?.resetTime?.getTime() ?? Date.now() + windowMs;
			const retryAfterSec = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
			AppLogger.warn(
				{
					step: StepStatus.RATE_LIMIT_EXCEEDED,
					reqId: req.requestId,
					merchantId: req.merchantId ?? undefined,
					apiEndPoint: `${req.method} ${req.originalUrl.split('?')[0]}`,
				},
				{ limiter: name, ip: req.ip, limit: max, windowMs }
			);
			next(
				ApiError.tooManyRequests(
					TOO_MANY_REQUESTS_MESSAGE,
					ErrorCodes.RATE_LIMITED,
					{ limit: max, windowMs },
					{ 'Retry-After': String(retryAfterSec) }
				)
			);
		},
	});
}

/** Global limiter, every path but /health (RATE_LIMIT_MAX per RATE_LIMIT_WINDOW_MS, per IP). */
const apiRateLimiter = createRateLimiter({ name: 'api' });

/**
 * Per-MERCHANT limiter of the merchant API, after validateMerchant: one merchant cannot use up the
 * platform from many addresses (RATE_LIMIT_MERCHANT_MAX per RATE_LIMIT_WINDOW_MS). The `RateLimit-*`
 * headers stay those of the global limiter.
 */
const merchantRateLimiter = createRateLimiter({
	name: 'merchant',
	max: config.rateLimit.merchantMax,
	keyGenerator: (req) => req.merchantId,
	rateLimitHeaders: false,
});

/** Strict limiter for credential endpoints: login, refresh (AUTH_RATE_LIMIT_MAX per window). */
const authRateLimiter = createRateLimiter({ name: 'auth', max: config.rateLimit.authMax });

/**
 * The email of a sign-in request that will reach the password check (validated and normalized
 * exactly like the controller does), or null for a request that fails validation (400, no password
 * is checked, so it cannot guess one and never counts against an account).
 */
function loginEmail(req) {
	const validation = validateLogin(req.body);
	return validation.success ? validation.data.email : null;
}

/**
 * The limiter key of a sign-in: a SHA-256 of the normalized email (fixed size, whatever was sent),
 * or of email + client network when the user signed in successfully from that network before
 * (User.knownLoginNetworks). Failures from anywhere else therefore never lock the user out of the
 * networks they really sign in from; their own failures there are still counted, in that bucket.
 * @param {import('express').Request} req
 * @returns {Promise<string>}
 */
async function loginAccountKey(req) {
	const email = loginEmail(req) ?? '';
	// Same as clientNetwork(): what the login service stores in User.knownLoginNetworks.
	const network = req.ip ? ipKeyGenerator(req.ip, IPV6_CLIENT_PREFIX) : null;
	const known = await isKnownLoginNetwork(email, network);
	return `login:${sha256Hex(known ? `${email}|${network}` : email)}`;
}

/**
 * Per-ACCOUNT limiter of POST /core/auth/login, next to the per-IP one: failed sign-ins for one
 * email are counted whichever addresses they come from (AUTH_ACCOUNT_RATE_LIMIT_MAX failures per
 * AUTH_ACCOUNT_RATE_LIMIT_WINDOW_MS); successful sign-ins and requests that fail validation do not
 * count. Keyed on the email whether or not such a user exists, so the answer never tells which
 * accounts exist. While an account is throttled, a sign-in from a new network is refused even with
 * the right password (so the limiter is no password oracle); from a network the user signed in
 * from before it is not (loginAccountKey).
 */
const loginAccountRateLimiter = createRateLimiter({
	name: 'auth_account',
	max: config.rateLimit.authAccountMax,
	windowMs: config.rateLimit.authAccountWindowMs,
	keyGenerator: loginAccountKey,
	skip: (req) => loginEmail(req) === null,
	skipSuccessfulRequests: true,
});

module.exports = {
	createRateLimiter,
	apiRateLimiter,
	merchantRateLimiter,
	authRateLimiter,
	loginAccountKey,
	loginAccountRateLimiter,
};
