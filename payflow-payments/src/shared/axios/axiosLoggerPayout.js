const axios = require('axios');
const { v4: uuidv4 } = require('uuid');

const { logType } = require('../loggers/types.js');

const { formatTimestamp, enrichLogWithOrderAxios, logWithEnrichment } = require('../utils/index.js'); // Adjust the path as necessary

const AxiosApiCall = (baseConfig = {}) => {
	const axiosInstance = axios.create(baseConfig);

	// Request interceptor
	axiosInstance.interceptors.request.use(
		(config) => {
			config.metadata = config.metadata || {};
			// Skip logging if order is not present in metadata
			if (!config.metadata.order) {
				return config;
			}
			const reqTimestamp = new Date();
			const formattedTimestamp = formatTimestamp(reqTimestamp);

			config.metadata = config.metadata || {};
			config.metadata.startTime = reqTimestamp.getTime();

			const reqId = config.metadata.reqId || uuidv4();
			const acqName = config.metadata.name || 'Axios';
			const acqType = config.metadata.type || 'Request';
			const stepAction = config.metadata.steps || '';
			const step = `ACQ_${acqName}_${acqType}_${stepAction}_Req`;

			let requestPayload = {
				...enrichLogWithOrderAxios(config.metadata.order),
				step: step,
				title: `${step}: ${formattedTimestamp}`,
				timestamp: reqTimestamp.toISOString(),
				rawMessage: sanitizeEncryptedPayloads(config.data),
				type: 'axiosReq',
				apiEndPoint: buildFullUrl(config),
				extraData: {
					method: config.method?.toUpperCase(),
					headers: sanitizeSensitiveFields(config.headers || {}),
				},
				logType: logType.info,
				reqId: reqId,
			};

			logWithEnrichment({ req: requestPayload });

			return config;
		},
		(error) => {
			const errorTimestamp = new Date();
			const formattedTimestamp = formatTimestamp(errorTimestamp);
			const config = error.config || {};

			config.metadata = config.metadata || {};

			const reqId = config.metadata.reqId || uuidv4();
			const stepName = config.metadata.name || 'Axios';
			const stepType = config.metadata.type || 'RequestSetup';
			const stepAction = config.metadata.steps || '';
			const step = `${stepName} ${stepType} ${stepAction} Req`;

			let errorPayload = {
				...enrichLogWithOrderAxios(config.metadata.order),
				step: step + 'Error',
				title: `${step} Error: ${formattedTimestamp}`,
				timestamp: errorTimestamp.toISOString(),
				rawMessage: {
					message: error.message,
					code: error.code,
					stack: error.stack, // Optional: consider logging stack for setup errors
				},
				type: 'axiosReqError',
				apiEndPoint: buildFullUrl(config),
				reqId: reqId,
				extraData: {
					method: config.method?.toUpperCase(),
					isAxiosError: error.isAxiosError,
				},
				logType: logType.error,
			};

			logWithEnrichment({ res: errorPayload });

			let rejectionError;
			if (error instanceof Error) {
				rejectionError = error;
			} else if (typeof error === 'string') {
				rejectionError = new Error(error);
			} else {
				rejectionError = new Error(JSON.stringify(error));
			}
			return Promise.reject(rejectionError);
		}
	);

	// Response interceptor
	axiosInstance.interceptors.response.use(
		(response) => {
			const { order, evaluateResponse } = response.config?.metadata || {};
			// If there's an evaluation function, call it and update metadata
			if (evaluateResponse && typeof evaluateResponse === 'function') {
				const evaluation = evaluateResponse(response.data);
				response.config = response.config || {};
				response.config.metadata = response.config.metadata || {};
				response.config.metadata.customStatusCode = evaluation.customStatusCode;
			}
			// Skip logging if order is not present in metadata
			if (!order) {
				return response;
			}
			const resTimestamp = new Date();
			const formattedTimestamp = formatTimestamp(resTimestamp);
			const { startTime, name, type, steps } = response.config?.metadata || {};
			const duration = resTimestamp.getTime() - (startTime || resTimestamp.getTime());

			const reqId = response.config?.metadata?.reqId || uuidv4();
			const AcqName = name || 'Axios';
			const AcqType = type || 'Response';
			const stepAction = steps || '';
			const step = `ACQ_${AcqName}_${AcqType}_${stepAction}_Res`;

			// Now use the evaluated values
			const finalCustomStatusCode = response.config?.metadata?.customStatusCode;
			let rawdata = '';

			const contentType = response.headers['content-type'];
			if (contentType?.includes('text/html')) {
				rawdata = 'html data received';
			} else {
				rawdata = response.data;
			}

			let responsePayload = {
				...enrichLogWithOrderAxios(order),
				status: finalCustomStatusCode || 'RESPONSE_FETCHED',
				step: step,
				title: `${step}: ${formattedTimestamp}`,
				timestamp: resTimestamp.toISOString(),
				rawMessage: sanitizeEncryptedPayloads(rawdata),
				type: 'axiosRes',
				apiEndPoint: buildFullUrl(response.config),
				extraData: {
					duration: `${duration}ms`,
					status: response.status,
				},
				statusCode: response.status,
				apiResTime: duration,
				logType: logType.info,
				reqId: reqId,
			};

			logWithEnrichment({ res: responsePayload });

			// return response;
			return Promise.resolve(response);
		},
		(error) => {
			const errorTimestamp = new Date();
			const formattedTimestamp = formatTimestamp(errorTimestamp);
			const config = error.config || {};
			config.metadata = config.metadata || {}; // Ensure metadata exists

			const { order, startTime, name, type, steps, evaluateResponse } = config.metadata;
			const duration = startTime ? errorTimestamp.getTime() - startTime : null;

			const reqId = config.metadata.reqId || uuidv4();
			const stepName = name || 'Axios';
			const stepType = type || (error.response ? 'Response' : 'Network'); // Differentiate error origin
			const stepAction = steps || '';
			const step = `${stepName} ${stepType} ${stepAction} Res`;

			// If there's an evaluation function, call it and update metadata
			if (evaluateResponse && typeof evaluateResponse === 'function') {
				const evaluation = evaluateResponse(error.response?.data);
				config.metadata = config.metadata || {};
				config.metadata.customStatusCode = evaluation.customStatusCode;
			}

			// Now use the evaluated values
			const finalCustomStatusCode = config.metadata.customStatusCode;
			let rawdata = '';

			const contentType = error.response?.headers['content-type'];
			if (contentType?.includes('text/html')) {
				rawdata = 'html data received';
			} else if (error.response?.data) {
				rawdata = { message: error.message, code: error.code };
			} else {
				rawdata = error.message || 'Unknown error occurred';
			}

			let errorPayload = {
				...enrichLogWithOrderAxios(order),
				status: finalCustomStatusCode || 'RESPONSE_ERROR',
				step: step + 'Error',
				title: `${step} Error: ${formattedTimestamp}`,
				timestamp: errorTimestamp.toISOString(),
				rawMessage: sanitizeEncryptedPayloads(rawdata),
				type: 'axiosError',
				apiEndPoint: buildFullUrl(config),
				logType: logType.error,
				statusCode: error.response?.status || 500,
				apiResTime: duration,
				reqId: reqId,
				extraData: {
					duration: duration ? `${duration}ms` : null,
					status: error.response?.status,
					statusText: error.response?.statusText,
					headers: error.response ? sanitizeSensitiveFields(error.response.headers || {}) : undefined,
					code: error.code, // Network error code like 'ECONNREFUSED'
					method: config.method?.toUpperCase(),
					isAxiosError: error.isAxiosError,
					// stack: error.stack // Optional: consider logging stack, can be verbose
				},
			};

			logWithEnrichment({ res: errorPayload }); // Log as a response-like error event

			let rejectionError;
			if (error instanceof Error) {
				rejectionError = error;
			} else if (typeof error === 'string') {
				rejectionError = new Error(error);
			} else {
				rejectionError = new Error(JSON.stringify(error));
			}
			return Promise.reject(rejectionError);
		}
	);

	return axiosInstance;
};

