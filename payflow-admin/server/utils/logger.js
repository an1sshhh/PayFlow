const mongoose = require('mongoose');
const { maskSensitiveData } = require('./maskSensitiveData.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { getTimezoneAdjustedTime } = require('../utils/timezone.js');
const config = require('../config');

const formatTimestamp = (timestamp) => {
    return timestamp.toISOString().replace('T', ' ').split('.')[0];
};

const isEndpointEnabled = (endpoint) => {
    const excludedEndpoints = ['/healthcheck', '/api/assets', '/favicon.ico'];
    return !excludedEndpoints.some(excluded => endpoint.startsWith(excluded));
};

const getStep = (endpoint, type) => {
    return `ERR_${endpoint.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()}`;
};

// SIMPLIFIED - Only log errors
const logWithEnrichment = (logData) => {
    try {
        // ONLY log errors - skip req/res logs
        if (logData.error) {
            console.error('🚨 API CATCH ERROR:');
            console.error(JSON.stringify({
                level: 'error',
                type: 'catch_block_error',
                timestamp: logData.error.timestamp,
                endpoint: logData.error.apiEndPoint,
                errorMessage: logData.error.rawMessage?.errorMessage,
                requestId: logData.error.reqId,
                userId: logData.error.extraData?.userId,
                duration: logData.error.apiResTime,
                statusCode: logData.error.statusCode,
                errorStack: logData.error.rawMessage?.errorStack,
                context: logData.error.rawMessage?.context
            }, null, 2));

            // Also log to AppLogger for file storage
            const errorLog = {
                level: 'error',
                timestamp: logData.error.timestamp,
                endpoint: logData.error.apiEndPoint,
                requestId: logData.error.reqId,
                userId: logData.error.extraData?.userId,
                duration: logData.error.apiResTime,
                statusCode: logData.error.statusCode,
                errorStack: logData.error.rawMessage?.errorStack,
                context: logData.error.rawMessage?.context,
                errorMessage: logData.error.rawMessage?.errorMessage || 'API Catch Error'
            };

            AppLogger.error(errorLog, errorLog.errorMessage);
        }
    } catch (err) { //NOSONAR
        console.error('Error in logWithEnrichment:', err);
    }
};

// Function to handle API catch errors
const logApiError = (req, res, error, context = {}) => {
    if (res.locals && res.locals.logError) {
        res.locals.logError(error, {
            ...context,
            source: 'API_CATCH',
            method: req.method,
            path: req.path,
            params: req.params,
            query: req.query
        });
    } else {
        // Fallback logging - only errors
        const errorData = {
            requestId: req.requestId, // NOSONAR
            endpoint: req.originalUrl,
            method: req.method,
            error: error.message,
            stack: error.stack,
            timestamp: new Date().toISOString(),
            userId: req.user?.id || 'unknown',
            context
        };
        
        console.error('🚨 API CATCH ERROR (Fallback):');
        console.error(JSON.stringify(errorData, null, 2));
        
        // Log to AppLogger
        AppLogger.error(error.message || 'API Error', error, req, null, {
            ...context,
            source: 'API_CATCH_FALLBACK'
        });
    }
};

// Initialize only error-focused loggers
const initializeLoggers = () => {
    const loggers = {};
    
    if (config.enabledLoggers) {
        config.enabledLoggers.forEach(loggerType => {
            if (config.availableLoggers[loggerType]) {
                try {
                    loggers[loggerType] = config.availableLoggers[loggerType]();
                    console.log(`✅ ${loggerType} logger initialized (error-only mode)`);
                } catch (error) { //NOSONAR
                    console.error(`❌ Failed to initialize ${loggerType} logger:`, error.message);
                }
            }
        });
    }
    
    return loggers;
};

const loggers = initializeLoggers();

module.exports = {
    logWithEnrichment,
    formatTimestamp,
    isEndpointEnabled,
    getStep,
    logApiError,
    loggers
};
