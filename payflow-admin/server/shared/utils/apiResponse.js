function buildPayload(success, statusCode, message, data, requestId, details) {
	let payload = {};
	if (data !== undefined) payload = { ...payload, ...data };
	if (details !== undefined) payload.details = details;
	// if (message !== undefined) payload.message = message;
	return payload;
}

function isCustomError(error) {
	return (
		typeof error === 'object' &&
		error !== null &&
		'statusCode' in error &&
		typeof error.statusCode === 'number' &&
		'message' in error &&
		typeof error.message === 'string'
	);
}

module.exports = {
	buildPayload,
	isCustomError,
};
