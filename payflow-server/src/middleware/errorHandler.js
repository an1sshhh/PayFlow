const config = require('../config.js');
const ApiError = require('../core/ApiError.js');
const { ApiResponse } = require('../core/ApiResponse.js');
const { isDuplicateKeyError } = require('../database/index.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { HttpStatus } = require('../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../types/errorCodes.js');
const { StepStatus } = require('../types/stepStatus.js');

/** 404 for every request no route answered. Mount after all routers. */
function notFoundHandler(req, res, next) {
	next(ApiError.notFound(`Route ${req.method} ${req.originalUrl.split('?')[0]} not found`, ErrorCodes.ROUTE_NOT_FOUND));
}

/** Maps errors that are not ApiError (body parser, Mongoose, MongoDB) to the ApiError they mean. */
function normalizeError(error) {
	if (ApiError.isApiError(error)) return error;

	// express.json(): malformed JSON / body too large
	if (error?.type === 'entity.parse.failed') {
		return ApiError.badRequest('The request body is not valid JSON', ErrorCodes.BAD_REQUEST);
	}
	if (error?.type === 'entity.too.large') {
		return new ApiError(HttpStatus.PAYLOAD_TOO_LARGE, 'The request body is too large', ErrorCodes.PAYLOAD_TOO_LARGE);
	}
	if (error?.type === 'encoding.unsupported' || error?.type === 'charset.unsupported') {
		return new ApiError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'Unsupported content encoding', ErrorCodes.BAD_REQUEST);
	}

	// Anything else the body parser or the router refused as the client's fault: too many form fields,
	// a path that cannot be decoded, a request that was cut off ...
	const status = error?.status ?? error?.statusCode;
	const refused = error?.expose === true || error?.name === 'URIError';
	if (refused && Number.isInteger(status) && status >= 400 && status < 500) {
		const code = status === HttpStatus.PAYLOAD_TOO_LARGE ? ErrorCodes.PAYLOAD_TOO_LARGE : ErrorCodes.BAD_REQUEST;
		return new ApiError(status, 'The request could not be read', code);
	}

	// A malformed id in a path or filter
	if (error?.name === 'CastError') {
		return ApiError.badRequest(`Invalid value for "${error.path}"`, ErrorCodes.VALIDATION_ERROR, {
			issues: [{ path: error.path, message: 'invalid value' }],
		});
	}

	// A unique index said no and the service did not translate it
	if (isDuplicateKeyError(error)) {
		return ApiError.conflict('A resource with the same unique value already exists', ErrorCodes.CONFLICT);
	}

	return null;
}

/**
 * 5xx error codes that are an expected, handled answer of the platform rather than a fault: they
 * are logged at warn like any other handled error, not as UNHANDLED_ERROR.
 *  - GATEWAY_NOT_CONFIGURED: no acquirer has credentials (Razorpay keys not set) - an operator
 *    task, not a crash.
 *  - GATEWAY_UNAVAILABLE: the acquirer could not be reached to verify a merchant's credentials
 *    (nothing was saved; the caller tries again).
 */
const EXPECTED_SERVER_ERROR_CODES = new Set([ErrorCodes.GATEWAY_NOT_CONFIGURED, ErrorCodes.GATEWAY_UNAVAILABLE]);

/** @returns {boolean} true when an ApiError is a deliberate answer (4xx, or a 5xx listed above) */
function isExpectedApiError(apiError) {
	return apiError.statusCode < HttpStatus.INTERNAL_SERVER_ERROR || EXPECTED_SERVER_ERROR_CODES.has(apiError.code);
}

/**
 * Logs an error the handler answers with an ApiError:
 *  - 4xx                         -> info  REQUEST_REJECTED (the client's request was refused)
 *  - an expected 5xx (see above) -> warn  REQUEST_REJECTED
 *  - any other 5xx               -> error UNHANDLED_ERROR, with the stack
 */
function logHandledError(apiError, original, req) {
	const data = {
		reqId: req.requestId,
		merchantId: req.merchantId,
		// A body the parser refused has no request line: this line names the endpoint.
		apiEndPoint: `${req.method} ${req.originalUrl.split('?')[0]}`,
		statusCode: apiError.statusCode,
	};
	if (isExpectedApiError(apiError)) {
		const level = apiError.statusCode < HttpStatus.INTERNAL_SERVER_ERROR ? 'info' : 'warn';
		AppLogger[level](
			{ ...data, step: StepStatus.REQUEST_REJECTED },
			{ code: apiError.code, message: apiError.message, details: apiError.details }
		);
		return;
	}
	AppLogger.error(
		{ ...data, step: StepStatus.UNHANDLED_ERROR },
		{ code: apiError.code, message: apiError.message, details: apiError.details, stack: original?.stack }
	);
}

/**
 * Logs an error and gives the ApiError it is answered with.
 * @returns {ApiError} an unknown error becomes a generic 500 INTERNAL_ERROR
 */
function resolveError(error, req) {
	const normalized = normalizeError(error);
	if (normalized) {
		logHandledError(normalized, error, req);
		return normalized;
	}

	AppLogger.error(
		{ step: StepStatus.UNHANDLED_ERROR, reqId: req.requestId, merchantId: req.merchantId, statusCode: 500 },
		{ name: error?.name, message: error?.message, stack: error?.stack }
	);
	const details = config.isProd ? null : { name: error?.name, message: error?.message };
	return ApiError.internal('Internal Server Error', ErrorCodes.INTERNAL_ERROR, details);
}

/**
 * The terminal Express error handler - the ONLY place an error response is written, except the HTML
 * pages of /checkout (modules/checkout/controller.js renderError).
 * Controllers `throw ApiError.x(...)` inside try/catch and call `next(error)`.
 *
 *  - ApiError            -> its status, message, code and details (logged by logHandledError:
 *                           expected ones at info / warn, real faults at error)
 *  - known foreign error -> the ApiError it means (see normalizeError)
 *  - anything else       -> 500 INTERNAL_ERROR with a generic message; the real error goes to the
 *                           log (with the request id), never to the client
 */
// eslint-disable-next-line no-unused-vars
function apiErrorHandler(error, req, res, next) {
	if (res.headersSent) {
		return next(error);
	}
	return ApiResponse.error(res, resolveError(error, req));
}

module.exports = { apiErrorHandler, notFoundHandler, normalizeError, resolveError, isExpectedApiError };
