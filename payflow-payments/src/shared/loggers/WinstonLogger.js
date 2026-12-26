const fs = require('fs');

const { createLogger, format } = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');

const { maskSensitiveData } = require('../utils/maskSensitiveData.js');

/**
 * @typedef {import('./types').LogData} LogData
 * @typedef {import('./ILogger').ILogger} ILogger
 */

// A single log line has to stay small enough for the Logstash grok stage; lines past ~75 KB were
// observed. The raw message is cut at this length with the same marker the axios logger uses.
const MAX_RAW_MESSAGE_LENGTH = 20000;

/**
 * Cuts an over-long raw message. Called on the already-masked string, so a cut can never leave an
 * unmasked fragment behind.
 * @param {string} message - The masked raw message.
 * @returns {string} The message, truncated with a length marker when it exceeds the limit.
 */
function truncateRawMessage(message) {
	if (typeof message !== 'string' || message.length <= MAX_RAW_MESSAGE_LENGTH) {
		return message;
	}
	return `${message.slice(0, MAX_RAW_MESSAGE_LENGTH)}...[TRUNCATED:${message.length}chars]`;
}

/**
 * WinstonLogger class for logging messages using Winston.
 * @class WinstonLogger
 * @implements {ILogger}
 */
class WinstonLogger {
	/** @private */
	winstonLogger;

	/**
	 * Creates an instance of WinstonLogger.
	 * @param {string} logpath - The path where log files will be stored.
	 * @param {string} [fileName='payflow_host_page'] - The base name for log files.
	 */
	constructor(logpath, fileName = 'payflow_host_page') {
		if (!fs.existsSync(logpath)) {
			fs.mkdirSync(logpath, { recursive: true });
		}

		const myFormat = format.printf((info) => {
			return `[${info.message.timestamp}][${info.level.toUpperCase()}][${
				info.message.step || ''
			}][${info.message.reqId}][${info.message.merchantOrderToken || ''}][${info.message.payflowTxnId || ''}][${
				info.message.merchantId || ''
			}][${info.message.amount || ''}][${info.message.currency || ''}][${info.message.status || ''}][${
				info.message.appName || ''
			}][${info.message.apiEndPoint || ''}][${
				info.message.userAgent || ''
			}][${info.message.statusCode}][${info.message.apiResTime}][${info.message.extraData || ''}] : [${info.message.rawMessage || ''}]`;
		});

		this.winstonLogger = createLogger({
			format: format.combine(format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }), myFormat),
			transports: [
				new DailyRotateFile({
					filename: `${logpath}/${fileName}_info_%DATE%.log`,
					datePattern: 'yyyy_MM_DD_HH',
					level: 'info',
					format: format((info) => {
						//NOSONAR
						return info.level === 'info' ? info : false;
					})(),
				}),
				new DailyRotateFile({
					filename: `${logpath}/${fileName}_error_%DATE%.log`,
					datePattern: 'yyyy_MM_DD_HH',
					level: 'error',
					format: format((info) => {
						//NOSONAR
						return info.level === 'error' ? info : false;
					})(),
				}),
			],
		});

		// A failed log write (disk full, permissions, rotation) is emitted as an 'error' event. With no
		// listener Node rethrows it and the whole process exits. Losing log lines is acceptable;
		// stopping a payment service because of them is not.
		this.winstonLogger.on('error', (error) => {
			console.error('WinstonLogger: log transport error:', error?.message);
		});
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

		let userAgentValue;
		if (data.userAgent === null || data.userAgent === undefined) {
			userAgentValue = String(data.userAgent);
		} else if (typeof data.userAgent === 'object') {
			userAgentValue = JSON.stringify(data.userAgent);
		} else {
			userAgentValue = data.userAgent || '';
		}

		let extraDataValue;
		if (data.extraData === null || data.extraData === undefined) {
			extraDataValue = '';
		} else if (typeof data.extraData === 'object') {
			extraDataValue = JSON.stringify(maskSensitiveData(data.extraData));
		} else {
			extraDataValue = maskSensitiveData(data.extraData) || '';
		}

		return {
			reqId: data.reqId || '',
			step: data.step || '',
			merchantOrderToken: data.merchantOrderToken || '',
			payflowTxnId: data.payflowTxnId || '',
			merchantId: data.merchantId || '',
			amount: data.amount || '',
			currency: data.currency || '',
			status: data.status || '',
			appName: data.appName || 'PayFlow Host Page',
			apiEndPoint: data.apiEndPoint || '',
			userAgent: userAgentValue,
			extraData: extraDataValue,
			statusCode: data.statusCode || '',
			apiResTime: data.apiResTime || '',
			timestamp: data.timestamp || new Date().toISOString(),
			rawMessage: truncateRawMessage(maskedRawMessage),
		};
	}

	/**
	 * Logs an informational message.
	 * @param {LogData} data - The structured log data.
	 * @param {unknown} rawMessage - The raw message or error object.
	 * @returns {void}
	 */
	info(data, rawMessage) {
		const logData = this.processLogData(data, rawMessage);
		this.winstonLogger.info(logData);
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
}

module.exports = WinstonLogger;
module.exports.MAX_RAW_MESSAGE_LENGTH = MAX_RAW_MESSAGE_LENGTH;
