const { availableLoggers, enabledLoggers } = require('../../config');

/**
 * @typedef {import('./types').LogData} LogData
 */

/**
 * AppLogger class that aggregates multiple loggers.
 * It dispatches log messages to all configured loggers.
 * @class AppLogger
 * @implements {import('./ILogger').ILogger}
 */
class AppLogger {
	/**
	 * @private
	 * @type {import('./ILogger').ILogger[]}
	 */
	loggers = [];

	constructor() {
		for (const loggerName of enabledLoggers) {
			const createLogger = availableLoggers[loggerName];
			if (createLogger) {
				this.loggers.push(createLogger());
			}
		}
	}

	/**
	 * Logs an informational message through all configured loggers.
	 * @param {LogData} data - The structured log data.
	 * @param {unknown} rawMessage - The raw message or error object.
	 * @returns {void}
	 */
	info(data, rawMessage) {
		this.loggers.forEach((logger) => {
			// Check if logger.info is async and handle promise if necessary,
			// though current ILogger definition allows sync or async.
			// For simplicity, assuming sync or fire-and-forget async.
			try {
				const result = logger.info(data, rawMessage);
				if (result && typeof result.catch === 'function') {
					result.catch((err) => console.error('Error in logger info:', err));
				}
			} catch (err) {
				console.error('Synchronous error in logger info:', err);
			}
		});
	}

	/**
	 * Logs an error message through all configured loggers.
	 * @param {LogData} data - The structured log data.
	 * @param {unknown} rawMessage - The raw message or error object.
	 * @returns {void}
	 */
	error(data, rawMessage) {
		this.loggers.forEach((logger) => {
			try {
				const result = logger.error(data, rawMessage);
				if (result && typeof result.catch === 'function') {
					result.catch((err) => console.error('Error in logger error:', err));
				}
			} catch (err) {
				console.error('Synchronous error in logger error:', err);
			}
		});
	}
}

// Export a singleton instance of AppLogger
module.exports = new AppLogger();
