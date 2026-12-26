const qs = require('qs');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Payler terminal failure statuses (GetStatus / webhook). Everything else
// (Created, PreAuthorized3DS, Charged, Refunded, ...) is pending or success
// and must never produce failure_* fields.
const PAYLER_FAILURE_STATUSES = ['Rejected', 'Reversed'];

const PAYLER_FAILURE_MESSAGES = {
	Rejected: 'Payment rejected by Payler',
	Reversed: 'Payment authorization was reversed',
};

/**
 * Builds the partial failure input (source/code/message/step) for a terminal
 * Payler failure status. Payler error codes are proprietary (not ISO 8583),
 * so an explicit message is always supplied. Step is '3DS' when the error
 * message indicates an authentication failure, otherwise 'AUTHORIZATION'.
 * @param {string} status - Payler transaction status (e.g. 'Rejected')
 * @param {{ code?: string|number, message?: string }|null} [error] - Payler error object, if present
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPaylerFailure(status, error = null) {
	const code = error?.code != null ? String(error.code) : null;
	const message = error?.message || PAYLER_FAILURE_MESSAGES[status] || `Payler transaction status: ${status}`;
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat/i.test(error?.message || '');
	return {
		source: FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class PaylerNonSeamlessClient extends IAcquirerClient {
	async createOrder(reqId, order, merchant_info, credential) {
		try {
			const session_detail = await createSessionApi(reqId, order, credential);
			if (!session_detail?.session_id) {
				// Acquirer-wise failure classification (additive — existing return shape
				// unchanged). An acquirer error body means Payler rejected the request;
				// otherwise the session creation failed on our side.
				const sessionError = session_detail?.error;
				const sessionFailureInput = {
					source: sessionError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
					code: sessionError?.code != null ? String(sessionError.code) : null,
					message: sessionError?.message || session_detail?.message || 'Payler session creation failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...sessionFailureInput,
								raw: sessionError ? { code: sessionError.code ?? null, message: sessionError.message ?? null } : null,
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist Payler createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: session_detail?.message || 'Session creation failed or session ID not found.',
					acquirer_down: session_detail?.acquirer_down || false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: session_detail?.message || 'Create Order Failed: Session issue.',
					},
					...toStatusFailureFields(sessionFailureInput),
				};
			}
			session_detail._id = order._id.toString();

			const pay_resp = await getPaymentURL(reqId, order, session_detail, credential);
			const actionUrl = JSON.parse(JSON.stringify(pay_resp)).html;
			if (!actionUrl) {
				// Acquirer error body on Pay means Payler rejected the request;
				// a missing form without one is classified as our end.
				const payError = pay_resp?.error;
				const payFailureInput = {
					source: payError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
					code: payError?.code != null ? String(payError.code) : null,
					message: payError?.message || 'Failed to retrieve Payler payment form',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...payFailureInput,
								raw: payError ? { code: payError.code ?? null, message: payError.message ?? null } : null,
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist Payler createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Failed to retrieve payment form',
					},
					...toStatusFailureFields(payFailureInput),
				};
			}

			return {
				success: true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'process_nonseamless_form_payer',
					form: session_detail,
					action_url: actionUrl,
				},
				acquirer_type: AcqName.payer + '_' + Type.nonseamless,
			};
		} catch (err) {
			let message;
			let acquirerDown = false;
			let errorData = null;

			if (err.isAxiosError) {
				if (err.response) {
					message = `Create Order failed: ${err.response.data?.message || JSON.stringify(err.response.data)}`;
					errorData = err.response.data;
				} else {
					message = 'Create Order failed: no response from Payler';
					acquirerDown = true;
				}
			} else {
				message = `Create Order error: ${err.message}`;
			}

			// Failure classification: a Payler error body is a genuine acquirer
			// rejection (ACQUIRER); exceptions / network errors are OUR_END.
			const respError = err.response?.data?.error;
			const catchFailureInput = respError
				? {
						source: FAILURE_SOURCES.ACQUIRER,
						code: respError.code != null ? String(respError.code) : null,
						message: respError.message || message,
						step: FAILURE_STEPS.CREATE_ORDER,
					}
				: {
						source: FAILURE_SOURCES.OUR_END,
						code: String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
						message,
						step: FAILURE_STEPS.CREATE_ORDER,
					};
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...catchFailureInput,
							raw: respError ? { code: respError.code ?? null, message: respError.message ?? null } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Payler createOrder failure_reason to DB:', _dbErr);
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				raw_response: errorData,
				...toStatusFailureFields(catchFailureInput),
			};
		}
	}

	async statusCheck(reqId, order) {
		try {
			const url = normalizeUrl(order.acquirer_info.URL) + '/gapi/GetStatus';
			const params = {
				Key: order.acquirer_info.PAYMENT_KEY,
				order_id: order.trans_id,
			};

			// Fix: Pass params and metadata correctly
			const response = await axios.post(url, null, {
				params: params, // Move params inside config object
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: {
					reqId,
					order,
					name: AcqName.payer,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						const isCharge = responseData.status === 'Authorized';
						return {
							customStatusCode: isCharge ? StepStatus.STATUS_CHARGE : StepStatus.STATUS_SUCCESS,
						};
					},
				},
			});

			const auth_response = response.data;

			if (auth_response.status === 'Authorized') {
				const charge_response = await makeChargeRequest(reqId, order);
				if (!charge_response.success) {
					// Capture failed after authorization: an acquirer error body means
					// Payler declined the charge; network/no-body errors are OUR_END.
					const chargeError = charge_response.data?.error;
					return {
						success: false,
						message: 'Charge request failed or no status returned.',
						acquirer_down: false,
						render_type: viewTypes.RENDER,
						render_data: {
							view_name: 'error',
							action_url: '',
							form_fields: {},
							method: 'GET',
							errormsg: 'Payment capture failed: no response from Payler',
						},
						data: {
							...toStatusFailureFields({
								source: chargeError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
								code: chargeError?.code != null ? String(chargeError.code) : null,
								message: chargeError?.message || charge_response.message || 'Payler charge request failed',
								step: FAILURE_STEPS.CAPTURE,
							}),
						},
					};
				} else {
					return {
						success: true,
						data: {
							status_code: charge_response.data.status,
							payment_id: charge_response.data.order_id,
							raw_response: charge_response,
						},
					};
				}
			}

			// Failure classification only for terminal Payler failure statuses
			// (Rejected/Reversed) — pending states (Created, PreAuthorized3DS, ...)
			// never emit failure_* fields so the generic clear-on-success works.
			let failureDetails = {};
			if (PAYLER_FAILURE_STATUSES.includes(auth_response.status)) {
				failureDetails = toStatusFailureFields(classifyPaylerFailure(auth_response.status, auth_response.error));
			}

			return {
				success: false,
				message: `Transaction status: ${auth_response.status}`,
				acquirer_down: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: `Transaction failed with status: ${auth_response.status}`,
				},
				raw_response: auth_response,
				...(Object.keys(failureDetails).length > 0 ? { data: failureDetails } : {}),
			};
		} catch (err) {
			const acquirerDown = err.isAxiosError && !err.response;
			const message = err.response?.data?.message || err.message || 'Status check failed: unknown error';

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Payment status check failed',
				},
				raw_response: err.response?.data || null,
				data: {
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: err.response?.status != null ? String(err.response.status) : 'STATUS_CHECK_EXCEPTION',
						message,
						step: FAILURE_STEPS.STATUS_CHECK,
					}),
				},
			};
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			refundAmount = convertRefundAmount(refundAmount, AcqName.payer, Type.nonseamless);
			const url = normalizeUrl(credential.URL) + '/gapi/Refund';
			const form = {
				key: credential.PAYMENT_KEY,
				password: credential.PAYMENT_PASSWORD,
				order_id: order.trans_id,
				amount: refundAmount,
			};

			const response = await axios.post(url, qs.stringify(form), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: {
					reqId,
					order,
					name: AcqName.payer,
					type: Type.nonseamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						if (['Charged', 'Refunded'].includes(responseData.status)) {
							return {
								customStatusCode: StepStatus.REFUND_SUCCESS,
							};
						} else if (responseData.error?.code === '20') {
							return {
								customStatusCode: StepStatus.REFUND_INVALID_AMOUNT,
							};
						} else {
							return {
								customStatusCode: StepStatus.REFUND_FAIL,
							};
						}
					},
				},
			});
			const refundResult = response.data;

			let ref_status;
			if (['Charged', 'Refunded'].includes(refundResult.status)) {
				ref_status = 'REFUNDED';
			} else if (refundResult.error?.code === '20') {
				ref_status = 'INVALID_AMT';
			} else {
				ref_status = 'REFUND_FAILED';
			}

			return {
				success: ref_status === 'REFUNDED',
				status_code: ref_status,
				refundid: refundResult.id || '',
				message: refundResult.error?.message || 'Refund processed',
				raw_response: refundResult,
			};
		} catch (err) {
			let message;
			let acquirerDown = false;
			let errorData = null;

			if (err.isAxiosError) {
				if (err.response) {
					message = `Refund failed: ${err.response.data?.message || JSON.stringify(err.response.data)}`;
					errorData = err.response.data;
				} else {
					message = 'Refund failed: no response from Payler';
					acquirerDown = true;
				}
			} else {
				message = `Refund error: ${err.message}`;
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				error_code: err.response?.status || 500,
				raw_response: errorData,
			};
		}
	}

	async webhook(webhookData) {
		try {
			let status_code;
			switch (webhookData.status) {
				case 'Charged':
					status_code = 'CAPTURED';
					break;
				case 'Pending':
				case 'Authorized':
					status_code = 'PENDING';
					break;
				default:
					status_code = 'FAIL';
			}

			// Failure classification only for explicit Payler failure statuses
			// (Rejected/Reversed) — not for the catch-all FAIL default, which can
			// also cover unknown/unmapped statuses.
			const webhookUpdate = { status: status_code };
			if (PAYLER_FAILURE_STATUSES.includes(webhookData.status)) {
				const webhookFailureInput = classifyPaylerFailure(webhookData.status, webhookData.error);
				webhookUpdate.failure_reason = normalizeFailure({
					...webhookFailureInput,
					step: webhookFailureInput.step === FAILURE_STEPS.THREE_DS ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.WEBHOOK,
					raw: {
						status: webhookData.status || null,
						error_code: webhookData.error?.code ?? null,
						error_message: webhookData.error?.message ?? null,
					},
				});
			}

			const order = await Order.findOneAndUpdate({ trans_id: webhookData.order_id }, webhookUpdate);

			return {
				success: true,
				data: { status_code, order },
			};
		} catch (err) {
			let message = err.message || 'Webhook processing error';
			return {
				success: false,
				message,
				acquirer_down: false,
			};
		}
	}
}

function normalizeUrl(raw) {
	return raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

async function createSessionApi(reqId, order, credential) {
	const base = normalizeUrl(credential.URL);
	const url = `${base}/gapi/StartSession`;
	const formData = {
		Key: credential.PAYMENT_KEY,
		type: 'TwoStep',
		session_type: '0',
		order_id: order.trans_id,
		currency: order.curr_code,
		amount: Number(order.amount) * 100,
		lang: order.additional_info?.lang || 'ru',
		email: order.customer_email,
		return_url_success: `${appUrl}/core/payment/response/${order._id}`,
		return_url_decline: `${appUrl}/core/payment/response/${order._id}`,
	};

	const response = await axios.post(url, qs.stringify(formData), {
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		metadata: {
			reqId,
			order,
			name: AcqName.payer,
			type: Type.nonseamless,
			evaluateResponse: (responseData) => {
				return {
					customStatusCode: StepStatus.CREATE_SESSION_SUCCESS,
				};
			},
		}, // Pass order within metadata
	});
	return response.data;
}

async function getPaymentURL(reqId, order, session_detail, credential) {
	const base = normalizeUrl(credential.URL);
	const url = `${base}/gapi/Pay?session_id=${session_detail.session_id}`;
	const response = await axios.post(url, null, {
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		metadata: {
			reqId,
			order,
			name: AcqName.payer,
			type: Type.nonseamless,
			evaluateResponse: (responseData) => {
				return {
					customStatusCode: StepStatus.GET_PAYMENT_URL_SUCCESS,
				};
			},
		},
	});

	const contentType = response.headers['content-type'] || '';
	if (contentType.includes('text/html')) {
		const html = String(response.data)
			.replace(/\/static\//g, `${base}/static/`)
			.replace(/\/gapi\/v1\/Submit/g, `${base}/gapi/v1/Submit`);
		return { success: false, html };
	}

	return response.data;
}

async function makeChargeRequest(reqId, order) {
	const url = normalizeUrl(order.acquirer_info.URL) + '/gapi/Charge';
	const form = {
		Key: order.acquirer_info.PAYMENT_KEY,
		password: order.acquirer_info.PAYMENT_PASSWORD,
		order_id: order.trans_id,
		amount: order.amount,
	};

	try {
		const response = await axios.post(url, qs.stringify(form), {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			metadata: {
				reqId,
				order,
				name: AcqName.payer,
				type: Type.nonseamless,
				steps: Steps.charge,
				evaluateResponse: (responseData) => {
					return {
						customStatusCode: StepStatus.MAKE_CHARGE_SUCCESS,
					};
				},
			}, // Add proper metadata
		});
		return {
			success: true,
			message: 'Successful',
			acquirer_down: false,
			data: response.data,
		};
	} catch (err) {
		let message;
		let acquirerDown = false;
		let errorData = null;

		if (err.isAxiosError) {
			if (err.response) {
				message = `Charge failed: ${err.response.data?.message || JSON.stringify(err.response.data)}`;
				errorData = err.response.data;
			} else {
				message = 'Charge failed: no response from Payler';
				acquirerDown = true;
			}
		} else {
			message = `Charge error: ${err.message}`;
		}

		return {
			success: false,
			message,
			acquirer_down: acquirerDown,
			data: errorData,
		};
	}
}

module.exports = { PaylerNonSeamlessClient };
