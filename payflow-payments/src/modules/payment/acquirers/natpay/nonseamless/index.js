const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// NatPay terminal failure statuses (status API `data.response` / webhook
// `transaction_status`, compared upper-cased). Cancellation states are
// customer-side and classified as USER.
const NATPAY_FAILURE_STATUSES = ['FAIL', 'FAILED', 'FAILURE', 'DECLINE', 'DECLINED', 'REJECTED', 'ERROR', 'EXPIRED', 'VOID', 'VOIDED'];
const NATPAY_USER_CANCEL_STATUSES = ['CANCEL', 'CANCELED', 'CANCELLED'];

/**
 * Whether a NatPay status string represents a terminal payment failure
 * (including customer cancellation). Pending/success states return false.
 * @param {string|null|undefined} status - NatPay status string
 * @returns {boolean}
 */
function isNatpayFailureStatus(status) {
	const key = String(status || '').toUpperCase();
	return NATPAY_FAILURE_STATUSES.includes(key) || NATPAY_USER_CANCEL_STATUSES.includes(key);
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * NatPay status. NatPay statuses are proprietary strings (not ISO 8583), so an
 * explicit message is always set. Cancellation statuses map to USER; 3DS /
 * authentication failures (detected from the message) map step to '3DS',
 * otherwise 'AUTHORIZATION'.
 * @param {string|null|undefined} status - NatPay status string (`data.response` / `transaction_status`)
 * @param {string|null|undefined} message - NatPay human-readable message, if any
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyNatpayFailure(status, message) {
	const key = String(status || '').toUpperCase();
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat/i.test(message || '');
	return {
		source: NATPAY_USER_CANCEL_STATUSES.includes(key) ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code: status || null,
		message: message || 'NatPay payment failed',
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class NatpayNonSeamlessClient extends IAcquirerClient {

	/**
	 * Creates a transaction with NatPay.
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} merchantInfo - Merchant details.
	 * @param {object} credential - Contains { TOKEN, MERCHANT_ID, URL }.
	 * @returns {Promise<object>} - { success, render_details } or error object.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const data = {
				token: credential.TOKEN,
				merchant_id: credential.MERCHANT_ID,
				txn_id: order.trans_id,
				callback: appUrl + '/core/payment/response/' + order._id,
				amount: Number(order.amount),
			};

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'post_form',
					type: 'POST_FORM',
					action_url: credential.URL,
					form_fields: data,
					method: 'POST',
				},
				acquirer_type: AcqName.natpay + '_' + Type.nonseamless,
			};
		} catch (err) {
			console.error('Error in NatPay createOrder:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error with NatPay';
			const acquirerDown = err.isAxiosError && !err.response;

			// Acquirer-wise failure classification (additive — flow unchanged).
			// createOrder here makes no acquirer call (it only builds the POST
			// form), so any exception is on our end. Persist failure_reason
			// directly — some createOrder callers do not persist the flat
			// failure_* fields from the return object.
			const failure = {
				source: FAILURE_SOURCES.OUR_END,
				code: String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			try {
				await Order.updateOne({ _id: order?._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist NatPay createOrder failure_reason to DB:', _dbErr);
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
	 * Checks payment status for a given NatPay transaction.
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order - Should include acquirer_info with STATUS_URL and TOKEN.
	 * @param {object} credential - NatPay credentials.
	 * @returns {Promise<object>} - { success, data } or { success: false, message }.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const response = await axios.post(
				order.acquirer_info.STATUS_URL,
				{
					txn_id: order.trans_id,
				},
				{
					headers: {
						'Content-Type': 'application/json',
						Authorization: 'Bearer ' + order.acquirer_info.TOKEN,
					},
					metadata: { reqId, order, name: AcqName.natpay, type: Type.nonseamless, steps: Steps.statusCheck },
				}
			);

			const natresp = response.data;

			if (!natresp?.data) {
				return {
					success: false,
					message: 'Status check failed: Invalid response structure.',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'NatPay Status Check Failed: Invalid response.',
					},
				};
			}

			// Acquirer-wise failure classification: only for terminal failure /
			// cancellation statuses (additive — status_code mapping unchanged).
			// Pending/success states never produce failure_* fields.
			let failureDetails = {};
			if (isNatpayFailureStatus(natresp.data.response)) {
				failureDetails = toStatusFailureFields(classifyNatpayFailure(natresp.data.response, natresp.data.message));
			}

			return {
				success: true,
				data: {
					status_code: natresp.data.response,
					acquirer_transaction_id: natresp.data.txnRef,
					payment_ref: natresp.data.txnId,
					payment_id: natresp.data.txnRef,
					message: natresp.data.message,
					raw_response: natresp,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('Error in NatPay statusCheck:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error during NatPay status check';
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
					errormsg: 'NatPay Status Check Failed',
				},
			};
		}
	}

	/**
	 * Handles incoming NatPay webhooks.
	 * @param {object} webhookData - The webhook payload from NatPay.
	 * @returns {Promise<object>} - { status, message }.
	 */
	async webhook(webhookData) {
		let acquirerName = `${AcqName.natpay}_${Type.nonseamless}`;
		try {
			if (!webhookData?.data) {
				console.error('Invalid NatPay webhook data received:', webhookData);
				return {
					status: false,
					message: 'Invalid webhook data received',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			let status_code = '';
			switch (webhookData.data.transaction_status) {
				case 'Completed':
					status_code = 'CAPTURED';
					break;
				case 'failure':
					status_code = 'FAIL';
					break;
				default:
					status_code = 'PENDING';
			}

			// Acquirer-wise failure classification for failed payments only
			// (additive — status mapping above is unchanged).
			const webhookUpdateSet = {
				status: status_code,
				acquirer_transaction_id: webhookData.data.pg_order_id || '',
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyNatpayFailure(
					webhookData.data.transaction_status,
					webhookData.data.message || webhookData.data.failure_reason || null
				);
				webhookUpdateSet.failure_reason = normalizeFailure({
					...failureInput,
					step: failureInput.step === FAILURE_STEPS.THREE_DS ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.WEBHOOK,
					raw: {
						transaction_status: webhookData.data.transaction_status || null,
						message: webhookData.data.message || null,
					},
				});
			}

			let order = await Order.findOneAndUpdate(
				{
					trans_id: webhookData.data.order_id,
				},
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
					status_code,
					amount: webhookData.data.amount || '',
					transaction_id: '',
					pay_id: webhookData.data.pg_order_id || '',
					req_body: webhookData,
					acqName: acquirerName,
				};
			}

			return {
				status: true,
				order,
				status_code,
				amount: webhookData.data.amount || '',
				transaction_id: order?.trans_id || '',
				pay_id: webhookData.data.pg_order_id || '',
				req_body: webhookData,
				acqName: acquirerName,
			};
		} catch (error) {
			console.error('Error in NatPay webhook response:', error);
			return {
				status: false,
				message: 'Error processing NatPay webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}
}

module.exports = { NatpayNonSeamlessClient };
