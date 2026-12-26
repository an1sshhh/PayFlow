/**
 * Global Response Handler Middleware
 * Standardizes all API responses according to the specified format
 */

class ResponseHandler {
    /**
     * Success response handler
     * @param {Object} res - Express response object
     * @param {*} data - Response data (array or object)
     * @param {string} message - Success message
     * @param {number} statusCode - HTTP status code (default: 200)
     * @param {Object} pagination - Pagination details (optional)
     */
    static success(res, data = null, message = "Success", statusCode = 200, pagination = null) {
        const response = {
            status: true,
            message: message,
            data: data,
            error: null
        };

        if (pagination) {
            response.pagination = {
                currentPage: pagination.currentPage || 1,
                limit: pagination.limit || 10,
                totalPages: pagination.totalPages || 1,
                totalItems: pagination.totalItems || 0
            };
        }

        return res.status(statusCode).json(response);
    }

    /**
     * Error response handler
     * @param {Object} res - Express response object
     * @param {string} message - Error message
     * @param {number} statusCode - HTTP status code (default: 500)
     * @param {Object} errorDetails - Error details object
     */
    static error(res, message = "Internal Server Error", statusCode = 500, errorDetails = null) {
        const response = {
            status: false,
            message: message,
            data: null,
            error: errorDetails ? {
                code: errorDetails.code || statusCode,
                type: errorDetails.type || this.getErrorType(statusCode),
                details: errorDetails.details || message
            } : {
                code: statusCode,
                type: this.getErrorType(statusCode),
                details: message
            },
            pagination: null
        };

        return res.status(statusCode).json(response);
    }

    /**
     * Created response handler (201)
     * @param {Object} res - Express response object
     * @param {*} data - Created resource data
     * @param {string} message - Success message
     */
    static created(res, data = null, message = "Resource created successfully") {
        return this.success(res, data, message, 201);
    }

    /**
     * Bad Request response handler (400)
     * @param {Object} res - Express response object
     * @param {string} message - Error message
     * @param {Object} errorDetails - Error details
     */
    static badRequest(res, message = "Bad Request", errorDetails = null) {
        return this.error(res, message, 400, errorDetails);
    }

    /**
     * Unauthorized response handler (401)
     * @param {Object} res - Express response object
     * @param {string} message - Error message
     * @param {Object} errorDetails - Error details
     */
    static unauthorized(res, message = "Unauthorized", errorDetails = null) {
        return this.error(res, message, 401, errorDetails);
    }

    /**
     * Forbidden response handler (403)
     * @param {Object} res - Express response object
     * @param {string} message - Error message
     * @param {Object} errorDetails - Error details
     */
    static forbidden(res, message = "Forbidden", errorDetails = null) {
        return this.error(res, message, 403, errorDetails);
    }

    /**
     * Not Found response handler (404)
     * @param {Object} res - Express response object
     * @param {string} message - Error message
     * @param {Object} errorDetails - Error details
     */
    static notFound(res, message = "Resource not found", errorDetails = null) {
        return this.error(res, message, 404, errorDetails);
    }

    /**
     * Internal Server Error response handler (500)
     * @param {Object} res - Express response object
     * @param {string} message - Error message
     * @param {Object} errorDetails - Error details
     */
    static internalError(res, message = "Internal Server Error", errorDetails = null) {
        return this.error(res, message, 500, errorDetails);
    }

    /**
     * Validation Error response handler (422)
     * @param {Object} res - Express response object
     * @param {Array} validationErrors - Array of validation errors
     * @param {string} message - Error message
     */
    static validationError(res, validationErrors = [], message = "Validation failed") {
        const errorDetails = {
            code: 422,
            type: "VALIDATION_ERROR",
            details: validationErrors
        };
        return this.error(res, message, 422, errorDetails);
    }

    /**
     * Get error type based on status code
     * @param {number} statusCode - HTTP status code
     * @returns {string} Error type
     */
    static getErrorType(statusCode) {
        const errorTypes = {
            400: "BAD_REQUEST",
            401: "UNAUTHORIZED",
            403: "FORBIDDEN",
            404: "NOT_FOUND",
            422: "VALIDATION_ERROR",
            500: "INTERNAL_SERVER_ERROR"
        };
        return errorTypes[statusCode] || "UNKNOWN_ERROR";
    }

    /**
     * Pagination helper
     * @param {number} currentPage - Current page number
     * @param {number} limit - Items per page
     * @param {number} totalItems - Total number of items
     * @returns {Object} Pagination object
     */
    static createPagination(currentPage, limit, totalItems) {
        const totalPages = Math.ceil(totalItems / limit);
        return {
            currentPage: parseInt(currentPage),
            limit: parseInt(limit),
            totalPages: totalPages,
            totalItems: parseInt(totalItems)
        };
    }
}

/**
 * Express middleware to attach response handlers to res object
 */
const responseMiddleware = (req, res, next) => {
    // Attach success methods
    res.success = (data, message, pagination) => 
        ResponseHandler.success(res, data, message, 200, pagination);
    
    res.created = (data, message) => 
        ResponseHandler.created(res, data, message);

    // Attach error methods
    res.error = (message, statusCode, errorDetails) => 
        ResponseHandler.error(res, message, statusCode, errorDetails);
    
    res.badRequest = (message, errorDetails) => 
        ResponseHandler.badRequest(res, message, errorDetails);
    
    res.unauthorized = (message, errorDetails) => 
        ResponseHandler.unauthorized(res, message, errorDetails);
    
    res.forbidden = (message, errorDetails) => 
        ResponseHandler.forbidden(res, message, errorDetails);
    
    res.notFound = (message, errorDetails) => 
        ResponseHandler.notFound(res, message, errorDetails);
    
    res.internalError = (message, errorDetails) => 
        ResponseHandler.internalError(res, message, errorDetails);
    
    res.validationError = (validationErrors, message) => 
        ResponseHandler.validationError(res, validationErrors, message);

    // Attach pagination helper
    res.createPagination = ResponseHandler.createPagination;

    next();
};

module.exports = {
    ResponseHandler,
    responseMiddleware
};