// Utility functions

/**
 * Sanitizes large encrypted payloads from rawMessage data before logging.
 * Replaces known encrypted fields (enc_request, enc_response, etc.) with a
 * placeholder indicating the field was present and its original length.
 * This prevents Kibana grok expression failures caused by oversized log lines.
 *
 * @param {*} data - The raw message data (string, object, or other)
 * @param {number} [maxFieldLength=500] - Max allowed length for any single string field
 * @returns {*} Sanitized data safe for logging
 */
function sanitizeEncryptedPayloads(data, maxFieldLength = 500) {
	if (!data) return data;

	// Known fields that contain encrypted/encoded blobs
	const encryptedFieldPatterns = [
		'enc_request',
		'enc_response',
		'encRequest',
		'encResponse',
		'encrypted_data',
		'encryptedData',
		'enc_val',
		'encVal',
	];

	// Handle string data (e.g. URL-encoded form data like "request_type=JSON&enc_request=abc123...")
	if (typeof data === 'string') {
		if (data.length <= maxFieldLength) return data;

		// Check if it's URL-encoded form data
		if (data.includes('=') && (data.includes('&') || data.includes('enc_'))) {
			const parts = data.split('&');
			const sanitizedParts = parts.map((part) => {
				const [key, ...valueParts] = part.split('=');
				const value = valueParts.join('=');
				const lowerKey = (key || '').toLowerCase();

				if (
					encryptedFieldPatterns.some((pattern) => lowerKey.includes(pattern.toLowerCase())) &&
					value &&
					value.length > maxFieldLength
				) {
					return `${key}=[ENCRYPTED:${value.length}chars]`;
				}
				return part;
			});
			return sanitizedParts.join('&');
		}

		// Plain long string — truncate with indicator
		if (data.length > maxFieldLength) {
			return data.substring(0, maxFieldLength) + `...[TRUNCATED:${data.length}chars]`;
		}
		return data;
	}

	// Handle object data (JSON payloads)
	if (typeof data === 'object' && data !== null) {
		if (Array.isArray(data)) {
			return data.map((item) => sanitizeEncryptedPayloads(item, maxFieldLength));
		}

		const sanitized = {};
		for (const [key, value] of Object.entries(data)) {
			const lowerKey = key.toLowerCase();

			// Check if this key matches a known encrypted field pattern
			if (encryptedFieldPatterns.some((pattern) => lowerKey.includes(pattern.toLowerCase()))) {
				if (typeof value === 'string' && value.length > maxFieldLength) {
					sanitized[key] = `[ENCRYPTED:${value.length}chars]`;
				} else {
					sanitized[key] = value;
				}
			} else if (typeof value === 'string' && value.length > maxFieldLength) {
				// Any unknown field that's excessively long — truncate
				sanitized[key] = value.substring(0, maxFieldLength) + `...[TRUNCATED:${value.length}chars]`;
			} else if (typeof value === 'object' && value !== null) {
				sanitized[key] = sanitizeEncryptedPayloads(value, maxFieldLength);
			} else {
				sanitized[key] = value;
			}
		}
		return sanitized;
	}

	return data;
}

