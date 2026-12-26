const { HttpStatus, HttpStatusMessages } = require('../types/enums/httpStatusCode.js');

class ApiError extends Error {
	constructor(statusCode, message, data, details) {
		super(message);
		this.statusCode = statusCode;
		this.data = data;
		this.details = details;
		Object.setPrototypeOf(this, new.target.prototype); // restore prototype chain
		this.name = this.constructor.name;
	}

	/** Shorthand for throwing common HTTP errors */
	static badRequest(message = HttpStatusMessages[HttpStatus.BAD_REQUEST], data = undefined, details = undefined) {
		return new ApiError(HttpStatus.BAD_REQUEST, message, data, details);
	}

	static unauthorized(message = HttpStatusMessages[HttpStatus.UNAUTHORIZED], data = undefined, details = undefined) {
		return new ApiError(HttpStatus.UNAUTHORIZED, message, data, details);
	}

	static forbidden(message = HttpStatusMessages[HttpStatus.FORBIDDEN], data = undefined, details = undefined) {
		return new ApiError(HttpStatus.FORBIDDEN, message, data, details);
	}

	static notFound(message = HttpStatusMessages[HttpStatus.NOT_FOUND], data = undefined, details = undefined) {
		return new ApiError(HttpStatus.NOT_FOUND, message, data, details);
	}

	static notAcceptable(message = HttpStatusMessages[HttpStatus.NOT_ACCEPTABLE], data = undefined, details = undefined) {
		return new ApiError(HttpStatus.NOT_ACCEPTABLE, message, data, details);
	}

	static conflict(message = HttpStatusMessages[HttpStatus.CONFLICT], data = undefined, details = undefined) {
		return new ApiError(HttpStatus.CONFLICT, message, data, details);
	}

	static preconditionFailed(
		message = HttpStatusMessages[HttpStatus.PRECONDITION_FAILED],
		data = undefined,
		details = undefined
	) {
		return new ApiError(HttpStatus.PRECONDITION_FAILED, message, data, details);
	}

	static unprocessableEntity(
		message = HttpStatusMessages[HttpStatus.UNPROCESSABLE_ENTITY],
		data = undefined,
		details = undefined
	) {
		return new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, message, data, details);
	}

	static tooManyRequests(
		message = HttpStatusMessages[HttpStatus.TOO_MANY_REQUESTS],
		data = undefined,
		details = undefined
	) {
		return new ApiError(HttpStatus.TOO_MANY_REQUESTS, message, data, details);
	}

	static internal(
		message = HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
		data = undefined,
		details = undefined
	) {
		return new ApiError(HttpStatus.INTERNAL_SERVER_ERROR, message, data, details);
	}

	static notImplemented(
		message = HttpStatusMessages[HttpStatus.NOT_IMPLEMENTED],
		data = undefined,
		details = undefined
	) {
		return new ApiError(HttpStatus.NOT_IMPLEMENTED, message, data, details);
	}

	static badGateway(
		message,
		data = undefined,
		details = undefined,
		defaultMessage = HttpStatusMessages[HttpStatus.BAD_GATEWAY]
	) {
		return new ApiError(HttpStatus.BAD_GATEWAY, message ? message : defaultMessage, data, details);
	}

	static serviceUnavailable(
		message = HttpStatusMessages[HttpStatus.SERVICE_UNAVAILABLE],
		data = undefined,
		details = undefined
	) {
		return new ApiError(HttpStatus.SERVICE_UNAVAILABLE, message, data, details);
	}

	static gatewayTimeout(
		message = HttpStatusMessages[HttpStatus.GATEWAY_TIMEOUT],
		data = undefined,
		details = undefined
	) {
		return new ApiError(HttpStatus.GATEWAY_TIMEOUT, message, data, details);
	}
}

module.exports = ApiError;
