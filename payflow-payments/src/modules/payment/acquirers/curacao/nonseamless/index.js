const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { formatTimestamp } = require('../../../../../shared/utils/common.js'); // Assuming this is the correct path
const { makeid } = require('../../../../../shared/utils/common.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Curacao terminal failure payment states — pending/authorized/captured never classify.
const CURACAO_FAILURE_STATUSES = ['failed', 'declined', 'cancelled', 'canceled', 'expired', 'voided', 'rejected', 'error'];

/**
 * Maps a Curacao payment state to a failure source: customer cancellations are
 * USER-side; every other terminal failure is an acquirer-side decline.
 * @param {string|null|undefined} state - Curacao `payments_status` / webhook `status`
 * @returns {string} FAILURE_SOURCES value
 */
function mapCuracaoFailureSource(state) {
	return ['cancelled', 'canceled'].includes(String(state || '').toLowerCase())
		? FAILURE_SOURCES.USER
		: FAILURE_SOURCES.ACQUIRER;
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Curacao status response. Curacao states are proprietary (not ISO 8583), so
 * an explicit message is always passed. Step is '3DS' when the failure is
 * authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} statusData - Curacao status response body
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyCuracaoFailure(statusData = {}) {
	const state = statusData.payments_status || statusData.status || null;
	const message = statusData.message || (state ? `Curacao payment ${state}` : 'Curacao payment failed');
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat/i.test(message);
	return {
		source: mapCuracaoFailureSource(state),
		code: state,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class CuracaoNonSeamlessClient extends IAcquirerClient {
	async generateToken(reqId, credential) {
		const params = new URLSearchParams();
		params.append('client_id', credential.client_id);
		params.append('client_secret', credential.client_secret);

		try {
			const response = await axios.post(`${credential.url}auth`, params.toString(), {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				metadata: {
					reqId: reqId,
					name: AcqName.curacaopay,
					type: Type.nonseamless,
					evaluateResponse: (responseData) => {
						return {
							customStatusCode: StepStatus.GENERATE_TOKEN_SUCCESS,
						};
					},
				},
			});

			return {
				success: true,
				data: response.data,
				acquirerDown: false,
				message: 'Token generated successfully',
			};
		} catch (err) {
			let message;
			let acquirerDown = false;
			let errorData = null;

			if (err.isAxiosError) {
				if (err.response) {
					message = `Token generation failed: ${err.response.data?.message || JSON.stringify(err.response.data)}`;
					errorData = err.response.data;
				} else {
					message = 'Token generation failed: no response from Curacao';
					acquirerDown = true;
				}
			} else {
				message = `Token generation error: ${err.message}`;
			}

			return {
				success: false,
				message,
				acquirerDown,
				data: errorData,
			};
		}
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				const failure = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'TOKEN_GENERATION_FAILED',
					message: tokenResult.message || 'Token generation failed or token not found.',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				// Persist failure classification directly — some createOrder callers
				// do not persist the flat failure_* fields from the return object.
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
				} catch (_dbErr) {
					console.error('Failed to persist Curacao createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed or token not found.',
					acquirer_down: tokenResult.acquirerDown || false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: tokenResult.message || 'Create Order Failed: Token issue.',
					},
					...toStatusFailureFields(failure),
				};
			}
			const tokenData = tokenResult.data;

			const payload = {
				payment_reference: order.trans_id,
				amount: order.amount,
				proposed_at: formatTimestamp(new Date(), 'YYYY-MM-DD HH:mm:ss'),
				customer: {
					email: order.customer_email,
					phone_number: order.customer_mobile,
					locale: order.additional_info?.locale ?? 'en',
				},
				callback_url: `${appUrl}/core/payment/response/${order._id}`,
				cancel_url: order.pg_cancel_url,
				order_id: order.merchant_order_token,
			};
			if (order.additional_info) {
				if (order.additional_info.line_items) {
					payload.line_items = order.additional_info.line_items;
				}
				if (order.additional_info.billing_address) {
					payload.customer.billing_address = order.additional_info.billing_address;
				}
				if (order.additional_info.shipping_address) {
					payload.customer.shipping_address = order.additional_info.shipping_address;
				}
				if (order.additional_info.kind) {
					payload.kind = order.additional_info.kind;
				}
			}

			const sessionResp = await axios.post(`${credential.url}payment/session`, payload, {
				headers: {
					Authorization: `Bearer ${tokenData.access_token}`,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId: reqId,
					order,
					name: AcqName.curacaopay,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData?.status;
						return {
							customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
						};
					},
				},
			});
			const sessionDetail = sessionResp.data;
			if (!sessionDetail.status) {
				// Genuine acquirer refusal of the payment session. Curacao codes are
				// proprietary (not ISO 8583), so always pass an explicit message.
				const failure = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: sessionDetail.code != null ? sessionDetail.code : null,
					message: sessionDetail.message || 'Curacao payment session creation failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
				} catch (_dbErr) {
					console.error('Failed to persist Curacao createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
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

			return {
				success: true,
				render_type: viewTypes.REDIRECT,
				render_data: {
					view_name: 'post_form',
					action_url: sessionDetail.redirect_url,
					form_fields: {},
					method: 'GET',
				},
				acquirer_type: AcqName.curacaopay + '_' + Type.nonseamless,
			};
		} catch (err) {
			const message = err.response?.data?.message || err.message || 'Unknown error with Curacao';
			const acquirerDown = !err.response || err.response?.status >= 500;

			// Error body from Curacao means the acquirer rejected the request;
			// exceptions/network errors without a body are classified OUR_END.
			const errBody = err.response?.data;
			const failure = {
				source: errBody ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: errBody?.code != null ? errBody.code : String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Curacao createOrder failure_reason to DB:', _dbErr);
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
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

	async statusCheck(reqId, order, credential) {
		//NOSONAR
		try {
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed or token not found for status check.',
					acquirer_down: tokenResult.acquirerDown || false,
					payment_type: 'wallet',
				};
			}
			const tokenData = tokenResult.data;

			const statusResp = await axios.post(
				`${credential.url}payment/${order.trans_id}`,
				{},
				{
					headers: {
						Authorization: `Bearer ${tokenData.access_token}`,
						'Content-Type': 'application/json',
					},
					metadata: {
						reqId: reqId,
						order,
						name: AcqName.curacaopay,
						type: Type.nonseamless,
						steps: Steps.statusCheck,
						evaluateResponse: (responseData) => {
							const isSuccess = responseData.status === 'success' && responseData.payments_status === 'authorized';
							return {
								customStatusCode: isSuccess ? StepStatus.STATUS_SUCCESS : StepStatus.STATUS_FAIL,
							};
						},
					},
				}
			);

			const statusData = statusResp.data;
			let formattedPaymentDetails = {
				type: 'WALLET',
			};

			await Order.updateOne(
				{ _id: order._id },
				{
					acquirer_transaction_id: statusData.payment_id || order.trans_id,
					payment_method_details: JSON.stringify(formattedPaymentDetails),
				}
			);
			// If already captured, return success immediately
			if (statusData.status === 'success' && statusData.payments_status === 'captured') {
				return {
					status: true,
					success: true,
					data: {
						status: true,
						status_code: statusData.status,
						payment_id: statusData.payment_id || order.trans_id,
						payment_type: 'wallet',
						payment_gateway_response: {
							supplier_id: statusData.payment_id || '',
							created: statusData.payment_date || '',
							payment_details: formattedPaymentDetails,
						},
						raw_response: statusData,
					},
				};
			}

			if (statusData.status === 'success' && statusData.payments_status === 'authorized') {
				try {
					const chargePayload = {
						merchant_capture_ref: `cp${order.trans_id}`,
						amount: Number(order.amount) / 100,
						memo: 'Order shipped',
					};
					const chargeResp = await axios.post(`${credential.url}payment/${order.trans_id}/capture`, chargePayload, {
						headers: {
							Authorization: `Bearer ${tokenData.access_token}`,
							'Content-Type': 'application/json',
						},
						metadata: {
							reqId: reqId,
							order,
							name: AcqName.curacaopay,
							type: Type.nonseamless,
							steps: Steps.captureOrder,
							evaluateResponse: (responseData) => {
								return {
									customStatusCode: StepStatus.STATUS_CHARGE,
								};
							},
						},
					});

					const chargeData = chargeResp.data;

					if (chargeData.status !== 'success') {
						const voidPayment = await this.voidAPICall(reqId, order, credential, tokenData);
						if (!voidPayment.success) {
							// go to service with error
							return {
								success: false,
								render_type: viewTypes.RENDER,
								render_data: {
									view_name: 'error',
									type: 'ERROR',
									errormsg: voidPayment.message ?? 'Unknown error with Cpayaco void',
								},
								data: {
									payment_type: 'wallet',
									payment_gateway_response: {
										payment_details: formattedPaymentDetails,
									},
								},
							};
						}

						return {
							status: true,
							success: true,
							data: {
								status: true,
								status_code: voidPayment.data.status,
								payment_id: order.trans_id,
								payment_type: 'wallet',
								payment_gateway_response: {
									supplier_id: statusData.payment_id || '',
									created: statusData.payment_date || '',
									payment_details: formattedPaymentDetails,
								},
								raw_response: voidPayment.data || {},
								...toStatusFailureFields({
									source: FAILURE_SOURCES.ACQUIRER,
									code: chargeData.code != null ? chargeData.code : chargeData.status,
									message: chargeData.message || 'Curacao capture failed — payment voided',
									step: FAILURE_STEPS.CAPTURE,
								}),
							},
						};
					}

					return {
						status: true,
						success: true,
						data: {
							status: true,
							status_code: chargeData.status,
							payment_id: chargeData.capture_ref || order.trans_id,
							payment_type: 'wallet',
							payment_gateway_response: {
								supplier_id: statusData.payment_id || '',
								created: statusData.payment_date || '',
								payment_details: formattedPaymentDetails,
							},
							raw_response: chargeData,
						},
					};
				} catch (chargeErr) {
					const voidPayment = await this.voidAPICall(reqId, order, credential, tokenData);
					if (!voidPayment.success) {
						// go to service with error
						return {
							success: false,
							render_type: viewTypes.RENDER,
							render_data: {
								view_name: 'error',
								type: 'ERROR',
								errormsg: voidPayment.message ?? 'Unknown error with Cpayaco void',
							},
							data: {
								payment_type: 'wallet',
								payment_gateway_response: {
									payment_details: formattedPaymentDetails,
								},
							},
						};
					}

					return {
						status: true,
						success: true,
						message: chargeErr.message || 'Error during charge, payment voided',
						data: {
							status: true,
							status_code: voidPayment.data.status,
							payment_id: order.trans_id,
							payment_type: 'wallet',
							payment_gateway_response: {
								supplier_id: statusData.payment_id || '',
								created: statusData.payment_date || '',
								payment_details: formattedPaymentDetails,
							},
							raw_response: voidPayment.data || {},
							...toStatusFailureFields({
								source: chargeErr.response?.data ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
								code:
									chargeErr.response?.data?.code != null
										? chargeErr.response.data.code
										: String(chargeErr.response?.status || 'CAPTURE_EXCEPTION'),
								message: chargeErr.response?.data?.message || chargeErr.message || 'Error during Curacao capture — payment voided',
								step: FAILURE_STEPS.CAPTURE,
							}),
						},
					};
				}
			}

			// Acquirer-wise failure classification: only for terminal failure states.
			// Pending/created states never produce failure_* fields, so the generic
			// clear-on-success in the persistence layer keeps working.
			let failureDetails = {};
			if (CURACAO_FAILURE_STATUSES.includes(String(statusData.payments_status || '').toLowerCase())) {
				failureDetails = toStatusFailureFields(classifyCuracaoFailure(statusData));
			}

			return {
				success: false,
				data: {
					status: false,
					status_code: statusData.payments_status,
					raw_response: statusData,
					payment_type: 'wallet',
					payment_gateway_response: {
						payment_details: formattedPaymentDetails,
					},
					...failureDetails,
				},
			};
		} catch (err) {
			let message;
			let acquirerDown = false;
			let raw_response = null;

			if (err.response) {
				raw_response = err.response.data;
				message = err.response.data?.message || `Curacao API Error: ${err.response.status}`;
			} else if (err.request) {
				message = 'No response from Curacao status check. Possible network issue or Curacao is down.';
				acquirerDown = true;
			} else {
				message = `Client-side error during Curacao status check: ${err.message}`;
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				raw_response,
				data: {
					payment_type: 'wallet',
					payment_gateway_response: {
						payment_details: {
							type: 'WALLET',
						},
					},
				},
			};
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			refundAmount = convertRefundAmount(refundAmount, AcqName.curacaopay, Type.nonseamless);
			// Generate token
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed or token not found.',
					acquirer_down: tokenResult.acquirerDown || false,
					error_code: 401,
					raw_response: tokenResult.data || {},
				};
			}
			const accessToken = tokenResult.data.access_token;

			// Prepare refund payload

			const payload = {
				merchant_refund_ref: 'rf' + makeid(8),
				amount: refundAmount,
				memo: 'refund for xxx',
			};

			const url = `${credential.url}payment/${order.trans_id}/refund`;

			const response = await axios.post(url, payload, {
				headers: {
					Authorization: `Bearer ${accessToken}`,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId: reqId,
					order,
					name: AcqName.curacaopay,
					type: Type.nonseamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData.status === 'success';
						return {
							customStatusCode: isSuccess ? StepStatus.REFUND_SUCCESS : StepStatus.REFUND_FAIL,
						};
					},
				},
			});

			const refundResult = response.data;
			let ref_status = refundResult.status === 'success' ? 'REFUNDED' : 'REFUND_FAILED';
			return {
				success: refundResult.status === 'success',
				status_code: ref_status,
				payment_ref: refundResult.refund_ref ?? '',
				refundid: refundResult.merchant_refund_ref ?? '',
				payment_id: refundResult.payment_id ?? order.trans_id,
				raw_response: refundResult,
				payment_gateway_response: {
					supplier_id: refundResult.payment_id ?? '',
					sub_supplier_id: '',
					created: refundResult?.created_at ?? '',
				},
			};
		} catch (err) {
			console.error('Error In Curacao Refund Call:', err);
			const message = err.response?.data?.message || err.message || 'Unknown Curacao refund error';
			const acquirerDown = err.isAxiosError && !err.response;

			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				error_code: err.response?.status || 'UNKNOWN_ERROR',
				raw_response: err.response?.data || {},
			};
		}
	}

	async webhook(webhookData) {
		try {
			let status_code = '';
			if (webhookData.status === 'success') {
				status_code = 'CAPTURED';
			} else if (webhookData.status === 'authorized') {
				status_code = 'PENDING';
			} else {
				status_code = 'FAIL';
			}

			const updateFields = {
				status: status_code,
				acquirer_transaction_id: webhookData.capture_ref || '',
			};
			// Classify only explicit Curacao failure states — not the catch-all
			// FAIL default — so unknown/neutral webhook states never write one.
			if (CURACAO_FAILURE_STATUSES.includes(String(webhookData.status || '').toLowerCase())) {
				const failureInput = classifyCuracaoFailure({ payments_status: webhookData.status, message: webhookData.message });
				updateFields.failure_reason = normalizeFailure({
					source: failureInput.source,
					code: failureInput.code,
					message: failureInput.message,
					step: FAILURE_STEPS.WEBHOOK,
				});
			}

			const updatedOrder = await Order.findOneAndUpdate({ trans_id: webhookData.payment_id }, updateFields);

			return {
				success: true,
				order: updatedOrder,
				status_code,
				amount: webhookData.captured_amount || '',
				transaction_id: webhookData.capture_ref || '',
				pay_id: webhookData.payment_id,
				req_body: webhookData,
			};
		} catch (err) {
			return {
				success: false,
				error: err,
			};
		}
	}

	async balanceSession(reqId, order, credential) {
		try {
			const tokenResult = await this.generateToken(order, credential);
			if (!tokenResult.success || !tokenResult.data?.access_token) {
				return {
					status: false,
					code: 401,
					message: 'Token not found',
					acquirer_down: !!tokenResult.acquirerDown,
				};
			}

			const resp = await axios.post(
				`${credential.url}payment/balance-session`,
				{}, // no body needed
				{
					headers: {
						Authorization: `Bearer ${tokenResult.data.access_token}`,
						'Content-Type': 'application/json',
					},
					metadata: { reqId: reqId, name: AcqName.curacaopay, type: Type.nonseamless },
				}
			);

			return {
				status: true,
				data: resp.data,
			};
		} catch (err) {
			const acquirerDown = err.isAxiosError && !err.response;
			return {
				status: false,
				code: err.response?.status || 500,
				acquirer_down: acquirerDown,
				message: err.response?.data?.message || err.message || 'Error fetching balance session',
				raw_response: err.response?.data || null,
			};
		}
	}

	async voidAPICall(reqId, order, credential, tokenData) {
		try {
			const voidResponse = await axios.post(
				`${credential.url}payment/${order.trans_id}/void`,
				{},
				{
					headers: {
						Authorization: `Bearer ${tokenData.access_token}`,
						'Content-Type': 'application/json',
					},
					metadata: { reqId: reqId, order, name: AcqName.curacaopay, type: Type.nonseamless },
				}
			);
			return {
				success: true,
				data: voidResponse.data,
				message: 'Void successful',
			};
		} catch (err) {
			return {
				success: false,
				data: null,
				message: err.message || 'Void failed',
				error: err.response?.data || null,
			};
		}
	}
}

module.exports = { CuracaoNonSeamlessClient };