function buildFullUrl(config) {
	if (!config) return '';

	const baseURL = config.baseURL || '';
	const url = config.url || '';

	if (url.startsWith('http')) {
		return url;
	}

	return `${baseURL}${url}`.replace(/\/+/g, '/').replace(':/', '://');
}

function sanitizeSensitiveFields(obj) {
	if (!obj || typeof obj !== 'object') return obj;

	const sensitiveFields = [
		'password',
		'token',
		'secret',
		'key',
		'authorization', // Common header for sensitive tokens
		'cookie', // Cookies can contain sensitive session info
		'credit_card',
		'ssn',
		'social_security',
		'passport',
		// Add other field names or patterns if needed
		'x-api-key',
		'client_secret',
	];

	const sanitized = Array.isArray(obj) ? [] : {}; // Initialize correctly for arrays and objects

	const sanitizeRecursive = (item, currentKey = '') => {
		// Pass currentKey for context
		if (Array.isArray(item)) {
			return item.map((subItem) => sanitizeRecursive(subItem, currentKey));
		} else if (item && typeof item === 'object') {
			const sanitizedItem = {};
			Object.keys(item).forEach((key) => {
				const lowerKey = key.toLowerCase();
				// Check if the key itself is sensitive or part of a sensitive pattern
				if (sensitiveFields.some((field) => lowerKey.includes(field))) {
					sanitizedItem[key] = '[REDACTED]';
				} else {
					sanitizedItem[key] = sanitizeRecursive(item[key], key);
				}
			});
			return sanitizedItem;
		}
		// For primitive values, check if their parent key was sensitive (already handled by key check)
		// This part might be redundant if key check is comprehensive
		const lowerCurrentKey = currentKey.toLowerCase();
		if (typeof item === 'string' && sensitiveFields.some((field) => lowerCurrentKey.includes(field))) {
			// This case is usually caught by redacting the parent object's key.
			// However, if a value itself needs redaction based on its parent key, this could be a place.
			// For simplicity, primary redaction is based on the key of the field.
		}
		return item;
	};

	// For the top-level object, iterate its keys
	if (Array.isArray(obj)) {
		return obj.map((element) => sanitizeRecursive(element));
	} else {
		Object.keys(obj).forEach((key) => {
			const lowerKey = key.toLowerCase();
			if (sensitiveFields.some((field) => lowerKey.includes(field))) {
				sanitized[key] = '[REDACTED]';
			} else {
				sanitized[key] = sanitizeRecursive(obj[key], key);
			}
		});
		return sanitized;
	}
}

// Create default instance
const axiosWithLogging = AxiosApiCall();

// Export both the instance and the factory function
module.exports = {
	default: axiosWithLogging,
	AxiosApiCall,
	// For backward compatibility, export as default export too
	...axiosWithLogging,
};
