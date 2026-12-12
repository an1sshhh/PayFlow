/**
 * @typedef {import('./types').LogData} LogData
 */

/**
 * Contract of a log sink. AppLogger fans every call out to all enabled sinks
 * (config.logging.enabledLoggers). A sink must never throw.
 * @interface ILogger
 */

/**
 * @function
 * @name ILogger#info
 * @param {LogData} data structured fields of the line
 * @param {unknown} [rawMessage] free payload (object, string, Error); masked before it is written
 * @returns {void}
 */

/**
 * @function
 * @name ILogger#warn
 * @param {LogData} data
 * @param {unknown} [rawMessage]
 * @returns {void}
 */

/**
 * @function
 * @name ILogger#error
 * @param {LogData} data
 * @param {unknown} [rawMessage]
 * @returns {void}
 */

/**
 * @function
 * @name ILogger#debug
 * @param {LogData} data
 * @param {unknown} [rawMessage]
 * @returns {void}
 */

module.exports = {};
