const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient');

// Quickpay terminal failure status codes (as returned in `status_code`).
const QUICKPAY_FAILURE_STATUSES = ['FAIL', 'FAILED', 'UNAUTHORIZED'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Quickpay response. Quickpay status codes are proprietary strings
 * (FAIL / FAILED / UNAUTHORIZED), not bank ISO 8583 codes, so an explicit
 * message is always passed. Step is '3DS' when the failure is
 * authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} responseData - Quickpay response/webhook body with `status_code` and `message`
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyQuickpayFailure(responseData = {}) {
	const code = responseData.status_code || null;
	const message = responseData.message || 'Quickpay payment failed';
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat/i.test(message);
	return {
		source: FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class QuickpaySeamlessClient extends IAcquirerClient {

	/**
	 * Creates a Quickpay seamless transaction.
	 * Returns a REDIRECT payload with the payment URL.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			let redirection_url = appUrl;
			if (credential.redirection_url) {
				redirection_url = credential.redirection_url;
			}
			const req_body = {
				currency: order.curr_code.toUpperCase(),
				amount: order.amount.toString(),
				order_id: order.trans_id,
				email: order.customer_email,
				mobile: order.customer_mobile,
				name: order.customer_first_name + ' ' + order.customer_last_name,
				redirect_url: `${redirection_url}/core/payment/response/${order._id}`,
				webhook_url: `${appUrl}/core/acquirer_webhook/quickpay`,
				utf: {
					purpose: 'payment',
					key: 'VPAYTVHVJ',
				},
			};
			const response = await axios.post(`${credential.URL}/api/create/order`, req_body, {
				headers: {
					mid: credential.MID,
					key: credential.KEY,
				},
				metadata: {
					reqId,
					order,
					name: AcqName.quickpay,
					type: Type.seamless,
					steps: Steps.statusCheck,
				},
			});
			if (response.data.status) {
				return {
					status: true,
					type: viewTypes.REDIRECT,
					action_url: response.data.payment_url,
					acquirer_transaction_id: response.data.transaction_id || '',
					raw_response: response.data,
				};
			} else {
				// Persist acquirer-wise failure classification (additive — status flow unchanged).
				const failureInput = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: response.data.status_code || null,
					message: response.data.message || 'Quickpay payment failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...failureInput,
								raw: {
									status_code: response.data.status_code || null,
									message: response.data.message || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist Quickpay createOrder failure_reason to DB:', _dbErr);
				}
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						message: response.data.message || 'Quickpay payment failed',
					},
					...toStatusFailureFields(failureInput),
				};
			}
		} catch (error) {
			console.log('Error in Quickpay seamless createOrder:', error);
			// Genuine acquirer error body → ACQUIRER; exception/network error → OUR_END.
			const acqErrorBody = error.response?.data;
			const failureInput = acqErrorBody?.message
				? {
						source: FAILURE_SOURCES.ACQUIRER,
						code: acqErrorBody.status_code || error.response?.status || null,
						message: acqErrorBody.message,
						step: FAILURE_STEPS.CREATE_ORDER,
					}
				: {
						source: FAILURE_SOURCES.OUR_END,
						code: error.response?.status || 'CREATE_ORDER_EXCEPTION',
						message: error.message || 'Quickpay payment failed',
						step: FAILURE_STEPS.CREATE_ORDER,
					};
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: acqErrorBody
								? { status_code: acqErrorBody.status_code || null, message: acqErrorBody.message || null }
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Quickpay createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: error.response?.data?.message || 'Quickpay payment failed',
				},
				...toStatusFailureFields(failureInput),
			};
		}
	}

	/**
	 * Handles Quickpay webhook callback.
	 */
	async webhook(webhookData) {
		try {
			const body = typeof webhookData === 'string' ? JSON.parse(webhookData) : webhookData;
			const order = await Order.findOne({ trans_id: body.order_id }, { amount: 1 });
			let status = order?.status;
			const acq_status = body.status_code;
			if (order && Number.parseFloat(body.amount) === Number.parseFloat(order.amount / 100)) {
				const webhookUpdate = {
					acquirer_transaction_id: body.transaction_id || '',
				};
				if (acq_status === 'SUCCESS') {
					status = 'CAPTURED';
				} else if (acq_status === 'FAIL' || acq_status === 'FAILED' || acq_status === 'UNAUTHORIZED') {
					status = 'FAIL';
					// Acquirer-wise failure classification for failed payments
					// (additive — status mapping above is unchanged).
					webhookUpdate.failure_reason = normalizeFailure({
						...classifyQuickpayFailure(body),
						raw: {
							status_code: body.status_code || null,
							message: body.message || null,
						},
					});
				} else if (
					acq_status === 'INVALID' ||
					acq_status === 'DUPLICATE' ||
					acq_status === 'PENDING' ||
					acq_status === 'CREATED'
				) {
					status = 'PENDING';
				}
				webhookUpdate.status = status;
				await Order.updateOne({ trans_id: body.order_id }, webhookUpdate);
			} else if (order) {
				await Order.updateOne(
					{ trans_id: body.order_id },
					{
						status: 'FAIL',
						acquirer_transaction_id: body.transaction_id || '',
						// Amount mismatch is detected on our side, not an acquirer decline.
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: 'AMOUNT_MISMATCH',
							message: 'Quickpay webhook amount does not match order amount',
							step: FAILURE_STEPS.WEBHOOK,
							raw: {
								status_code: body.status_code || null,
								amount: body.amount || null,
							},
						}),
					}
				);
			}
			return {
				status: true,
				order,
				status_code: body.status_code,
				amount: body.amount,
				transaction_id: body.order_id,
				pay_id: body.transaction_id,
				req_body: body,
				acqName: AcqName.quickpay,
			};
		} catch (error) {
			console.error('Error in Quickpay webhook:', error);
			return {
				status: false,
				message: 'Error processing Quickpay webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: AcqName.quickpay,
			};
		}
	}

	/**
	 * Checks Quickpay transaction status.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const response = await axios.post(
				`${order.acquirer_info.URL}/api/order/status`,
				{ id: order.trans_id },
				{
					headers: {
						mid: order.acquirer_info.MID,
						key: order.acquirer_info.KEY,
					},
					metadata: {
						reqId,
						order,
						name: AcqName.quickpay,
						type: Type.seamless,
						steps: Steps.statusCheck,
					},
				}
			);
			if (response.data.status) {
				// Failure classification only on terminal failure states — never on
				// pending/success, so the generic clear-on-success keeps working.
				let failureDetails = {};
				if (QUICKPAY_FAILURE_STATUSES.includes(response.data.status_code)) {
					failureDetails = toStatusFailureFields(classifyQuickpayFailure(response.data));
				}
				return {
					success: true,
					data: {
						status_code: response.data.status_code,
						amount: response.data.amount,
						payment_ref: response.data.transaction_id,
						payment_type: 'CARD',
						raw_response: response.data,
						...failureDetails,
					},
				};
			} else {
				const statusCode = response.data.status_code || 'FAIL';
				let failureDetails = {};
				if (QUICKPAY_FAILURE_STATUSES.includes(statusCode)) {
					failureDetails = toStatusFailureFields(
						classifyQuickpayFailure({ ...response.data, status_code: statusCode })
					);
				}
				return {
					success: false,
					data: {
						status_code: statusCode,
						message: response.data.message || 'Quickpay status check failed',
						raw_response: response.data,
						...failureDetails,
					},
				};
			}
		} catch (error) {
			console.log('Quickpay statusCheck error:', error);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: error.response?.data?.message || 'Quickpay status check failed',
					raw_response: error.response?.data || { error: error.message },
				},
			};
		}
	}
}

module.exports = { QuickpaySeamlessClient };
