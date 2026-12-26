const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');
const crypto = require('crypto');

// KNET results that indicate the customer cancelled on the KNET/OTTO page.
const KNETOTTO_USER_CANCEL_RESULTS = ['canceled', 'cancelled'];
// Terminal failure results — OTTO gateway ('failed'/'error') and the underlying
// KNET switch ('NOT CAPTURED', 'DENIED BY RISK', 'HOST TIMEOUT'), lower-cased.
const KNETOTTO_FAILURE_RESULTS = ['failed', 'fail', 'failure', 'error', 'declined', 'not captured', 'denied by risk', 'host timeout'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * KNet Otto status/webhook payload. KNET error codes (`error` / `error_text`,
 * e.g. a 4-digit code like '8103' or an IPAY code) are proprietary — not
 * ISO 8583 — so an explicit message is always passed. Customer cancellation on
 * the KNET page ('CANCELED') maps to USER; 'DENIED BY RISK' maps to RISK.
 * Step is '3DS' when the failure is authentication-related, otherwise
 * 'AUTHORIZATION'.
 * @param {object} ordResp - KNet Otto status/webhook payload ({ result, error, error_text, gateway_response })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyKnetOttoFailure(ordResp = {}) {
	const gatewayResponse = ordResp.gateway_response || {};
	const gatewayError = typeof gatewayResponse.error === 'object' && gatewayResponse.error !== null ? gatewayResponse.error : null;
	const result = String(ordResp.result || gatewayResponse.result || '').toLowerCase();
	const code =
		ordResp.error ||
		ordResp.error_code ||
		(gatewayError ? gatewayError.cause : gatewayResponse.error) ||
		gatewayResponse.response?.gatewayCode ||
		ordResp.result ||
		null;
	const acquirerText =
		ordResp.error_text ||
		ordResp.message ||
		gatewayResponse.error_text ||
		(gatewayError ? gatewayError.explanation : null) ||
		null;
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat/i.test(acquirerText || '');
	let source = FAILURE_SOURCES.ACQUIRER;
	if (KNETOTTO_USER_CANCEL_RESULTS.includes(result)) {
		source = FAILURE_SOURCES.USER;
	} else if (result === 'denied by risk') {
		source = FAILURE_SOURCES.RISK;
	}
	const fallbackMessage =
		source === FAILURE_SOURCES.USER
			? 'Payment cancelled by customer on KNET page'
			: `KNet Otto payment failed (${code || 'FAILED'})`;
	return {
		source,
		code,
		message: acquirerText || fallbackMessage,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class KnetOttoNonSeamlessClient extends IAcquirerClient {
	/**
	 * Creates a hosted-page payment request with KNet Otto.
	 * @param {string} reqId - Request ID for logging
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} merchantInfo - Merchant details.
	 * @param {object} credential - Contains { URL, GATEWAY_CODE }.
	 * @returns {Promise<object>} - { success, render_details } or error object.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const orderRequest = {
				amount: Number(order.amount),
				currency_code: order.curr_code.toUpperCase(),
				gateway_code: credential.GATEWAY_CODE,
				order_no: order.trans_id,
				customer_email: order.customer_email,
				disclosure_url: `${appUrl}/core/acquirer_webhook/knetotto`,
				redirect_url: `${appUrl}/core/payment/response/${order._id}`,
			};

			const response = await axios.post(credential.URL, orderRequest, {
				headers: {
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.knetotto, type: Type.nonseamless, steps: Steps.createOrder },
			});

			if (!response.data.url) {
				// Acquirer responded but without a hosted-page URL — classify as an
				// acquirer-side create-order failure (additive; status flow unchanged).
				const failureInput = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: response.data.error || response.data.error_code || response.data.code || null,
					message:
						response.data.error_text ||
						response.data.message ||
						'KNet Otto hosted page creation failed or URL missing',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				// Persist directly — some createOrder callers do not persist the flat
				// failure_* fields from the return object.
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...failureInput,
								raw: {
									error: response.data.error || response.data.error_code || null,
									error_text: response.data.error_text || response.data.message || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist KNet Otto createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: 'Hosted page creation failed or URL missing.',
					acquirer_down: false,
					...toStatusFailureFields(failureInput),
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Create Order Failed.',
					},
				};
			}
			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.REDIRECT,
				actionUrl: response.data.url,
				render_data: {
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: response.data.url,
					data: { action_url: response.data.url },
				},
				acquirer_type: AcqName.knetotto + '_' + Type.nonseamless,
			};
		} catch (err) {
			console.error('Error in KNet Otto createOrder:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error with KNet Otto';
			const acquirerDown = err.isAxiosError && !err.response;

			// Genuine acquirer error body (error / error_text / message) is an
			// ACQUIRER failure; exceptions/network errors with no acquirer error
			// body are OUR_END.
			const errBody = err.response?.data;
			const hasAcquirerError = !!(errBody && (errBody.error || errBody.error_code || errBody.error_text || errBody.message));
			const failureInput = {
				source: hasAcquirerError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code:
					(hasAcquirerError && (errBody.error || errBody.error_code || errBody.code)) ||
					String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message: (hasAcquirerError && (errBody.error_text || errBody.message)) || message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist directly — some createOrder callers do not persist the flat
			// failure_* fields from the return object.
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: hasAcquirerError
								? {
										error: errBody.error || errBody.error_code || null,
										error_text: errBody.error_text || errBody.message || null,
									}
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist KNet Otto createOrder failure_reason to DB:', _dbErr);
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || true,
				...toStatusFailureFields(failureInput),
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Create Order Failed',
				},
			};
		}
	}

	/**
	 * Checks payment status for a given KNet Otto transaction.
	 * @param {string} reqId - Request ID for logging
	 * @param {object} order - Should include acquirer_info with USERNAME, PASSWORD, STATUS_URL.
	 * @param {object} credential - Credential details.
	 * @returns {Promise<object>} - { success, data } or { success: false, message }.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.acquirer_info) {
				return {
					success: false,
					message: 'Missing acquirer_info in order',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'KNet Otto Status Check Failed: Missing acquirer info.',
					},
				};
			}

			const auth =
				'Basic ' + Buffer.from(order.acquirer_info.USERNAME + ':' + order.acquirer_info.PASSWORD).toString('base64');

			const response = await axios.post(
				order.acquirer_info.STATUS_URL + order.trans_id,
				{
					order_no: order.trans_id,
				},
				{
					headers: {
						Authorization: auth,
						'Content-Type': 'application/json',
					},
					metadata: { reqId, order, name: AcqName.knetotto, type: Type.nonseamless, steps: Steps.statusCheck },
				}
			);

			const ord_resp = response.data;
			console.log('KNet Otto statusCheck ord_resp:', ord_resp);

			if (!ord_resp) {
				return {
					success: false,
					message: 'Status check failed: No response data.',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'KNet Otto Status Check Failed: Invalid response.',
					},
				};
			}

			// Acquirer-wise failure classification: only for terminal failure /
			// customer-cancel results. Success/pending results never produce
			// failure_* fields, so the generic clear-on-success keeps working.
			const resultLower = String(ord_resp.result || '').toLowerCase();
			let failureDetails = {};
			if (KNETOTTO_FAILURE_RESULTS.includes(resultLower) || KNETOTTO_USER_CANCEL_RESULTS.includes(resultLower)) {
				failureDetails = toStatusFailureFields(classifyKnetOttoFailure(ord_resp));
			}

			return {
				success: true,
				data: {
					status_code: ord_resp.result,
					payment_ref: ord_resp.order_no ? ord_resp.order_no : '',
					payment_id: ord_resp.reference_number ? ord_resp.reference_number : '',
					payment_type: ord_resp.gateway_response?.sourceOfFunds?.type || '',
					message: 'KNet Otto NSL Successful Transaction',
					raw_response: ord_resp,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('Error in KNet Otto statusCheck:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error during KNet Otto status check';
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
					errormsg: 'KNet Otto Status Check Failed',
				},
			};
		}
	}

	/**
	 * Initiates a refund for a completed KNet Otto transaction.
	 * @param {string} reqId - Request ID for logging
	 * @param {object} order - Should include acquirer_info with MID, PASSWORD, URL.
	 * @param {object} credential - Credential details.
	 * @param {number} refundAmount - Amount to refund (in cents).
	 * @returns {Promise<object>}
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			refundAmount = convertRefundAmount(refundAmount, AcqName.knetotto, Type.nonseamless);

		const auth =
			'Basic ' +
			Buffer.from('merchant.' + order.acquirer_info.MID + ':' + order.acquirer_info.PASSWORD).toString('base64');

		// Use crypto.randomInt for secure random transaction ID suffix
		const randomSuffix = crypto.randomInt(1000, 10000);

		const url =
			order.acquirer_info.URL +
			'api/rest/version/66/merchant/' +
			order.acquirer_info.MID +
			'/order/' +
			order.trans_id +
			'/transaction/' +
			order.trans_id +
			randomSuffix;

		const response = await axios.put(
				url,
				{
					apiOperation: 'REFUND',
					transaction: {
						amount: refundAmount / 100,
						currency: order.curr_code.toUpperCase(),
					},
				},
				{
					headers: {
						Authorization: auth,
						'Content-Type': 'application/json',
					},
					metadata: { reqId, order, name: AcqName.knetotto, type: Type.nonseamless, steps: Steps.refundOrder },
				}
			);

			const refund_result = response.data;

			if (!refund_result.order) {
				return {
					success: false,
					message: refund_result,
					acquirer_down: false,
				};
			}

			return {
				success: true,
				status_code: refund_result.result,
				refundid: refund_result.transaction.receipt,
				payment_ref: refund_result.transaction.receipt,
				payment_id: order.trans_id,
				raw_response: refund_result,
				payment_gateway_response: {
					supplier_id: order.trans_id,
					sub_supplier_id: '',
					created: new Date().toISOString(),
				},
			};
		} catch (err) {
			console.error('KNet Otto refund error:', err);
			const acquirerDown = err.isAxiosError && !err.response;
			const message = err.response?.data?.message || err.message || 'Unknown KNet Otto refund error';

			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				error_code: err.response?.status || 'UNKNOWN_ERROR',
				raw_response: err.response?.data || {},
			};
		}
	}

	/**
	 * Handles incoming KNet Otto webhooks.
	 * @param {object} webhookData - The JSON payload from KNet Otto.
	 * @returns {Promise<object>} - { success, message }.
	 */
	async webhook(webhookData) {
		let acquirerName = `${AcqName.knetotto}_${Type.nonseamless}`;
		try {
			const acq_flag = webhookData;
			let status_code = '';

			if (acq_flag.result && acq_flag.result == 'success') {
				status_code = 'CAPTURED';
			} else if (acq_flag.result && acq_flag.result == 'failed') {
				status_code = 'FAIL';
			} else {
				status_code = 'PENDING';
			}

			// Acquirer-wise failure classification for failed payments only
			// (additive — status mapping above is unchanged).
			const webhookUpdateSet = {
				status: status_code,
				acquirer_transaction_id: acq_flag.reference_number ? acq_flag.reference_number : '',
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyKnetOttoFailure(acq_flag);
				webhookUpdateSet.failure_reason = normalizeFailure({
					...failureInput,
					step: failureInput.step === FAILURE_STEPS.THREE_DS ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.WEBHOOK,
					raw: {
						result: acq_flag.result || null,
						error: acq_flag.error || acq_flag.error_code || null,
						error_text: acq_flag.error_text || acq_flag.message || null,
					},
				});
			}

			let order = await Order.findOneAndUpdate(
				{
					trans_id: acq_flag.order_no,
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
					amount: acq_flag.amount || '',
					transaction_id: '',
					pay_id: acq_flag.reference_number || '',
					req_body: webhookData,
					acqName: acquirerName,
				};
			}

			return {
				status: true,
				order,
				status_code,
				amount: acq_flag.amount || '',
				transaction_id: order?.trans_id || '',
				pay_id: acq_flag.reference_number || '',
				req_body: webhookData,
				acqName: acquirerName,
			};
		} catch (error) {
			console.error('Error in KNet Otto webhook response:', error);
			return {
				status: false,
				message: 'Error processing KNet Otto webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}
}

module.exports = { KnetOttoNonSeamlessClient };
