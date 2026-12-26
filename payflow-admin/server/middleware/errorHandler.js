/**
 * Global Error Handler Middleware
 * Catches and handles all unhandled errors in the application
 */

const { ResponseHandler } = require('./responseHandler');
const { logApiError } = require('../utils/logger');

// Global error handler for unhandled errors
const globalErrorHandler = (err, req, res, next) => {
    // Log error if logger is available
    if (res.locals && res.locals.logError) {
        res.locals.logError(err, {
            source: 'GLOBAL_ERROR_HANDLER',
            statusCode: err.statusCode || 500
        });
    } else {
        console.error('Unhandled Error:', {
            error: err.message,
            stack: err.stack,
            endpoint: req.originalUrl,
            method: req.method
        });
    }

    // Send error response
    res.status(err.statusCode || 500).json({
        status: false,
        message: err.message || 'Internal Server Error',
        requestId: req.requestId
    });
};

// 404 handler for API endpoints
const notFoundHandler = (req, res, next) => {
    return res.status(404).json({
        status: false,
        message: 'API endpoint not found',
        requestId: req.requestId,
        endpoint: req.originalUrl
    });
};

module.exports = {
    globalErrorHandler,
    notFoundHandler,
};