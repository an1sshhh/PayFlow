const fs = require('fs');
const path = require('path');
const { maskSensitiveData } = require('../../utils/maskSensitiveData.js');
const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');



/**
 * WinstonLogger class for error-focused logging using Winston.
 * @class WinstonLogger
 * @implements {ILogger}
 */
class WinstonLogger {
    /** @private */
    winstonLogger;
    /** @private */
    logpath;
    /** @private */
    fallbackMode;

    /**
     * Creates an instance of WinstonLogger.
     * @param {string} logpath - The path where log files will be stored.
     * @param {string} [fileName='payflow_admin_panel_errors'] - The base name for log files.
     */
    constructor(logpath = './logs', fileName) { // NOSONAR
        this.logpath = logpath;
        this.fallbackMode = !winston || !DailyRotateFile;

        if (this.fallbackMode) {
            console.warn('WinstonLogger: Running in fallback mode (console only)');
            return;
        }

        try {
            if (!fs.existsSync(logpath)) {
                fs.mkdirSync(logpath, { recursive: true });
            }

            const myFormat = winston.format.printf((info) => {
                return `[${info.message.timestamp}][${info.level.toUpperCase()}][${info.message.reqId || ''
                    }][${info.message.adminUserId || ''}][${info.message.actionType || ''}][${info.message.entityId || ''
                    }][${info.message.merchantId || ''}][${info.message.apiEndPoint || ''}][${info.message.statusCode || ''
                    }][${info.message.apiResTime || ''}][${info.message.errorCode || ''}][${info.message.errorMessage || ''
                    }][${info.message.appName || 'AdminPanel'}][${info.message.extraData || ''}] : [${info.message.rawMessage || ''
                    }]`;
            });

            this.winstonLogger = winston.createLogger({
                format: winston.format.combine(
                    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
                    myFormat
                ),
                transports: [
                    // API errors from centralized logger
                    new DailyRotateFile({
                        filename: `${logpath}/${fileName}_api_errors_%DATE%.log`,
                        datePattern: 'yyyy_MM_DD_HH',
                        level: 'error',
                        maxSize: '20m',
                        maxFiles: '14d',
                    }),
                ],
            });
        } catch (error) {
            console.error('Failed to initialize WinstonLogger:', error);
            this.fallbackMode = true;
        }
    }

    /**
     * Processes log data and raw message into a structured log object.
     * @private
     * @param {LogData} data - The structured log data.
     * @param {unknown} rawMessage - The raw message or error object.
     * @returns {object} The processed log object.
     */
    processLogData(data, rawMessage) {
        if (rawMessage instanceof Error) {
            rawMessage = rawMessage.stack || rawMessage.message;
        } else if (rawMessage === null || rawMessage === undefined) {
            rawMessage = '';
        } else if (typeof rawMessage === 'object') {
            rawMessage = JSON.stringify(rawMessage);
        } else {
            rawMessage = String(rawMessage);
        }

        // Apply smart masking to rawMessage
        const maskedRawMessage = maskSensitiveData(rawMessage);

        let extraDataValue;
        if (data.extraData === null || data.extraData === undefined) {
            extraDataValue = '';
        } else if (typeof data.extraData === 'object') {
            extraDataValue = JSON.stringify(maskSensitiveData(data.extraData));
        } else {
            extraDataValue = maskSensitiveData(data.extraData) || '';
        }

        return {
            timestamp: data.timestamp || new Date().toISOString(),
            reqId: data.reqId || '',
            adminUserId: data.adminUserId || '',
            actionType: data.actionType || '',
            entityId: data.entityId || '',
            merchantId: data.merchantId || '',
            apiEndPoint: data.apiEndPoint || '',
            statusCode: data.statusCode || '',
            apiResTime: data.apiResTime || '',
            errorCode: data.errorCode || '',
            errorMessage: data.errorMessage || '',
            appName: data.appName || 'AdminPanel',
            extraData: extraDataValue,
            rawMessage: maskedRawMessage,
            source: data.source || '',
        };
    }




    /**
     * Logs an error message.
     * @param {LogData} data - The structured log data.
     * @param {unknown} rawMessage - The raw message or error object.
     * @returns {void}
     */
    error(data, rawMessage) {

        const logData = this.processLogData(data, rawMessage);
        this.winstonLogger.error(logData);
    }

    /**
     * Log API errors from centralized logger
     * @param {object} errorLogData - Error log data from centralized logger
     */
    logApiError(errorLogData) {
        console.log('logApiError called with:', errorLogData); // Debug

        const data = {
            timestamp: errorLogData.timestamp,
            reqId: errorLogData.reqId,
            apiEndPoint: errorLogData.apiEndPoint,
            statusCode: errorLogData.statusCode,
            apiResTime: errorLogData.apiResTime,
            errorCode: errorLogData.rawMessage?.errorCode || '',
            errorMessage: errorLogData.rawMessage?.errorMessage || '',
            source: 'API_CATCH',
            extraData: errorLogData.extraData || {},
        };

        const rawMessage = {
            error: errorLogData.rawMessage?.errorMessage || '',
            stack: errorLogData.rawMessage?.errorStack || '',
            context: errorLogData.rawMessage?.context || {},
            originalRequest: errorLogData.rawMessage?.originalRequest || {}
        };

        this.error(data, rawMessage);
    }
}

module.exports = WinstonLogger;
