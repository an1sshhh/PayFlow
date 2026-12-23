const fs = require('fs');

const { createLogger, format, transports } = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');

const { maskSensitiveData } = require('../utils/maskSensitiveData.js');

/**
 * @typedef {import('./types').LogData} LogData
 */

// One line has to stay readable in a terminal and cheap to ship; longer payloads are cut.
const MAX_RAW_MESSAGE_LENGTH = 8000;

// Structured slots are printed between brackets, so brackets and line breaks inside a value
// would let a caller forge or split a line.
const cleanSlot = (value) => {
	if (value === undefined || value === null) return '';
	return String(value)
		.replace(/[[\]\r\n]/g, ' ')
		.slice(0, 200);
};

const stringifyRaw = (rawMessage) => {
	if (rawMessage === undefined || rawMessage === null || rawMessage === '') return '';
	const masked = maskSensitiveData(rawMessage);
	let text;
	try {
		text = typeof masked === 'string' ? masked : JSON.stringify(masked);
	} catch {
		text = '[Unserializable]';
	}
	text = String(text).replace(/[\r\n]+/g, ' ');
	if (text.length > MAX_RAW_MESSAGE_LENGTH) {
		return `${text.slice(0, MAX_RAW_MESSAGE_LENGTH)}...[TRUNCATED:${text.length}chars]`;
	}
	return text;
};

/**
 * Winston sink: one daily-rotated file for everything and one for errors only.
 *
 * Line format (fixed column order, empty slots stay empty):
 *   [timestamp][LEVEL][step][reqId][merchantId][paymentId][amount][currency][status][app][apiEndPoint][statusCode][durationMs] : rawMessage
 *
 * @implements {import('./ILogger').ILogger}
 */
class WinstonLogger {
	/**
	 * @param {object} options
	 * @param {string} options.directory where the files are written
	 * @param {string} options.fileName base name of the files
	 * @param {string} [options.level] minimum level (default info)
	 * @param {boolean} [options.console] also print to stdout
	 * @param {string} [options.maxFiles] retention, e.g. '14d'
	 * @param {string} [options.appName]
	 */
	constructor({ directory, fileName, level = 'info', console: toConsole = false, maxFiles = '14d', appName = '' }) {
		if (!fs.existsSync(directory)) {
			fs.mkdirSync(directory, { recursive: true });
		}
		this.appName = appName;

		const lineFormat = format.printf((info) => {
			const data = info.data || {};
			const slots = [
				info.timestamp,
				info.level.toUpperCase(),
				data.step,
				data.reqId,
				data.merchantId,
				data.paymentId || data.refundId,
				data.amount,
				data.currency,
				data.status,
				this.appName,
				data.apiEndPoint,
				data.statusCode,
				data.durationMs,
			];
			return `${slots.map((slot) => `[${cleanSlot(slot)}]`).join('')} : ${info.raw || ''}`;
		});

		const sinks = [
			new DailyRotateFile({
				filename: `${directory}/${fileName}_%DATE%.log`,
				datePattern: 'YYYY_MM_DD',
				maxFiles,
				level,
			}),
			new DailyRotateFile({
				filename: `${directory}/${fileName}_error_%DATE%.log`,
				datePattern: 'YYYY_MM_DD',
				maxFiles,
				level: 'error',
			}),
		];
		if (toConsole) sinks.push(new transports.Console({ level }));

		this.winstonLogger = createLogger({
			level,
			format: format.combine(format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }), lineFormat),
			transports: sinks,
			exitOnError: false,
		});
	}

	/** @private */
	write(level, data, rawMessage) {
		this.winstonLogger.log({ level, message: '', data: data || {}, raw: stringifyRaw(rawMessage) });
	}

	/** @param {LogData} data @param {unknown} [rawMessage] */
	info(data, rawMessage) {
		this.write('info', data, rawMessage);
	}

	/** @param {LogData} data @param {unknown} [rawMessage] */
	warn(data, rawMessage) {
		this.write('warn', data, rawMessage);
	}

	/** @param {LogData} data @param {unknown} [rawMessage] */
	error(data, rawMessage) {
		this.write('error', data, rawMessage);
	}

	/** @param {LogData} data @param {unknown} [rawMessage] */
	debug(data, rawMessage) {
		this.write('debug', data, rawMessage);
	}

	/** Flushes and closes the file handles (graceful shutdown). */
	close() {
		this.winstonLogger.close();
	}
}

module.exports = WinstonLogger;
