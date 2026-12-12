const HttpStatus = Object.freeze({
	// 2xx
	OK: 200,
	CREATED: 201,
	ACCEPTED: 202,
	NO_CONTENT: 204,

	// 3xx
	MOVED_PERMANENTLY: 301,
	FOUND: 302,
	NOT_MODIFIED: 304,

	// 4xx
	BAD_REQUEST: 400,
	UNAUTHORIZED: 401,
	PAYMENT_REQUIRED: 402,
	FORBIDDEN: 403,
	NOT_FOUND: 404,
	METHOD_NOT_ALLOWED: 405,
	NOT_ACCEPTABLE: 406,
	REQUEST_TIMEOUT: 408,
	CONFLICT: 409,
	GONE: 410,
	PRECONDITION_FAILED: 412,
	PAYLOAD_TOO_LARGE: 413,
	UNSUPPORTED_MEDIA_TYPE: 415,
	UNPROCESSABLE_ENTITY: 422,
	LOCKED: 423,
	TOO_MANY_REQUESTS: 429,

	// 5xx
	INTERNAL_SERVER_ERROR: 500,
	NOT_IMPLEMENTED: 501,
	BAD_GATEWAY: 502,
	SERVICE_UNAVAILABLE: 503,
	GATEWAY_TIMEOUT: 504,
});

/** Default human readable message per status code. */
const HttpStatusMessages = Object.freeze({
	[HttpStatus.OK]: 'OK',
	[HttpStatus.CREATED]: 'Created',
	[HttpStatus.ACCEPTED]: 'Accepted',
	[HttpStatus.NO_CONTENT]: 'No Content',
	[HttpStatus.MOVED_PERMANENTLY]: 'Moved Permanently',
	[HttpStatus.FOUND]: 'Found',
	[HttpStatus.NOT_MODIFIED]: 'Not Modified',
	[HttpStatus.BAD_REQUEST]: 'Bad Request',
	[HttpStatus.UNAUTHORIZED]: 'Unauthorized',
	[HttpStatus.PAYMENT_REQUIRED]: 'Payment Required',
	[HttpStatus.FORBIDDEN]: 'Forbidden',
	[HttpStatus.NOT_FOUND]: 'Not Found',
	[HttpStatus.METHOD_NOT_ALLOWED]: 'Method Not Allowed',
	[HttpStatus.NOT_ACCEPTABLE]: 'Not Acceptable',
	[HttpStatus.REQUEST_TIMEOUT]: 'Request Timeout',
	[HttpStatus.CONFLICT]: 'Conflict',
	[HttpStatus.GONE]: 'Gone',
	[HttpStatus.PRECONDITION_FAILED]: 'Precondition Failed',
	[HttpStatus.PAYLOAD_TOO_LARGE]: 'Payload Too Large',
	[HttpStatus.UNSUPPORTED_MEDIA_TYPE]: 'Unsupported Media Type',
	[HttpStatus.UNPROCESSABLE_ENTITY]: 'Unprocessable Entity',
	[HttpStatus.LOCKED]: 'Locked',
	[HttpStatus.TOO_MANY_REQUESTS]: 'Too Many Requests',
	[HttpStatus.INTERNAL_SERVER_ERROR]: 'Internal Server Error',
	[HttpStatus.NOT_IMPLEMENTED]: 'Not Implemented',
	[HttpStatus.BAD_GATEWAY]: 'Bad Gateway',
	[HttpStatus.SERVICE_UNAVAILABLE]: 'Service Unavailable',
	[HttpStatus.GATEWAY_TIMEOUT]: 'Gateway Timeout',
});

/**
 * `error.type` of the response envelope: the category of the failure, derived from the HTTP
 * status. (`error.code` is the specific machine readable reason, see src/types/errorCodes.js.)
 */
const HttpStatusTypes = Object.freeze({
	[HttpStatus.BAD_REQUEST]: 'BAD_REQUEST',
	[HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
	[HttpStatus.PAYMENT_REQUIRED]: 'PAYMENT_REQUIRED',
	[HttpStatus.FORBIDDEN]: 'FORBIDDEN',
	[HttpStatus.NOT_FOUND]: 'NOT_FOUND',
	[HttpStatus.METHOD_NOT_ALLOWED]: 'METHOD_NOT_ALLOWED',
	[HttpStatus.NOT_ACCEPTABLE]: 'NOT_ACCEPTABLE',
	[HttpStatus.REQUEST_TIMEOUT]: 'REQUEST_TIMEOUT',
	[HttpStatus.CONFLICT]: 'CONFLICT',
	[HttpStatus.GONE]: 'GONE',
	[HttpStatus.PRECONDITION_FAILED]: 'PRECONDITION_FAILED',
	[HttpStatus.PAYLOAD_TOO_LARGE]: 'PAYLOAD_TOO_LARGE',
	[HttpStatus.UNSUPPORTED_MEDIA_TYPE]: 'UNSUPPORTED_MEDIA_TYPE',
	[HttpStatus.UNPROCESSABLE_ENTITY]: 'UNPROCESSABLE_ENTITY',
	[HttpStatus.LOCKED]: 'LOCKED',
	[HttpStatus.TOO_MANY_REQUESTS]: 'TOO_MANY_REQUESTS',
	[HttpStatus.INTERNAL_SERVER_ERROR]: 'INTERNAL_SERVER_ERROR',
	[HttpStatus.NOT_IMPLEMENTED]: 'NOT_IMPLEMENTED',
	[HttpStatus.BAD_GATEWAY]: 'BAD_GATEWAY',
	[HttpStatus.SERVICE_UNAVAILABLE]: 'SERVICE_UNAVAILABLE',
	[HttpStatus.GATEWAY_TIMEOUT]: 'GATEWAY_TIMEOUT',
});

module.exports = { HttpStatus, HttpStatusMessages, HttpStatusTypes };
