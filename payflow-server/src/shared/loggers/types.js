/**
 * @typedef {object} LogData
 * @property {string} [step]        StepStatus value: what happened
 * @property {string} [reqId]       request id (req.requestId) or job id
 * @property {string} [merchantId]
 * @property {string} [paymentId]
 * @property {string} [refundId]
 * @property {number|string} [amount]   minor units
 * @property {string} [currency]
 * @property {string} [status]      resource status after the step
 * @property {string} [apiEndPoint] `METHOD /path`
 * @property {number|string} [statusCode] HTTP status of the response
 * @property {number|string} [durationMs]
 * @property {string} [gatewayCode]
 */

/** Log levels accepted by AppLogger / extraLogger. */
const logType = Object.freeze({
	info: 'info',
	warn: 'warn',
	error: 'error',
	debug: 'debug',
});

module.exports = { logType };
