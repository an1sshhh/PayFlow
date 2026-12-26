/**
 * JSDoc type definition for customer information.
 * @typedef {object} CustInfo
 * @property {string} [name] - Customer's name.
 * @property {string} [email] - Customer's email address.
 * @property {string} [phone] - Customer's phone number.
 */

/**
 * JSDoc type definition for log data.
 * @typedef {object} LogData
 * @property {string} [step] - The step in the process where the log occurred.
 * @property {string} [merchantOrderToken] - Merchant's order token.
 * @property {string} [payflowTxnId] - PayFlow transaction ID.
 * @property {string} [merchantId] - Merchant's ID.
 * @property {CustInfo} [custInfo] - Customer information.
 * @property {string|number} [amount] - Transaction amount.
 * @property {string} [currency] - Transaction currency.
 * @property {string} [status] - Status of the transaction or event.
 * @property {string} [appName] - Name of the application.
 * @property {string} [apiEndPoint] - API endpoint being called.
 * @property {any} [userAgent] - User agent string.
 * @property {unknown} [extraData] - Any additional data to log.
 * @property {string} orderId - Order ID.
 * @property {string} title - Title of the log entry.
 * @property {string} timestamp - Timestamp of the log entry.
 * @property {'req'|'res'} type - Type of log (request or response).
 */

const logType = Object.freeze({
	info: 'INFO',
	error: 'ERROR',
});

// Export an empty object to make this file a module for JSDoc import types.
module.exports = { logType };
