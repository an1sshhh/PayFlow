const { viewTypes } = require('../../../types.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class EkoSeamlessClient extends IAcquirerClient {

	/**
	 * Initial createOrder step for Eko seamless.
	 * Returns a HOST_FORM payload carrying the order object.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		// Eko seamless does not require immediate API call for payment creation.
		return {
			status: true,
			type: viewTypes.HOST_FORM,
			form: order,
		};
	}
}

module.exports = { EkoSeamlessClient };
