const { v4: uuidv4 } = require('uuid');
const { formatTimestamp, isEndpointEnabled, logWithEnrichment, getStep } = require('../utils/logger');

exports.centralizedLogger = (req, res, next) => {
    req.requestId = req.query.reqId || uuidv4();
    
    // Only initialize for endpoints that need error logging
    if (!isEndpointEnabled(req.originalUrl)) {
        return next();
    }
    
    const startTime = Date.now();

    // ERROR-ONLY logging function
    res.locals.logError = function(error, context = {}) {
        const errorTimestamp = new Date();
        const duration = Date.now() - startTime;
        
        const errorLog = {
            step: getStep(req.originalUrl, 'error'),
            reqId: req.requestId,
            apiEndPoint: req.originalUrl,
            title: `ERROR: ${formatTimestamp(errorTimestamp)}`,
            type: 'error',
            timestamp: errorTimestamp.toISOString(),
            statusCode: context.statusCode || 500,
            apiResTime: duration,
            rawMessage: {
                errorMessage: error.message || 'Unknown error',
                errorStack: error.stack || '',
                errorCode: error.code || 'UNKNOWN_ERROR',
                context: context
            },
            extraData: {
                errorType: error.constructor.name,
                errorSource: context.source || 'API_CATCH',
                timeTaken: `${duration} ms`,
                userId: req.user?.id || context.userId || 'unknown',
                userAgent: req.headers['user-agent'],
                ipAddress: req.headers['x-forwarded-for'] || req.socket.remoteAddress
            }
        };

        // Log only errors
        logWithEnrichment({ error: errorLog });
    };

    // Store original response data before encryption
    res.locals.__originalResponseData = null;
    res.locals.__isErrorResponse = false;
    
    // Override res.json to capture error data BEFORE encryption
    const originalJson = res.json.bind(res);
    res.json = function(obj) {
        // A handler that returns a one-time secret (e.g. an MCP key) sets res.locals.sensitiveResponse,
        // so the error path below can never write that body to the logs.
        res.locals.__originalResponseData = res.locals.sensitiveResponse
            ? { status: obj?.status, message: obj?.message, data: '[redacted]' }
            : obj;

        // Check ONLY for error responses
        if (obj && typeof obj === 'object') {
            if (obj.status === false || 
                obj.error ||
                (obj.message && (
                    obj.message.toLowerCase().includes('invalid token') ||
                    obj.message.toLowerCase().includes('error') ||
                    obj.message.toLowerCase().includes('unauthorized')
                ))) {
                res.locals.__isErrorResponse = true;
            }
        }
        
        return originalJson(obj);
    };

    // Override res.send to detect ONLY error responses
    const originalSend = res.send.bind(res);
    res.send = function(body) { // NOSONAR
        let isError = false;
        let errorMsg = '';

        // Check status code for errors
        if (res.statusCode >= 400) {
            isError = true;
            errorMsg = `HTTP ${res.statusCode} Error`;
        }
        
        // Check if error was detected before encryption
        if (res.locals.__isErrorResponse && res.locals.__originalResponseData) {
            isError = true;
            errorMsg = res.locals.__originalResponseData.message || 
                      res.locals.__originalResponseData.error || 
                      'API returned error status';
        }
        // Handle encrypted error responses
        else if (typeof body === 'string' && body.startsWith('U2FsdGVk') && res.locals.__isErrorResponse) {
            isError = true;
            errorMsg = 'Encrypted error response detected';
        }
        // Handle unencrypted error responses
        else {
            try {
                let responseObj = body;
                
                if (typeof body === 'string') {
                    try {
                        responseObj = JSON.parse(body);
                    } catch (e) { //NOSONAR
                        if (body.toLowerCase().includes('invalid token') || 
                            body.toLowerCase().includes('error')) {
                            isError = true;
                            errorMsg = body;
                        }
                    }
                }
                
                if (responseObj && typeof responseObj === 'object') {
                    if (responseObj.status === false || 
                        responseObj.error ||
                        (responseObj.message && (
                            responseObj.message.toLowerCase().includes('invalid token') ||
                            responseObj.message.toLowerCase().includes('error')
                        ))) {
                        isError = true;
                        errorMsg = responseObj.message || responseObj.error || 'API error';
                    }
                }
            } catch (e) {  //NOSONAR
                // Ignore parsing errors
            }
        }

        // Log ONLY if error detected
        if (isError && res.locals.logError) {
            const error = new Error(errorMsg || 'Unknown API Error');
            error.code = 'AUTO_DETECTED_ERROR';
            
            res.locals.logError(error, {
                source: 'AUTOMATIC_ERROR_DETECTION',
                statusCode: res.statusCode,
                responseBody: res.locals.__originalResponseData ? 
                             JSON.stringify(res.locals.__originalResponseData) : 
                             'encrypted_response',
                autoDetected: true
            });
        }

        return originalSend(body);
    };

    next();
};
