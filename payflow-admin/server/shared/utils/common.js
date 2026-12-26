/**
 * Extracts the client's IP address from the request object.
 * It checks for 'x-forwarded-for' header first (taking the first IP if multiple are present),
 * then 'x-real-ip', and finally falls back to `req.socket.remoteAddress`.
 *
 * @param {object} req - The HTTP request object. Expected to have `headers` and `socket` properties.
 * @returns {string | undefined} The client's IP address, or undefined if not found.
 */
function extractIp(req) {
	if (!req) {
		return undefined;
	}

	const xForwardedFor = req.headers && (req.headers['x-forwarded-for'] || req.headers['X-Forwarded-For']);
	if (xForwardedFor) {
		// 'x-forwarded-for' can be a comma-separated list (e.g., "client, proxy1, proxy2")
		// The first IP in the list is the original client IP.
		const ips = xForwardedFor.split(',');
		return ips[0].trim();
	}

	const xRealIp = req.headers && (req.headers['x-real-ip'] || req.headers['X-Real-IP']);
	if (xRealIp) {
		return xRealIp.trim();
	}

	if (req) {
		if(req.socket){
			if (req.socket.remoteAddress){
				return req.socket.remoteAddress;
			}
		}
	}

	// Fallback for environments where remoteAddress might be on req.connection
	if (req.connection && req.connection.remoteAddress) {
		return req.connection.remoteAddress;
	}

	return undefined;
}

/**
 * Checks if the given error is an instance of ApiError.
 * @param {any} error - The error object to check.
 * @returns {boolean} True if the error is an ApiError, false otherwise.
 */
function isApiError(error) {
	return error.constructor.name === 'ApiError';
}

module.exports = {
	isApiError,
	extractIp,
};
