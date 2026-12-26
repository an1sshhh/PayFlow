const db_auth = require('../../../../../database/models/apiAuth.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class MetapaySeamlessClient extends IAcquirerClient {

	/**
	 * Initiates a payout transaction with Metapay
	 */
	async payoutTransaction(reqId, order, merchant_info) {
		try {
			const credential = order.acquirer_info;
			let req_obj = {};

			// Generate token
			let token = await this.getToken(reqId, order, credential, 'direct_api');

			if (order.transfer_type.type == 'bank') {
				req_obj = {
					cust_order_id: order.trans_id,
					amount: Number(Number(order.amount) / 100).toFixed(2),
					payment_mode: order.transfer_type.mode,
					recipient_name: order.purpose,
					recipient_email: token.merchantdata.email_id,
					recipient_phone: order.phonenumber,
					ifsc: order.transfer_type.ifsc_code,
					account: order.transfer_type.account_number,
					beneficiary_account_type: order.transfer_type.type,
				};
			}

			const payout_data = await this.createPayout(reqId, order, token, credential, req_obj);

			if (payout_data.result == 'failure') {
				return {
					success: false,
					data: {
						status_code: 'FAILURE',
						message: payout_data.message || 'Payout failed',
						acquirer_transaction_id: payout_data.pay_id || '',
						payment_ref: order._id,
						payment_type: order.transfer_type,
						payment_id: order.trans_id,
						raw_response: payout_data,
					},
				};
			}

			if (order.transfer_type.type == 'bank') {
				payout_data.pay_id = payout_data.data.payment_id;
				payout_data.status = payout_data.data.transaction_status;
				payout_data.token = token.token;
			}

			return {
				success: true,
				data: {
					status_code: payout_data.status || 'SUCCESS',
					message: payout_data.message || 'Payout initiated successfully',
					acquirer_transaction_id: payout_data.pay_id,
					payment_ref: order._id,
					payment_type: order.transfer_type,
					payment_id: order.trans_id,
					raw_response: payout_data,
				},
			};
		} catch (error) {
			console.log('--METAPAY payout error:', error);
			return {
				success: false,
				data: {
					status_code: 'FAILURE',
					message: error.message || 'Payout transaction failed',
					acquirer_transaction_id: '',
					payment_ref: order._id,
					payment_type: order.transfer_type,
					payment_id: order.trans_id,
					raw_response: error.response?.data || { error: error.message },
				},
			};
		}
	}

	/**
	 * Checks the status of a payout transaction
	 */
	async payoutTransactionStatus(reqId, order, merchant_info) {
		try {
			const credential = order.acquirer_info;
			let req_obj = {
				orderNo: order.trans_id,
			};

			if (order.transfer_type.type == 'upi') {
				req_obj = {
					order_id: order.trans_id,
				};
			}
			if (order.transfer_type.type == 'bank') {
				req_obj = {
					order_id: order.trans_id,
				};
			}

			// Get existing token
			let token = await this.getToken(reqId, order, credential, 'status_api');

			const enc_acquirer_resp = await this.fetchPayment(reqId, order, req_obj, credential, token);

			if (enc_acquirer_resp.status == 'FAILURE' || enc_acquirer_resp.Status == 'fail') {
				return {
					success: false,
					data: {
						status_code: 'FAILURE',
						message: enc_acquirer_resp.message || 'Status check failed',
						acquirer_transaction_id: enc_acquirer_resp.pay_id || '',
						payment_ref: order._id,
						payment_type: order.transfer_type,
						payment_id: order.trans_id,
						raw_response: enc_acquirer_resp,
					},
				};
			}

			if (order.transfer_type.type == 'bank') {
				enc_acquirer_resp.pay_id = enc_acquirer_resp.data.payment_id;
				enc_acquirer_resp.status = enc_acquirer_resp.data.transaction_status;
			}

			return {
				success: true,
				data: {
					status_code: enc_acquirer_resp.status || 'SUCCESS',
					message: enc_acquirer_resp.message || 'Status retrieved successfully',
					acquirer_transaction_id: enc_acquirer_resp.pay_id,
					payment_ref: order._id,
					payment_type: order.transfer_type,
					payment_id: order.trans_id,
					raw_response: enc_acquirer_resp,
				},
			};
		} catch (error) {
			console.log('--METAPAY status check error:', error);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: error.message || 'Status check failed',
					acquirer_transaction_id: '',
					payment_ref: order._id,
					payment_type: order.transfer_type,
					payment_id: order.trans_id,
					raw_response: error.response?.data || { error: error.message },
				},
			};
		}
	}

	/**
	 * Gets authentication token from database or creates new one
	 */
	async getToken(reqId, order, credential, tag) {
		try {
			const db_auth_response = await db_auth
				.find(
					{
						supplier: 'metapay',
					},
					{
						auth_token: 1,
						counter: 1,
					}
				)
				.sort({
					_id: -1,
				})
				.limit(1);

			if (db_auth_response && db_auth_response.length > 0 && db_auth_response[0].counter < 101) {
				if (tag == 'direct_api') {
					// Update token counter
					await db_auth.updateOne(
						{
							_id: db_auth_response[0]._id,
						},
						{
							counter: db_auth_response[0].counter ? db_auth_response[0].counter + 1 : 1,
						}
					);
				}
				return JSON.parse(db_auth_response[0].auth_token);
			} else {
				const response = await axios.post(
					credential.URL + 'get_payment_token',
					{},
					{
						headers: {
							'API-KEY': credential.API_KEY,
							SECRET: credential.SECRET,
							EWALLET: credential.EWALLET,
						},
						metadata: {
							reqId: reqId,
							order: order,
							name: AcqName.metapay,
							type: Type.seamless,
							steps: Steps.getToken,
						},
					}
				);

				const token_resp = response.data;

				await new db_auth({
					auth_token: JSON.stringify(token_resp),
					counter: 1,
					supplier: 'metapay',
				}).save();

				return token_resp;
			}
		} catch (err) {
			console.log('--METAPAY token error:', err);
			throw err;
		}
	}

	/**
	 * Creates a payout order with Metapay
	 */
	async createPayout(reqId, order, token, credential, data) {
		try {
			const response = await axios.post(credential.URL + 'custom_create_payout_order', data, {
				headers: {
					SECRET: credential.SECRET,
					token: token.token,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.metapay,
					type: Type.seamless,
					steps: Steps.createOrder,
				},
			});

			return response.data;
		} catch (error) {
			console.log('--METAPAY create payout error:', error);
			throw error;
		}
	}

	/**
	 * Fetches payment status from Metapay
	 */
	async fetchPayment(reqId, order, orderid, credential, token) {
		try {
			const response = await axios.post(credential.URL + 'fetch_payment', orderid, {
				headers: {
					SECRET: credential.SECRET,
					token: token.token,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.metapay,
					type: Type.seamless,
					steps: Steps.statusCheck,
				},
			});

			return response.data;
		} catch (error) {
			console.log('--METAPAY fetch payment error:', error);
			throw error;
		}
	}
}

// Export both the class and legacy functions for backward compatibility
module.exports = { MetapaySeamlessClient };
