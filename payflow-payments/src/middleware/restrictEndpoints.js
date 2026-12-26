const { isRestrictedEnvironment, restrictedEndpoints, restrictionEnvironment } = require('../config.js');
const ApiError = require('../core/ApiError.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { HttpStatus, HttpStatusMessages } = require('../types/enums/httpStatusCode.js');

/**
 * Normalises a request path so casing, duplicate slashes, a trailing slash or
 * percent-encoding cannot be used to slip past the matcher (Express routing is
 * case-insensitive, so '/TEST' still reaches a '/test' route).
 * @param {string} path - The request path (no query string).
 * @returns {string} The normalised, lower-cased path.
 */
const normalisePath = (path) => {
	let normalised = String(path ?? '');
	try {
		normalised = decodeURIComponent(normalised);
	} catch {
		// Malformed encoding: match on the raw path instead.
	}
	normalised = normalised.toLowerCase().replace(/\/{2,}/g, '/');
	if (normalised.length > 1 && normalised.endsWith('/')) {
		normalised = normalised.slice(0, -1);
	}
	return normalised.startsWith('/') ? normalised : `/${normalised}`;
};

/**
 * Compiles a configured endpoint into an anchored, case-insensitive regex.
 * - '/a/b'   matches '/a/b' and any sub-path ('/a/b/c'), never '/a/bc'.
 * - '/a/*'   matches '/a' and anything below it.
 * - '*' anywhere else matches any run of characters.
 * @param {string} endpoint - The configured endpoint pattern.
 * @returns {RegExp} The compiled matcher.
 */
const compileEndpoint = (endpoint) => {
	const base = normalisePath(endpoint);
	const escaped = base.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
	const prefix = escaped.endsWith('/*') ? escaped.slice(0, -2) : escaped;
	return new RegExp(`^${prefix.replace(/\*/g, '.*')}(?:/.*)?$`, 'i');
};

/**
 * Builds the restriction middleware. Exported so tests can exercise the exact
 * production behaviour with their own environment/endpoint list; app code
 * should use the pre-built `restrictEndpoints`.
 * @param {{ isRestricted?: boolean, endpoints?: string[], environmentName?: string }} [options]
 * @returns {import('express').RequestHandler}
 */
const createRestrictEndpoints = ({
	isRestricted = isRestrictedEnvironment,
	endpoints = restrictedEndpoints,
	environmentName = restrictionEnvironment,
} = {}) => {
	const matchers = endpoints.filter((endpoint) => typeof endpoint === 'string' && endpoint.trim()).map(compileEndpoint);

	if (!isRestricted || matchers.length === 0) {
		return (_req, _res, next) => next();
	}

	return (req, _res, next) => {
		const path = normalisePath(req.path);
		if (!matchers.some((matcher) => matcher.test(path))) {
			return next();
		}

		AppLogger.error(
			{
				step: 'RESTRICTED_ENDPOINT_BLOCKED',
				reqId: req.requestId || '',
				apiEndPoint: req.originalUrl,
				status: 'BLOCKED',
				statusCode: HttpStatus.NOT_FOUND,
				timestamp: new Date().toISOString(),
				userAgent: {
					agent: req.headers['user-agent'] || 'Unknown User Agent',
					ipAddress: req.ip || req.socket?.remoteAddress || 'UNKNOWN_IP',
				},
				extraData: {
					method: req.method,
					environment: environmentName,
				},
			},
			{ message: `Restricted endpoint blocked in ${environmentName}` }
		);

		const message = HttpStatusMessages[HttpStatus.NOT_FOUND];
		return next(ApiError.notFound(message, { status: false, message }));
	};
};

const restrictEndpoints = createRestrictEndpoints();

module.exports = {
	restrictEndpoints,
	createRestrictEndpoints,
	normalisePath,
};
