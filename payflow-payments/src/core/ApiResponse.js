const ApiError = require('./ApiError.js');
const { buildPayload, isCustomError } = require('../shared/utils/index.js');
const { isApiError } = require('../shared/utils/index.js');

class ApiResponse {
	/**
	 * Send a standardized success response.
	 * Example JSON: { success: true, statusCode: 200, message: "...", data: {...}, requestId: "..." }
	 */
	static success(res, data = null, message = 'OK', statusCode = 200) {
		const payload = buildPayload(true, statusCode, message, data);
		res.status(statusCode).json(payload);
	}

	/**
	 * Send a standardized error response. Includes statusCode and message.
	 * If the error is an ApiError, its statusCode and details are used; otherwise defaults to 500.
	 * Example JSON: { success: false, statusCode: 400, message: "...", details: {...}, requestId: "..." }
	 */
	static error(res, error, requestId) {
		let statusCode = 500;
		let message = 'Internal Server Error';
		let data;
		let details;

		if (error instanceof ApiError) {
			statusCode = error.statusCode;
			message = error.message;
			data = error.data;
			details = error.details;
		} else if (isCustomError(error)) {
			statusCode = error.statusCode;
			message = error.message;
		}

		const payload = buildPayload(false, statusCode, message, data, requestId, details);
		res.status(statusCode).json(payload);
	}

	/**
	 * Render an EJS (or other) view with the standard payload plus viewData.
	 * Merges: { success, statusCode, message, requestId } into the template context.
	 */
	static render(res, view, viewData = {}, message = 'OK', statusCode = 200) {
		const base = buildPayload(true, statusCode, message, undefined);
		res.status(statusCode).render(view, { ...base, ...viewData });
	}

	/**
	 * Redirect to a given URL with a specified status code.
	 * Defaults to 302 (Found) if statusCode is not provided.
	 */
	static redirect(res, redirectUrl) {
		res.redirect(redirectUrl);
	}

	static urlRender(res, url, statusCode) {
		res.render('url_redirect', { url: url });
	}

	static created(res, data = null, message = 'CREATED', statusCode = 201){
		const payload = buildPayload(true, statusCode, message, data);
		res.status(statusCode).json(payload);
	}
}

/**
 * Global Express error handler middleware.
 * It preserves any headers (delegating to default if headersSent), logs the error (with request ID),
 * and sends a JSON error response via ApiResponse.error.
 */
function apiErrorHandler(err, req, res, next) {
	// Delegate to default handler if headers already sent
	if (res.headersSent) {
		return next(err);
	}

	// Extract requestId (assumed set by earlier middleware, e.g. req.id)
	const requestId = req.id || req.header('X-Request-Id');

	if (!isApiError(err)) {
		// For real internal/unexpected errors — log with full trace
		console.error(`[${requestId || 'NO_REQUEST_ID'}] ${err.stack || err.message}`);
	}

	// Send the formatted error response
	ApiResponse.error(res, err, requestId);
}

module.exports = {
	ApiResponse,
	apiErrorHandler,
};
