/**
 * @typedef {import('./ILogger').ILogger} ILogger
 * @typedef {import('./types').LogData} LogData
 */
const OrderModel = require('../../models/order_model.js');
const { getTimezoneAdjustedTime } = require('../../utils/timezone.js');

/**
 * DbLogger class for logging messages to a database.
 * @class DbLogger
 * @implements {ILogger}
 */
class DbLogger {
    constructor() {
        this.context = 'DB_LOGGER';
    }

    /**
     * Logs an informational message to the database.
     * @param {LogData} data - The structured log data.
     * @param {any} rawData - The raw data to be logged.
     * @returns {Promise<void>} A promise that resolves when the log entry is saved.
     */
    async info(data, rawData) {
        try {
            const { orderId, title: originalTitle } = data;
            if (!orderId) {
                console.error('Order ID is required for logging.');
                return;
            }

            const order = await OrderModel.findById(orderId, 'merchant').lean();
            if (!order) {
                console.error(`Order ${orderId} not found; skipping log.`);
                return;
            }

            const { formattedTime } = await getTimezoneAdjustedTime(order.merchant?.id);

            let title = originalTitle.replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/, formattedTime);
            if (!title.includes(formattedTime)) {
                title = `${title} ${formattedTime}`; // NOSONAR
            }

        } catch (error) {
            console.error('Error inserting log entry:', error);
            // Don't throw here to prevent cascading errors in logging
        }
    }

    /**
     * Logs an error message to the database.
     * @param {LogData} data - The structured log data.
     * @param {any} rawData - The raw data to be logged.
     * @returns {Promise<void>} A promise that resolves when the log entry is saved.
     */
    async error(data, rawData) {
        try {
            // Add error prefix to title for database logs
            const errorData = {
                ...data,
                title: `ERROR: ${data.title}`
            };

            // Add error-specific raw data
            const errorRawData = {
                ...rawData,
                errorLevel: 'ERROR',
                loggedAt: new Date().toISOString()
            };

            return this.info(errorData, errorRawData);
        } catch (error) {
            console.error('Error logging error to database:', error);
        }
    }

    /**
     * Log database queries for debugging
     */
    logQuery(query, params = {}, req = null) {
        const logData = {
            level: 'info',
            message: 'Database Query',
            query,
            params,
            timestamp: new Date().toISOString(),
            context: this.context,
            requestId: req?.requestId || null
        };
        console.log(JSON.stringify(logData, null, 2));
    }

    /**
     * Log database errors with centralized error handling
     */
    logError(message, error, req = null, res = null, context = {}) {
        // Use centralized error logging if available
        if (req && res && res.locals.logError && error instanceof Error) {
            res.locals.logError(error, {
                ...context,
                source: this.context,
                customMessage: message,
                type: 'DATABASE_ERROR'
            });
        } else {
            // Fallback error logging
            const logData = {
                level: 'error',
                message,
                error: error ? {
                    message: error.message,
                    stack: error.stack,
                    code: error.code
                } : null,
                timestamp: new Date().toISOString(),
                context: this.context,
                requestId: req?.requestId || null,
                ...context
            };
            console.error(JSON.stringify(logData, null, 2));
        }
    }

    /**
     * Log database transactions
     */
    logTransaction(operation, collection, data = {}, req = null) {
        const logData = {
            level: 'info',
            message: 'Database Transaction',
            operation,
            collection,
            data,
            timestamp: new Date().toISOString(),
            context: this.context,
            requestId: req?.requestId || null
        };
        console.log(JSON.stringify(logData, null, 2));
    }
}

module.exports = new DbLogger();
