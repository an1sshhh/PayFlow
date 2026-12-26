const { rateLimit } = require('express-rate-limit');

const { rateLimitConfig } = require('../config.js');
const ApiError = require('../core/ApiError.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { HttpStatus } = require('../types/enums/httpStatusCode.js');

// Throughput ceiling, counted per client IP. Driven by
// RATE_LIMIT_WINDOW_MS / RATE_LIMIT_MAX_REQUESTS in .env via config.js;
// defaults to 200 requests per 1 second window. The ceiling must never be
// raised without sign-off.
const { windowMs: WINDOW_MS, maxRequests: MAX_REQUESTS } = rateLimitConfig;

const TOO_MANY_REQUESTS_MESSAGE = 'Too many requests, please try again later';

// Container liveness/readiness probes must never be throttled, otherwise a
// traffic spike would also get the instance killed by the orchestrator.
const UNTHROTTLED_PATHS = ['/health'];

/**
 * Resolves the counter key for a request.
 *
 * `trust proxy` is `true` app-wide, so `req.ip` is the left-most
 * `X-Forwarded-For` entry when the header is present. Falls back to the socket
 * address for direct connections.
 */
const resolveClientKey = (req) => req.ip || req.socket?.remoteAddress || 'UNKNOWN_IP';

const isUnthrottledPath = (req) =>
	UNTHROTTLED_PATHS.some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`));

/**
 * Terminal handler for a request that breached the ceiling. Emits a dedicated
 * Kibana entry (step `RATE_LIMIT_EXCEEDED`) and hands a 429 ApiError to the
 * global `apiErrorHandler` so the response keeps the standard envelope.
 */
const buildRateLimitExceededHandler = (limit, windowMs) => (req, res, next) => {
	const clientKey = resolveClientKey(req);

	AppLogger.error(
		{
			step: 'RATE_LIMIT_EXCEEDED',
			reqId: req.requestId || '',
			apiEndPoint: req.originalUrl,
			status: 'RATE_LIMITED',
			statusCode: HttpStatus.TOO_MANY_REQUESTS,
			timestamp: new Date().toISOString(),
			userAgent: {
				agent: req.headers['user-agent'] || 'Unknown User Agent',
				ipAddress: clientKey,
			},
			extraData: {
				method: req.method,
				limit,
				windowMs,
				hits: req.rateLimit?.used,
			},
		},
		{ message: TOO_MANY_REQUESTS_MESSAGE }
	);

	next(
		ApiError.tooManyRequests(TOO_MANY_REQUESTS_MESSAGE, {
			status: false,
			message: TOO_MANY_REQUESTS_MESSAGE,
		})
	);
};

/**
 * Builds an IP-based rate limiter. Exported so tests can exercise the exact
 * production behaviour with a smaller window/limit; app code should use the
 * pre-built `apiRateLimiter`.
 */
const createRateLimiter = ({ limit = MAX_REQUESTS, windowMs = WINDOW_MS } = {}) =>
	rateLimit({
		windowMs,
		limit,
		standardHeaders: 'draft-7', // RateLimit + RateLimit-Policy headers
		legacyHeaders: false, // no X-RateLimit-* headers
		statusCode: HttpStatus.TOO_MANY_REQUESTS,
		keyGenerator: resolveClientKey,
		skip: isUnthrottledPath,
		handler: buildRateLimitExceededHandler(limit, windowMs),
		// `trust proxy` is intentionally `true` here (upstream LB terminates TLS),
		// so silence the two advisory checks that only restate that fact.
		validate: { trustProxy: false, xForwardedForHeader: false },
	});

const apiRateLimiter = createRateLimiter();

module.exports = {
	apiRateLimiter,
	createRateLimiter,
	MAX_REQUESTS,
	WINDOW_MS,
	TOO_MANY_REQUESTS_MESSAGE,
};
