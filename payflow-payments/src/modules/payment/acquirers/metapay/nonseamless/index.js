const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Metapay terminal failure `transaction_status` values (proprietary strings —
// the status API / webhook send e.g. 'Completed' | 'failure'; compared lower-cased).
const METAPAY_FAILURE_STATUSES = ['failure', 'failed', 'declined', 'cancelled', 'canceled', 'expired', 'voided'];
const METAPAY_USER_CANCEL_STATUSES = ['cancelled', 'canceled'];

/**
 * True when a Metapay `transaction_status` is a terminal failure state.
 * Pending/processing states must NOT produce failure fields.
 * @param {string|null|undefined} transactionStatus - Metapay transaction_status
 * @returns {boolean}
 */
function isMetapayFailureStatus(transactionStatus) {
	return METAPAY_FAILURE_STATUSES.includes(String(transactionStatus || '').toLowerCase());
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Metapay transaction payload (`{ transaction_status, message, ... }`).
 * Metapay codes are proprietary (not ISO 8583), so an explicit message is
 * always passed. Customer cancellations map to USER; failures whose message
 * indicates 3DS/OTP/authentication map to step '3DS'.
 * @param {object} data - Metapay transaction payload (status API `data` or webhook `body.data`)
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyMetapayFailure(data = {}) {
	const transactionStatus = String(data.transaction_status || '').toLowerCase();
	const message = data.message || null;
	const isUserCancel = METAPAY_USER_CANCEL_STATUSES.includes(transactionStatus) || /cancel/i.test(message || '');
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(message || '');
	return {
		source: isUserCancel ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code: data.response_code || data.transaction_status || null,
		message: message || 'Metapay payment failed',
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class MetapayNonSeamlessClient extends IAcquirerClient {

	/**
	 * Creates a hosted‑page payment request with Metapay.
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order – The order document (MongoDB).
	 * @param {object} merchantInfo – Merchant details (unused here, but kept for signature).
	 * @param {object} credential – Contains API credentials.
	 * @returns {Promise<object>} – { success, render_details } or error object.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const order_token = await this.getToken(reqId, order, credential);
			if (!order_token.token) {
				// Persist failure classification directly — some createOrder callers
				// do not persist the flat failure_* fields from the return object.
				const failure = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: order_token.response_code || order_token.result || null,
					message: order_token.message || 'Failed to get payment token from Metapay',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
				} catch (_dbErr) {
					console.error('Failed to persist Metapay createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: 'Failed to get payment token',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Create Order Failed.',
					},
					...toStatusFailureFields(failure),
				};
			}

			await Order.updateOne({ _id: order._id }, { temp_order_id: order_token.token });

			const custom_order = await this.createOrderCustom(reqId, order, credential, order_token.token);

			if (custom_order.data?.approval_url) {
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					actionUrl: custom_order.data.approval_url,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: custom_order.data.approval_url,
						data: { action_url: custom_order.data.approval_url },
					},
					acquirer_type: AcqName.metapay + '_' + Type.nonseamless,
				};
			}

			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			const failure = {
				source: FAILURE_SOURCES.ACQUIRER,
				code: custom_order.response_code || custom_order.result || null,
				message: custom_order.message || 'No approval URL received from Metapay',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Metapay createOrder failure_reason to DB:', _dbErr);
			}

			return {
				success: false,
				message: 'No approval URL received',
				acquirer_down: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Create Order Failed.',
				},
				...toStatusFailureFields(failure),
			};
		} catch (err) {
			console.error('Error in Metapay createOrder:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error with Metapay';
			const acquirerDown = err.isAxiosError && !err.response;

			// Genuine Metapay error body → ACQUIRER; exception/network error → OUR_END.
			const acquirerErrorBody = err.response?.data;
			const failure = {
				source: acquirerErrorBody ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code:
					acquirerErrorBody?.response_code ||
					acquirerErrorBody?.result ||
					String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
				raw: acquirerErrorBody
					? { result: acquirerErrorBody.result || null, message: acquirerErrorBody.message || null }
					: null,
			};
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Metapay createOrder failure_reason to DB:', _dbErr);
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Create Order Failed',
				},
				...toStatusFailureFields(failure),
			};
		}
	}

	/**
	 * Checks payment status for a given Metapay transaction.
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order – Should include temp_order_id and acquirer_info.
	 * @param {object} credential – Contains API credentials.
	 * @returns {Promise<object>} – { success, data } or { success: false, message }.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const status_resp = await this.acquireStatusCall(reqId, order);

			if (!status_resp.data?.transaction_status) {
				return {
					success: false,
					message: 'Status check failed: Missing transaction status in response.',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Metapay Status Check Failed: Invalid response.',
					},
				};
			}

			// Acquirer-wise failure classification: only on terminal failure states
			// (pending/success never emit failure_* fields, so the generic
			// clear-on-success in the persistence layer keeps working).
			const failureDetails = isMetapayFailureStatus(status_resp.data.transaction_status)
				? toStatusFailureFields(classifyMetapayFailure(status_resp.data))
				: {};

			return {
				success: true,
				data: {
					status_code: status_resp.data.transaction_status,
					payment_ref: status_resp.data.order_id,
					payment_id: status_resp.data.pg_order_id,
					message: status_resp.data.message,
					raw_response: status_resp,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('Error in Metapay statusCheck:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error during Metapay status check';
			const acquirerDown = err.isAxiosError && !err.response;

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Metapay Status Check Failed',
				},
			};
		}
	}

	/**
	 * Handles incoming Metapay webhooks.
	 * @param {object} webhookData – The JSON payload from Metapay.
	 * @returns {Promise<object>} – { success, message }.
	 */
	async webhook(webhookData) {
		let acquirerName = `${AcqName.metapay}_${Type.nonseamless}`;
		try {
			const statusMap = {
				Completed: 'CAPTURED',
				failure: 'FAIL',
			};

			if (!webhookData.body?.data?.transaction_status) {
				console.error('Invalid Metapay webhook data received:', webhookData);
				return {
					status: false,
					message: 'Invalid webhook data received',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			const status = statusMap[webhookData.body.data.transaction_status] || 'PENDING';

			// Acquirer-wise failure classification for failed payments only
			// (additive — status mapping above is unchanged; PENDING/CAPTURED
			// never write failure_reason).
			const webhookUpdateSet = {
				status,
				acquirer_transaction_id: webhookData.body.data.pg_order_id || '',
			};
			if (status === 'FAIL') {
				const failureInput = classifyMetapayFailure(webhookData.body.data);
				webhookUpdateSet.failure_reason = normalizeFailure({
					...failureInput,
					step: failureInput.step === FAILURE_STEPS.THREE_DS ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.WEBHOOK,
					raw: {
						transaction_status: webhookData.body.data.transaction_status || null,
						message: webhookData.body.data.message || null,
					},
				});
			}

			let order = await Order.findOneAndUpdate(
				{ trans_id: webhookData.body.data.order_id },
				{
					$set: webhookUpdateSet,
				},
				{
					new: true,
					lean: true,
				}
			);

			if (!order) {
				return {
					status: false,
					message: 'Order not found for webhook update',
					status_code: status,
					transaction_id: '',
					pay_id: webhookData.body.data.pg_order_id || '',
					req_body: webhookData,
					acqName: acquirerName,
				};
			}

			return {
				status: true,
				order,
				status_code: status,
				transaction_id: order?.trans_id || '',
				pay_id: webhookData.body.data.pg_order_id || '',
				req_body: webhookData,
				acqName: acquirerName,
			};
		} catch (error) {
			console.error('Error in Metapay webhook response:', error);
			return {
				status: false,
				message: 'Error processing Metapay webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}

	async createOrderCustom(reqId, order, credential, token) {
		const options = {
			method: 'POST',
			url: credential.URL + 'create_order_custom',
			headers: {
				SECRET: credential.SECRET,
				token: token,
				'Content-Type': 'application/json',
			},
			data: {
				order_id: order.trans_id,
				amount: Number(order.amount),
				currency: order.curr_code.toUpperCase(),
				name: `${order.customer_first_name} ${order.customer_last_name}`,
				cust_email: order.customer_email,
				cust_phone: order.customer_mobile,
				description: 'Payment',
				merchant_success_url: `${appUrl}/core/payment/response/${order._id}`,
				merchant_cancel_url: `${appUrl}/core/payment/response/${order._id}`,
			},
			metadata: { reqId, order, name: AcqName.metapay, type: Type.nonseamless, steps: Steps.createOrder },
		};

		const response = await axios(options);
		return response.data;
	}

	async getToken(reqId, order, credential) {
		const options = {
			method: 'POST',
			url: credential.URL + 'get_payment_token',
			headers: {
				'API-KEY': credential.API_KEY,
				SECRET: credential.SECRET,
				EWALLET: credential.EWALLET,
			},
			metadata: { reqId, order, name: AcqName.metapay, type: Type.nonseamless, steps: 'getToken' },
		};

		const response = await axios(options);
		return response.data;
	}

	async acquireStatusCall(reqId, order) {
		const options = {
			method: 'POST',
			url: order.acquirer_info.STATUS_URL,
			headers: {
				SECRET: order.acquirer_info.SECRET,
				token: order.temp_order_id,
				'Content-Type': 'application/json',
			},
			data: {
				order_id: order.trans_id,
			},
			metadata: { reqId, order, name: AcqName.metapay, type: Type.nonseamless, steps: Steps.statusCheck },
		};

		const response = await axios(options);
		return response.data;
	}
}

module.exports = { MetapayNonSeamlessClient };
