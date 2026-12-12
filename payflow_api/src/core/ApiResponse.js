const ApiError = require('./ApiError.js');
const { toPublic } = require('../shared/utils/serialize.js');
const { HttpStatus, HttpStatusTypes } = require('../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../types/errorCodes.js');

/**
 * Every JSON response of the API has this envelope:
 *
 *   { status: boolean, message: string, data: any, error: null | { code, type, details },
 *     pagination?: { currentPage, limit, totalPages, totalItems } }
 *
 * `data` is passed through toPublic(): `_id` becomes `id`, `__v` is dropped, dates become ISO
 * strings - so services may return lean objects or hydrated documents.
 */
class ApiResponse {
	/** 200 (or the given status) with `data`. */
	static success(res, data = null, message = 'OK', statusCode = HttpStatus.OK) {
		return res.status(statusCode).json(buildPayload(true, message, data, null));
	}

	/** 201 with the created resource. */
	static created(res, data = null, message = 'Created', statusCode = HttpStatus.CREATED) {
		return res.status(statusCode).json(buildPayload(true, message, data, null));
	}

	/** 202: the work was queued and continues in the background. */
	static accepted(res, data = null, message = 'Accepted') {
		return res.status(HttpStatus.ACCEPTED).json(buildPayload(true, message, data, null));
	}

	/** 200 with a page of items and the `pagination` block. */
	static paginated(res, items = [], pagination, message = 'OK') {
		return res.status(HttpStatus.OK).json(buildPayload(true, message, items, null, pagination));
	}

	/**
	 * Sends the response for a successful service result
	 * `{ success: true, statusCode, message, data, pagination? }`.
	 */
	static fromResult(res, result) {
		const statusCode = Number.isInteger(result.statusCode) ? result.statusCode : HttpStatus.OK;
		return res
			.status(statusCode)
			.json(buildPayload(true, result.message ?? 'OK', result.data ?? null, null, result.pagination));
	}

	/** Error envelope. Only the terminal apiErrorHandler calls this - controllers throw ApiError. */
	static error(res, error) {
		let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
		let message = 'Internal Server Error';
		let code = ErrorCodes.INTERNAL_ERROR;
		let details = null;

		if (ApiError.isApiError(error)) {
			statusCode = error.statusCode;
			message = error.message;
			code = error.code;
			details = error.details ?? null;
			if (error.headers) {
				for (const [name, value] of Object.entries(error.headers)) res.setHeader(name, value);
			}
		}

		const type = HttpStatusTypes[statusCode] ?? 'INTERNAL_SERVER_ERROR';
		return res.status(statusCode).json(buildPayload(false, message, null, { code, type, details }));
	}
}

function buildPayload(status, message, data, error, pagination) {
	const payload = {
		status,
		message,
		data: data === undefined || data === null ? null : toPublic(data),
		error,
	};
	if (pagination) payload.pagination = pagination;
	return payload;
}

module.exports = { ApiResponse, buildPayload };
