/**
 * @typedef {import('./types').LogData} LogData
 */

/**
 * Represents a logger interface.
 * Classes implementing this interface must provide methods for logging informational and error messages.
 * @interface ILogger
 */

/**
 * Logs informational messages.
 * @function
 * @name ILogger#info
 * @param {LogData} data - The structured log data.
 * @param {unknown} rawMessage - The raw message or error object.
 * @returns {Promise<void>|void} A promise if the operation is asynchronous, otherwise void.
 */

/**
 * Logs error messages.
 * @function
 * @name ILogger#error
 * @param {LogData} data - The structured log data.
 * @param {unknown} rawMessage - The raw message or error object.
 * @returns {Promise<void>|void} A promise if the operation is asynchronous, otherwise void.
 */

// Export an empty object to make this file a module for JSDoc import types.
module.exports = {};
