const fs = require('fs');

const { createLogger, format, transports } = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');

const { maskSensitiveData, maskString } = require('../utils/maskSensitiveData.js');

/**
 * @typedef {import('./types').LogData} LogData
 */

// One line has to stay readable in a terminal and cheap to ship; longer payloads are cut.
const MAX_RAW_MESSAGE_LENGTH = 8000;
// A log file that cannot be written (disk full, permissions) is reported on stderr at most this often.
const SINK_ERROR_REPORT_MS = 60 * 1000;
// How long close() waits for the last lines to reach the files.
const CLOSE_TIMEOUT_MS = 1000;

// Structured slots are printed between brackets, so brackets and line breaks inside a value
// would let a caller forge or split a line.
const cleanSlot = (value) => {
	if (value === undefined || value === null) return '';
	return maskString(String(value))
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

		this.files = [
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
		const sinks = toConsole ? [...this.files, new transports.Console({ level })] : this.files;

		this.winstonLogger = createLogger({
			level,
			format: format.combine(format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }), lineFormat),
			transports: sinks,
			exitOnError: false,
		});

		// An 'error' event nobody listens to would stop the process. The rotating file reports write
		// errors on its logStream only; everything else arrives at the logger.
		this.lastSinkErrorAt = -Infinity;
		const report = (error) => this.reportSinkError(error);
		for (const file of this.files) file.logStream.on('error', report);
		this.winstonLogger.on('error', report);
	}

	/** @private */
	reportSinkError(error) {
		const now = Date.now();
		if (now - this.lastSinkErrorAt < SINK_ERROR_REPORT_MS) return;
		this.lastSinkErrorAt = now;
		process.stderr.write(`WinstonLogger: log file error: ${error?.message}\n`);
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

	/**
	 * Flushes and closes the file handles (graceful shutdown).
	 * @returns {Promise<void>} resolves when the last lines are written, or after CLOSE_TIMEOUT_MS
	 */
	close() {
		const flushed = Promise.all(this.files.map((file) => new Promise((resolve) => file.once('finish', resolve))));
		this.winstonLogger.close();
		let timer = null;
		const deadline = new Promise((resolve) => {
			timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
		});
		return Promise.race([flushed, deadline]).then(() => clearTimeout(timer));
	}
}

module.exports = WinstonLogger;
