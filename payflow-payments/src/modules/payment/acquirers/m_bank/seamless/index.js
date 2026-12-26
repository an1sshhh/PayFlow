const order_model = require('../../../../../../src/database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

/**
 * Persists `failure_reason` directly on the order — several createOrder
 * callers do not persist the flat failure_* fields from the return object.
 * Additive only: the payment status flow is unchanged (the caller sets status).
 * M-Bank codes are proprietary (not ISO 8583), so an explicit `message` is
 * always passed alongside the code.
 * @param {string} orderId - Mongo `_id` of the order
 * @param {{ source: string, code?: string|number, message?: string, step: string, raw?: object }} failure - Partial failure details
 */
async function persistFailureReason(orderId, failure) {
	try {
		await order_model.updateOne({ _id: orderId }, { failure_reason: normalizeFailure(failure) });
	} catch (_dbErr) {
		console.error('Failed to persist M-Bank createOrder failure_reason to DB:', _dbErr);
	}
}

class MBankSeamlessAcquirer extends IAcquirerClient {
	async createOrder(reqId, order, merchantInfo, credential) {
		const createTransaction = await this.processTransaction(reqId, order, credential);

		return {
			success: true,
			render_type: viewTypes.REDIRECT,
			type: createTransaction.type,
			action_url: createTransaction.action_url || '',
			form: createTransaction.form || '',
			method: 'post',
		};
	}

	async processTransaction(reqId, order, credential) {
		let order_request = {
			amount: Number(order.amount) * 100,
			currency: order.curr_code.toUpperCase(),
			receipt: order.trans_id,
			notes: {
				description: order.desc,
			},
		};

		try {
			if (order.payment_method && order.payment_method === 'manual') {
				let manual_body = {
					payment: {
						capture: 'manual',
						capture_options: {
							automatic_expiry_period: 12,
							manual_expiry_period: 7200,
							refund_speed: 'optimum',
						},
					},
				};
				order_request = {
					...order_request,
					...manual_body,
				};
			}

			const payermobile = order.payment_method_details?.mobile_no;
			if (!payermobile) {
				const failure = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MOBILE_MISSING',
					message: 'Payer mobile number missing',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await persistFailureReason(order._id, failure);
				return {
					status: false,
					message: 'Payer mobile number missing',
					...toStatusFailureFields(failure),
					render_type: 'RENDER',
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Mobile number required',
					},
				};
			}

			try {
				const response = await axios.get(`${credential.URL}/check?phone=${payermobile}`, {
					headers: {
						authenticate: credential.authenticate,
						Accept: 'application/json',
						'Content-Type': 'application/json',
					},
					metadata: {
						reqId: reqId,
						order: order,
						name: AcqName.mbank,
						type: Type.seamless,
						steps: Steps.createOrder,
						evaluateResponse: (responseData) => {
							const isFailed = responseData.code !== 0;
							return {
								customStatusCode: isFailed ? StepStatus.FAIL : StepStatus.SUCCESS,
							};
						},
					},
				});

				const respData = response.data;
				if (respData.code === 0) {
					const createOrderResponse = await axios.get(
						`${credential.URL}/create?phone=${payermobile}&amount=${order_request.amount}&quid=${order.trans_id}&comment=test`,
						{
							headers: {
								authenticate: credential.authenticate,
								Accept: 'application/json',
								'Content-Type': 'application/json',
							},
						}
					);
					const orderResp = createOrderResponse.data;
					if (orderResp.code === 110) {
						// update acquirer transaction id in db
						await order_model.updateOne({ _id: order._id }, { acquirer_transaction_id: orderResp.txnId });
						return {
							status: true,
							type: 'POST_FORM_OTP',
							form: order,
							credential: credential,
						};
					} else {
						const failure = {
							source: FAILURE_SOURCES.ACQUIRER,
							code: orderResp.code,
							message: orderResp.comment || 'Order creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: { code: orderResp.code ?? null, comment: orderResp.comment || null },
						};
						await persistFailureReason(order._id, failure);
						return {
							status: false,
							message: orderResp.comment || 'Order creation failed',
							...toStatusFailureFields(failure),
							render_type: 'RENDER',
							render_data: {
								view_name: 'error',
								action_url: '',
								form_fields: {},
								method: 'GET',
								errormsg: orderResp.comment || 'Order creation failed',
							},
						};
					}
				} else {
					const failure = {
						source: FAILURE_SOURCES.ACQUIRER,
						code: respData.code,
						message: respData.comment || 'Phone check failed',
						step: FAILURE_STEPS.CREATE_ORDER,
						raw: { code: respData.code ?? null, comment: respData.comment || null },
					};
					await persistFailureReason(order._id, failure);
					return {
						status: false,
						message: respData.comment || 'Phone check failed',
						...toStatusFailureFields(failure),
						render_type: 'RENDER',
						render_data: {
							view_name: 'error',
							action_url: '',
							form_fields: {},
							method: 'GET',
							errormsg: respData.comment || 'Phone check failed',
						},
					};
				}
			} catch (error) {
				console.error('Error in m_bank processTransaction:', error);
				const failure = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(error.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: error.message || 'Acquirer down',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await persistFailureReason(order._id, failure);
				return {
					status: false,
					acquirer_down: true,
					message: error.message || 'Acquirer down',
					...toStatusFailureFields(failure),
					render_type: 'RENDER',
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Acquirer service unavailable',
					},
				};
			}
		} catch (e) {
			console.log('--tezjet OTP error :', e);
			const failure = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message: e.message || 'Unknown error',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			await persistFailureReason(order._id, failure);
			return {
				status: false,
				message: e.message || 'Unknown error',
				...toStatusFailureFields(failure),
				render_type: 'RENDER',
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Unknown error occurred',
				},
			};
		}
	}

	async statusCheck(reqId, order, merchant_details, args) {
		try {
			const acqDetails = order.acquirer_info;
			const url = `${acqDetails.URL}/status?quid=${order.trans_id}`;
			const headers = {
				authenticate: acqDetails.authenticate,
				Accept: 'application/json',
				'Content-Type': 'application/json',
			};

			const response = await axios.get(url, {
				headers,
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.mbank,
					type: Type.seamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						const isFailed = responseData.error !== null;
						return {
							customStatusCode: isFailed ? StepStatus.STATUS_SUCCESS : StepStatus.STATUS_FAIL,
						};
					},
				},
			});
			const sresp = response.data;

			if (sresp?.error != null) {
				// M-Bank flags a failed transaction by returning a non-null `error`
				// (see the `isFailed` evaluateResponse above). Codes are proprietary,
				// so always pass an explicit message.
				return {
					status: true,
					status_code: order.status,
					payment_ref: order._id,
					payment_type: order.payment_method_details,
					payment_id: order.trans_id,
					message: sresp.comment || '',
					raw_response: sresp,
					...toStatusFailureFields({
						source: FAILURE_SOURCES.ACQUIRER,
						code: sresp.error,
						message: sresp.comment || 'M-Bank reported a transaction error',
						step: FAILURE_STEPS.AUTHORIZATION,
					}),
				};
			} else {
				return {
					success: true,
					data: {
						status: true,
						status_code: sresp.code,
						payment_ref: order._id,
						acquirer_transaction_id: sresp.txnId || '',
						payment_type: '',
						payment_id: sresp.txnId,
						message: sresp.comment ? sresp.comment : '',
						raw_response: sresp,
					},
				};
			}
		} catch (error) {
			console.error('Error in statusCheck:', error);
			return {
				status: false,
				message: 'Status check request failed',
				render_type: 'RENDER',
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Status check failed',
				},
			};
		}
	}

	async refund(order, refundAmount) {
		return {
			status: false,
			message: 'refund service is not available',
		};
	}
}

module.exports = { MBankSeamlessAcquirer };
