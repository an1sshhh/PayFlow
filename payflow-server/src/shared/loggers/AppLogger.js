const WinstonLogger = require('./WinstonLogger.js');
const config = require('../../config.js');

/**
 * @typedef {import('./types').LogData} LogData
 */

const availableLoggers = {
	winston: () =>
		new WinstonLogger({
			directory: config.logging.directory,
			fileName: config.logging.fileName,
			level: config.logging.level,
			console: config.logging.console,
			maxFiles: config.logging.maxFiles,
			appName: config.appName,
		}),
};

/**
 * Application logger. Fans every call out to the sinks enabled in config.logging.enabledLoggers
 * (none while tests run). This is the ONLY way application code logs - console.* is not used.
 *
 *   AppLogger.info({ step: StepStatus.PAYMENT_CAPTURED, reqId, merchantId, paymentId, amount, currency }, { gatewayCode });
 *
 * A failing sink never breaks the caller.
 * @implements {import('./ILogger').ILogger}
 */
class AppLogger {
	constructor() {
		/** @private @type {import('./ILogger').ILogger[]} */
		this.loggers = [];
		for (const name of config.logging.enabledLoggers) {
			const create = availableLoggers[name];
			if (create) this.loggers.push(create());
		}
	}

	/** @private */
	dispatch(level, data, rawMessage) {
		for (const logger of this.loggers) {
			try {
				logger[level](data, rawMessage);
			} catch (error) {
				process.stderr.write(`AppLogger: ${level} sink failed: ${error?.message}\n`);
			}
		}
	}

	/** @param {LogData} data @param {unknown} [rawMessage] */
	info(data, rawMessage) {
		this.dispatch('info', data, rawMessage);
	}

	/** @param {LogData} data @param {unknown} [rawMessage] */
	warn(data, rawMessage) {
		this.dispatch('warn', data, rawMessage);
	}

	/** @param {LogData} data @param {unknown} [rawMessage] */
	error(data, rawMessage) {
		this.dispatch('error', data, rawMessage);
	}

	/** @param {LogData} data @param {unknown} [rawMessage] */
	debug(data, rawMessage) {
		this.dispatch('debug', data, rawMessage);
	}

	/** Closes every sink (graceful shutdown); resolves when their last lines are written. */
	async close() {
		for (const logger of this.loggers) {
			try {
				if (typeof logger.close === 'function') await logger.close();
			} catch (error) {
				process.stderr.write(`AppLogger: closing a sink failed: ${error?.message}\n`);
			}
		}
	}
}

module.exports = new AppLogger();
