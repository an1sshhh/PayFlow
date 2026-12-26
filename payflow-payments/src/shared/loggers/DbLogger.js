/**
 * @typedef {import('./ILogger').ILogger} ILogger
 * @typedef {import('./types').LogData} LogData
 */
const OrderModel = require('../../database/models/order.js');
const OrderLogs = require('../../database/models/orderLogs.js'); // Adjusted path assuming standard Node resolution
const { getTimezoneAdjustedTime } = require('../utils/timezone.js');

/**
 * DbLogger class for logging messages to a database.
 * @class DbLogger
 * @implements {ILogger}
 */
class DbLogger {
	/**
	 * Logs an informational message to the database.
	 * @param {LogData} data - The structured log data.
	 * @param {any} rawData - The raw data to be logged.
	 * @returns {Promise<void>} A promise that resolves when the log entry is saved.
	 */
	async info(data, rawData) {
		try {
			const { orderId, title: originalTitle } = data;
			if (!orderId) {
				console.error('Order ID is required for logging.');
				return;
			}

			const order = await OrderModel.findById(orderId, 'merchant').lean();
			if (!order) {
				console.error(`Order ${orderId} not found; skipping log.`);
				return;
			}

			const { formattedTime } = await getTimezoneAdjustedTime(order.merchant?.id);

			let title = originalTitle.replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/, formattedTime);
			if (!title.includes(formattedTime)) {
				title = `${title} ${formattedTime}`;
			}

			const logEntry = new OrderLogs({
				orderid: orderId,
				title,
				rawdata: rawData,
			});
			await logEntry.save();
		} catch (error) {
			console.error('Error inserting log entry:', error);
			throw error;
		}
	}

	/**
	 * Logs an error message to the database. Currently, it calls the info method.
	 * @param {LogData} data - The structured log data.
	 * @param {any} rawData - The raw data to be logged.
	 * @returns {Promise<void>} A promise that resolves when the log entry is saved.
	 */
	async error(data, rawData) {
		// Consider if error logs should be handled differently, e.g., different table or flag
		return this.info(data, rawData);
	}
}

module.exports = DbLogger;
