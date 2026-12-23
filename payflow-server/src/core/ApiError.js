const { HttpStatus, HttpStatusMessages, HttpStatusTypes } = require('../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../types/errorCodes.js');

/**
 * The only error type that reaches the client with its own status and message.
 *
 *   throw ApiError.notFound('Payment not found', ErrorCodes.NOT_FOUND, { resource: 'Payment', id });
 *
 * The terminal `apiErrorHandler` turns it into the response envelope:
 *   { status: false, message, data: null, error: { code, type, details } }
 *
 *   code    = specific machine readable reason (src/types/errorCodes.js); defaults to `type`
 *   type    = category derived from the HTTP status (BAD_REQUEST, NOT_FOUND, CONFLICT, ...)
 *   details = optional object with structured context for the caller
 *   headers = optional response headers (e.g. Retry-After)
 */
class ApiError extends Error {
	constructor(statusCode, message, code, details, headers) {
		super(message ?? HttpStatusMessages[statusCode] ?? 'Error');
		Object.setPrototypeOf(this, new.target.prototype);
		this.name = this.constructor.name;
		this.statusCode = statusCode;
		this.type = HttpStatusTypes[statusCode] ?? 'INTERNAL_SERVER_ERROR';
		this.code = code ?? this.type;
		this.details = details ?? null;
		this.headers = headers ?? null;
		this.isApiError = true;
	}

	static badRequest(message = HttpStatusMessages[HttpStatus.BAD_REQUEST], code = ErrorCodes.BAD_REQUEST, details) {
		return new ApiError(HttpStatus.BAD_REQUEST, message, code, details);
	}

	/** 400 with code VALIDATION_ERROR; pass the `details` returned by a src/schema validator. */
	static validation(message = 'Request validation failed', details) {
		return new ApiError(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, details);
	}

	static unauthorized(
		message = HttpStatusMessages[HttpStatus.UNAUTHORIZED],
		code = ErrorCodes.UNAUTHENTICATED,
		details
	) {
		return new ApiError(HttpStatus.UNAUTHORIZED, message, code, details);
	}

	static forbidden(message = HttpStatusMessages[HttpStatus.FORBIDDEN], code = ErrorCodes.FORBIDDEN, details) {
		return new ApiError(HttpStatus.FORBIDDEN, message, code, details);
	}

	static notFound(message = HttpStatusMessages[HttpStatus.NOT_FOUND], code = ErrorCodes.NOT_FOUND, details) {
		return new ApiError(HttpStatus.NOT_FOUND, message, code, details);
	}

	static conflict(message = HttpStatusMessages[HttpStatus.CONFLICT], code = ErrorCodes.CONFLICT, details) {
		return new ApiError(HttpStatus.CONFLICT, message, code, details);
	}

	static unprocessableEntity(
		message = HttpStatusMessages[HttpStatus.UNPROCESSABLE_ENTITY],
		code = ErrorCodes.UNPROCESSABLE,
		details
	) {
		return new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, message, code, details);
	}

	static tooManyRequests(
		message = HttpStatusMessages[HttpStatus.TOO_MANY_REQUESTS],
		code = ErrorCodes.RATE_LIMITED,
		details,
		headers
	) {
		return new ApiError(HttpStatus.TOO_MANY_REQUESTS, message, code, details, headers);
	}

	static internal(
		message = HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
		code = ErrorCodes.INTERNAL_ERROR,
		details
	) {
		return new ApiError(HttpStatus.INTERNAL_SERVER_ERROR, message, code, details);
	}

	static notImplemented(
		message = HttpStatusMessages[HttpStatus.NOT_IMPLEMENTED],
		code = ErrorCodes.NOT_IMPLEMENTED,
		details
	) {
		return new ApiError(HttpStatus.NOT_IMPLEMENTED, message, code, details);
	}

	static badGateway(message = HttpStatusMessages[HttpStatus.BAD_GATEWAY], code = ErrorCodes.GATEWAY_ERROR, details) {
		return new ApiError(HttpStatus.BAD_GATEWAY, message, code, details);
	}

	static serviceUnavailable(
		message = HttpStatusMessages[HttpStatus.SERVICE_UNAVAILABLE],
		code = ErrorCodes.SERVICE_UNAVAILABLE,
		details
	) {
		return new ApiError(HttpStatus.SERVICE_UNAVAILABLE, message, code, details);
	}

	/**
	 * Builds the error for a failed service result `{ success: false, statusCode, message, code?, details? }`.
	 * Controllers: `if (!result.success) throw ApiError.fromResult(result);`
	 */
	static fromResult(result) {
		const statusCode = Number.isInteger(result?.statusCode) ? result.statusCode : HttpStatus.INTERNAL_SERVER_ERROR;
		const fallbackCode = statusCode >= 500 ? ErrorCodes.INTERNAL_ERROR : undefined;
		return new ApiError(statusCode, result?.message, result?.code ?? fallbackCode, result?.details, result?.headers);
	}

	/** @returns {boolean} true for ApiError instances (also across module boundaries) */
	static isApiError(error) {
		return Boolean(error) && (error instanceof ApiError || error.isApiError === true);
	}
}

module.exports = ApiError;
