const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// TAP terminal failure charge statuses (charge/authorize `status` field).
// CAPTURED/AUTHORIZED are success; INITIATED/IN_PROGRESS are pending.
const TAP_FAILURE_STATUSES = ['FAILED', 'DECLINED', 'CANCELLED'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * TAP charge/authorize object. TAP `response.code` is proprietary (not ISO
 * 8583), so an explicit message is always passed — `response.message`,
 * falling back to `gateway.response`. CANCELLED is a customer-side abort
 * (USER); everything else is an acquirer/issuer decline (ACQUIRER). Step is
 * '3DS' when the failure is authentication-related, otherwise `defaultStep`.
 * @param {object} tapResp - TAP charge/authorize object (has `status`, `response`, `gateway`)
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyTapFailure(tapResp = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const code = tapResp.response?.code || tapResp.status || null;
	const message = tapResp.response?.message || tapResp.gateway?.response || 'TAP payment failed';
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat/i.test(message);
	return {
		source: tapResp.status === 'CANCELLED' ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class TAPNonSeamlessClient extends IAcquirerClient {

	/**
	 * Builds the TAP charge/authorize request payload.
	 * @param {Object} order - Order object with payment details
	 * @param {Object} reqBody - Request body containing token or other data
	 * @param {Object} credential - TAP API credentials
	 * @returns {Object} TAP API payload object
	 */
	buildTapOrderPayload(order, reqBody, credential) {
		const merchantId = order.additional_info?.merchant_id;
		const sanitizedMerchantId = merchantId != null ? String(merchantId).trim() : '';
		// Clean country code by removing leading '+' if present
		const countryCode = (order.additional_info?.country_code || '').replace(/^\+/, '');

		return {
			amount: Number(order.amount),
			currency: order.curr_code,
			customer_initiated: true,
			threeDSecure: true,
			save_card: false,
			description: order.desc,
			metadata: {
				udf1: 'Metadata 1',
			},
			reference: {
				transaction: order.trans_id,
				order: order.trans_id,
				idempotent: order.trans_id,
			},
			receipt: {
				email: false,
				sms: false,
			},
			merchant: {
				id: sanitizedMerchantId,
			},
			customer: {
				first_name: order.customer_first_name,
				middle_name: '',
				last_name: order.customer_last_name,
				email: order.customer_email,
				phone: {
					country_code: countryCode,
					number: order.customer_mobile,
				},
			},
			source: {
				id: order.desc === 'BENIFITS' ? credential.BENEFIT_ID : reqBody.token,
			},
			post: {
				url: `${appUrl}/core/acquirer_webhook/tap`,
			},
			redirect: {
				url: `${appUrl}/core/payment/response/${order._id}`,
			},
		};
	}
	/**
	 * Creates a TAP payment order - entry point for TAP non-seamless flow.
	 * @param {Object} order - Order object with payment details
	 * @param {Object} merchantInfo - Merchant configuration
	 * @param {Object} credential - TAP API credentials
	 * @returns {Promise<Object>} Response with success status and render data
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const isBenefitsFlow = order.desc === 'BENIFITS' && order.curr_code === 'BHD';

			if (isBenefitsFlow) {
				// For BENEFITS+BHD, directly capture or authorize via TAP API
				const resp = await this.captureOrAuthorize(reqId, order, merchantInfo, {}, credential);
				if (!resp.success) {
					return {
						success: false,
						render_type: viewTypes.RENDER,
						render_data: {
							view_name: 'error',
							action_url: '',
							form_fields: {},
							method: 'GET',
							errormsg: resp.message || 'TAP createOrder failed',
						},
					};
				}
				return resp;
			}

			// Non-benefits path: instruct frontend to POST a minimal form to TAP
			// We assume credential.PAYMENT_URL is the TAP form endpoint
			const paymentUrl = (credential.URL || '').trim();
			const formFields = {
				order,
				pk: credential.PUBLIC_KEY,
				_id: order._id.toString(),
			};

			return {
				success: true,
				render_type: viewTypes.RENDER,
				render_data: {
					type: 'process_nonseamless_form_tap',
					view_name: 'process_nonseamless_form_tap',
					action_url: paymentUrl,
					form_fields: formFields,
					method: 'POST',
				},
			};
		} catch (err) {
			const message = err.message || 'Unknown error in TAP createOrder';
			// Persist acquirer-wise failure classification (additive — status flow unchanged).
			// Exceptions here are our-side/network failures: OUR_END.
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: 'CREATE_ORDER_EXCEPTION',
							message,
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist TAP createOrder failure_reason to DB:', _dbErr);
			}
			return { success: false, message, acquirer_down: Boolean(err.isAxiosError && !err.response) };
		}
	}

	/**
	 * Checks the status of an existing TAP transaction.
	 * @param {Object} order - Order object with acquirer_transaction_id
	 * @returns {Promise<Object>} Response with transaction status and data
	 */
	async statusCheck(reqId, order) {
		const txId = order.acquirer_transaction_id;
		if (!txId) {
			return {
				success: false,
				message: 'TAP transaction ID missing',
				acquirer_down: false,
			};
		}

		// Determine endpoint based on whether it was an authorize or charge
		const baseUrl = order.acquirer_info.STATUS_URL || '';
		const path = order.method === 'AUTHORIZE' ? `/authorize/${txId}` : `/charges/${txId}`;
		const endpoint = `${baseUrl}${path}`;

		const authHeader = `Bearer ${order.acquirer_info.SECRET_KEY}`;

		try {
			const response = await axios.get(endpoint, {
				headers: {
					Authorization: authHeader,
					'Content-Type': 'application/json',
					Accept: 'application/json',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.tap,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						return {
							customStatusCode: StepStatus.STATUS_SUCCESS,
						};
					},
				},
			});

			const tapResp = response.data;
			// If TAP returns a customer ID, save it as temp_order_id
			if (tapResp.customer?.id) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: tapResp.customer.id });
			}

			// Acquirer-wise failure classification: only for terminal failure charge
			// statuses (FAILED/DECLINED/CANCELLED). Pending/success states never
			// produce failure_* fields — the generic layer clears failure_reason on
			// terminal success.
			let failureDetails = {};
			if (TAP_FAILURE_STATUSES.includes(tapResp.status)) {
				failureDetails = toStatusFailureFields(classifyTapFailure(tapResp, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: true,
				data: {
					status_code: tapResp.response?.code,
					acquirer_transaction_id: tapResp.id,
					payment_ref: tapResp.id,
					payment_id: tapResp.reference?.order,
					raw_response: tapResp,
					...failureDetails,
				},
			};
		} catch (err) {
			let message = err.message || 'TAP status check failed';
			let acquirerDown = false;

			if (err.response) {
				// TAP responded with an error status
				message = err.response.data?.message || `TAP API Error: ${err.response.status}`;
			} else if (err.request) {
				// No response from TAP
				acquirerDown = true;
				message = 'No response from TAP status endpoint';
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				raw_response: err.response?.data || null,
			};
		}
	}

	/**
	 * Performs a charge or authorize call to TAP API.
	 * @param {Object} order - Order object with payment details
	 * @param {Object} merchantInfo - Merchant configuration
	 * @param {Object} reqBody - Request body containing token or other payment data
	 * @param {Object} credential - TAP API credentials
	 * @returns {Promise<Object>} Response with success status and render data
	 */
	async captureOrAuthorize(reqId, order, merchantInfo, reqBody, credential) {
		try {
			const payload = this.buildTapOrderPayload(order, reqBody || {}, credential);

			const isBenefits = order.desc === 'BENIFITS';
			const baseUrl = isBenefits ? credential.URL : order.acquirer_info.URL;
			const suffix = order.method === 'AUTHORIZE' ? '/authorize' : '/charges';
			const endpoint = `${baseUrl}${suffix}`;

			const secretKey = isBenefits ? credential.SECRET_KEY : order.acquirer_info.SECRET_KEY;

			const headers = {
				Authorization: `Bearer ${secretKey}`,
				'Content-Type': 'application/json',
				Accept: 'application/json',
			};

			const response = await axios.post(endpoint, payload, {
				headers,
				metadata: {
					reqId,
					order,
					name: AcqName.tap,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						return {
							customStatusCode: StepStatus.CAPTURE_AUTHORIZE_SUCCESS,
						};
					},
				},
			});

			const respData = response.data;
			if (respData.status === 'DECLINED') {
				// Persist acquirer-wise failure classification for the synchronous
				// decline (additive — status flow unchanged). Reused by charge()
				// with order.method === 'CAPTURED', where the step is CAPTURE.
				const declineStep = order.method === 'CAPTURED' ? FAILURE_STEPS.CAPTURE : FAILURE_STEPS.CREATE_ORDER;
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...classifyTapFailure(respData, declineStep),
								raw: {
									status: respData.status || null,
									code: respData.response?.code || null,
									message: respData.response?.message || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist TAP captureOrAuthorize failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: respData.response?.message || 'TAP transaction declined',
				};
			}

			if (respData.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: respData.id });
			}

			return {
				success: true,
				render_type: viewTypes.REDIRECT,
				render_data: {
					view_name: 'post_form',
					type: 'TAP_BENIFITS',
					action_url: respData.transaction.url,
					form_fields: respData,
					method: 'POST',
				},
			};
		} catch (err) {
			// Extract specific error message from TAP API response
			let errorMessage = err.message || 'Error in TAP capture/authorize';
			const tapErrors = err.response?.data?.errors;
			const hasTapError = Array.isArray(tapErrors) && tapErrors.length > 0;
			if (hasTapError) {
				errorMessage = tapErrors[0].description || errorMessage;
			}

			const acquirerDown = Boolean(err.isAxiosError && !err.response);
			// Persist failure classification: a TAP error body (errors array) is an
			// acquirer-side rejection (ACQUIRER); exceptions/network errors with no
			// acquirer error body are OUR_END.
			const errorStep = order.method === 'CAPTURED' ? FAILURE_STEPS.CAPTURE : FAILURE_STEPS.CREATE_ORDER;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure(
							hasTapError
								? {
										source: FAILURE_SOURCES.ACQUIRER,
										code: tapErrors[0].code || null,
										message: errorMessage,
										step: errorStep,
										raw: { code: tapErrors[0].code || null, description: tapErrors[0].description || null },
									}
								: {
										source: FAILURE_SOURCES.OUR_END,
										code: String(err.response?.status || 'CAPTURE_OR_AUTHORIZE_EXCEPTION'),
										message: errorMessage,
										step: errorStep,
										raw: null,
									}
						),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist TAP captureOrAuthorize failure_reason to DB:', _dbErr);
			}
			return { success: false, message: errorMessage, acquirer_down: acquirerDown };
		}
	}

	/**
	 * Captures a previously authorized TAP transaction.
	 * @param {Object} order - Order object with transaction details
	 * @param {Object} merchantInfo - Merchant configuration
	 * @returns {Promise<Object>} Response with capture result
	 */
	async charge(reqId, order, merchantInfo) {
		try {
			// Prepare payload for capture
			const req = { body: { token: order.acquirer_transaction_id } };
			const credential = {
				URL: order.acquirer_info.URL,
				SECRET_KEY: order.acquirer_info.SECRET_KEY,
				BENEFIT_ID: '',
			};

			// Set method to CAPTURED for downstream logic
			order.method = 'CAPTURED';

			const chargeResp = await this.captureOrAuthorize(reqId, order, merchantInfo, req.body, credential);

			if (!chargeResp.success) {
				return { success: false, message: chargeResp.message || 'TAP charge failed' };
			}

			const respData = chargeResp.render_data?.form_fields || chargeResp.data?.transaction || {};
			const newId = respData.id || order.acquirer_transaction_id;

			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: newId });

			return {
				success: true,
				data: {
					status_code: respData.response?.code,
					payment_ref: newId,
					payment_id: respData.reference?.order,
					raw_response: respData,
				},
			};
		} catch (err) {
			return {
				success: false,
				message: err.message || 'Error in TAP charge',
			};
		}
	}

	/**
	 * Issues a refund against a TAP charge.
	 * @param {Object} order - Order object with transaction details
	 * @param {Object} acquirer_info - Acquirer configuration
	 * @param {number} refundAmount - Amount to refund in cents
	 * @returns {Promise<Object>} Response with refund result
	 */
	async refund(reqId, order, acquirer_info, refundAmount) {
		try {
			refundAmount = convertRefundAmount(refundAmount, AcqName.tap, Type.nonseamless);
			const payload = {
				charge_id: order.acquirer_transaction_id,
				amount: refundAmount,
				currency: order.curr_code,
				reason: 'refund',
			};
			const endpoint = `${acquirer_info.URL}/refunds`;

			const headers = {
				Authorization: `Bearer ${order.acquirer_info.SECRET_KEY}`,
				'Content-Type': 'application/json',
				Accept: 'application/json',
			};

			const response = await axios.post(endpoint, payload, {
				headers,
				metadata: {
					reqId,
					order,
					name: AcqName.tap,
					type: Type.nonseamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						const isFailed = responseData?.errors?.length > 0;
						return {
							customStatusCode: isFailed ? StepStatus.REFUND_FAIL : StepStatus.REFUND_SUCCESS,
						};
					},
				},
			});
			const refundResult = response.data;

			if (Array.isArray(refundResult.errors) && refundResult.errors.length > 0) {
				return {
					success: false,
					message: refundResult.errors,
				};
			}
			let refundflag = '';
			if (!refundResult.status) {
				refundflag = 'REFUND_FAILED';
			} else if (refundResult.status === 'REFUNDED') {
				refundflag = 'REFUNDED';
			} else if (['DECLINED', 'FAILED', 'RESTRICTED', 'REJECTED'].includes(refundResult.status)) {
				refundflag = 'REFUND_FAILED';
			} else {
				refundflag = 'REFUND_PENDING';
			}

			return {
				success: true,
				status_code: refundflag,
				payment_ref: refundResult.id,
				payment_id: refundResult.reference?.order,
				raw_response: refundResult,
			};
		} catch (err) {
			const message = err.message || 'Error in TAP refund';
			return { success: false, message };
		}
	}

	/**
	 * Handles incoming TAP webhook payloads.
	 * @param {Object} webhookData - TAP webhook payload object
	 * @param {string} webhookData.id - TAP transaction ID
	 * @param {Object} webhookData.response - Response object from TAP
	 * @param {string} webhookData.response.code - Status code ('000', '00', '200', etc.)
	 * @param {Object} webhookData.reference - Reference information
	 * @param {string} webhookData.reference.order - Order/transaction ID
	 * @param {number} webhookData.amount - Transaction amount
	 * @returns {Promise<Object>} Webhook processing result
	 */
	async webhook(webhookData) {
		try {
			const acqFlag = webhookData;
			let statusCode = '';
			const code = acqFlag.response?.code;

			if (code === '000' || code === '00') {
				statusCode = 'CAPTURED';
			} else if (code === '200') {
				statusCode = 'PENDING';
			} else {
				statusCode = 'FAIL';
			}

			// Acquirer-wise failure classification for failed payments only
			// (additive — status mapping above is unchanged).
			const updateFields = {
				status: statusCode,
				acquirer_transaction_id: acqFlag.id || '',
			};
			if (statusCode === 'FAIL') {
				updateFields.failure_reason = normalizeFailure({
					...classifyTapFailure(acqFlag, FAILURE_STEPS.WEBHOOK),
					raw: {
						status: acqFlag.status || null,
						code: code || null,
						message: acqFlag.response?.message || null,
					},
				});
			}

			// Update order by reference.order
			await Order.findOneAndUpdate({ trans_id: acqFlag.reference.order }, updateFields);

			const order = await Order.findOne(
				{ trans_id: acqFlag.reference.order },
				{
					merchant: 1,
					amount: 1,
					curr_code: 1,
					status: 1,
					merchant_order_token: 1,
					trans_id: 1,
				}
			).lean();

			return {
				success: true,
				order,
				status_code: code,
				amount: acqFlag.amount,
				transaction_id: acqFlag.reference.order,
				pay_id: acqFlag.id,
				raw_payload: acqFlag,
			};
		} catch (err) {
			return {
				success: false,
				message: err.message || 'TAP webhook processing failed',
			};
		}
	}
}

module.exports = { TAPNonSeamlessClient };
