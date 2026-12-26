const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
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

	/**
	 * Initiates a payout transaction via Eko.
	 */
	async payoutTransaction(reqId, order, merchantInfo) {
		try {
			const credential = order.acquirer_info;
			const secretValue = await this.generateKeyAndTimestamp(credential);

			let paymentMode;
			if (order.transfer_type.mode === 'IMPS') {
				paymentMode = 5;
			} else if (order.transfer_type.mode === 'NEFT') {
				paymentMode = 4;
			} else {
				paymentMode = 13;
			}

			const reqObj = {
				initiator_id: credential.INITIATOR_ID,
				amount: Number(order.amount) / 100,
				payment_mode: paymentMode,
				client_ref_id: order.trans_id,
				recipient_name: order.transfer_type.beneficiary_name,
				ifsc: order.transfer_type.ifsc_code,
				account: order.transfer_type.account_number,
				service_code: 45,
				sender_name: order.trans_id,
				source: 'NEWCONNECT',
				tag: order.purpose,
				beneficiary_account_type: 1,
			};

			const url = `${credential.URL}user_code:${credential.USER_CODE}/settlement`;

			const response = await axios.post(url, reqObj, {
				headers: {
					developer_key: credential.DEVELOPER_KEY,
					'secret-key': secretValue.signature,
					'secret-key-timestamp': secretValue.currentTimestamp,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.eko,
					type: Type.seamless,
					steps: Steps.createOrder,
				},
			});

			const payoutData = response.data;

			if (payoutData.result === 'failure' || payoutData.status === 'FAILURE') {
				return {
					status: false,
					message: payoutData.message || 'Payout failed',
					raw_response: payoutData,
				};
			}

			return {
				status: true,
				pay_id: payoutData.response_type_id,
				message: payoutData.message || 'Payout successful',
				raw_response: payoutData,
			};
		} catch (error) {
			return {
				status: false,
				message: error.message || 'Critical error during payout',
				raw_response: error.response?.data || error,
			};
		}
	}

	/**
	 * Checks payout transaction status via Eko.
	 */
	async payoutTransactionStatus(reqId, order, merchantInfo) {
		try {
			const credential = order.acquirer_info;
			const secretValue = await this.generateKeyAndTimestamp(credential);

			const url = `${credential.STATUS_URL}${order.trans_id}?initiator_id=${credential.INITIATOR_ID}`;

			const response = await axios.get(url, {
				headers: {
					developer_key: credential.DEVELOPER_KEY,
					'secret-key': secretValue.signature,
					'secret-key-timestamp': secretValue.currentTimestamp,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.eko,
					type: Type.seamless,
					steps: Steps.statusCheck,
				},
			});

			const statusData = response.data;

			if (statusData.status === 'FAILURE' || statusData.Status === 'fail') {
				return {
					status: false,
					message: statusData.message || 'Status check failed',
					raw_response: statusData,
				};
			}

			return {
				status: true,
				pay_id: statusData.data?.bank_ref_num,
				status_code: statusData.data?.status,
				message: statusData.message || 'Status fetched',
				raw_response: statusData,
			};
		} catch (error) {
			return {
				status: false,
				message: error.message || 'Critical error during status check',
				raw_response: error.response?.data || error,
			};
		}
	}

	/**
	 * Generates HMAC-based secret and timestamp for Eko API.
	 */
	async generateKeyAndTimestamp(credential) {
		const base64key = Buffer.from(credential.SECRET_KEY).toString('base64');
		const currentTimestamp = new Date().getTime();
		const hmac = crypto.createHmac('sha256', base64key);
		hmac.update(currentTimestamp.toString());
		const hmacResult = hmac.digest('hex');
		const signature = Buffer.from(hmacResult).toString('base64');
		return {
			currentTimestamp,
			signature,
		};
	}
}

module.exports = { EkoSeamlessClient };
