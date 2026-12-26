/**
 * Success response helper
 */
function successResponse(res, data = null, message = 'Success', statusCode = 200) {
    return res.status(statusCode).json({
        status: true,
        message,
        data
    });
}

/**
 * Error response helper
 */
function errorResponse(res, message = 'Error occurred', statusCode = 500, error = null) {
    return res.status(statusCode).json({
        status: false,
        message,
        error: error?.message || null
    });
}

module.exports = {
    successResponse,
    errorResponse
};
