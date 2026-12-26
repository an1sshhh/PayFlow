class IAcquirerClient {
	constructor() {
		if (this.constructor === IAcquirerClient) {
			throw new Error("Abstract classes can't be instantiated.");
		}
	}

	/**
	 * Creates an order with the acquirer.
	 * @param {object} order - The order details.
	 * @param {object} merchantInfo - The merchant information.
	 * @param {object} credential - The acquirer credentials.
	 * @returns {Promise<object>} The result of the order creation.
	 */
	async createOrder(order, merchantInfo, credential) {
		throw new Error('Method "createOrder()" must be implemented.');
	}

	/**
	 * Checks the status of a transaction with the acquirer.
	 * @param {object} order - Details of the transaction to check.
	 * @param {object} credential - The acquirer credentials.
	 * @returns {Promise<object>} The status check result.
	 */
	async statusCheck(order, credential) {
		throw new Error('Method "statusCheck()" must be implemented.');
	}

	/**
	 * Handles webhook notifications from the acquirer.
	 * @param {object} webhookData - The data received from the webhook.
	 * @param {object} credential - The acquirer credentials.
	 * @returns {Promise<object>} The result of processing the webhook.
	 */
	async webhook(webhookData, credential) {
		throw new Error('Method "webhook()" must be implemented.');
	}
}

module.exports = IAcquirerClient;
