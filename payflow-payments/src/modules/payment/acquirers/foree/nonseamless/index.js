const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Foree bill_status values: 'paid' = success, 'unpaid' = pending (never a
// failure), anything else ('expired', 'cancelled', ...) is a terminal failure.
const FOREE_PENDING_STATUSES = ['unpaid'];
// Customer-side terminal statuses: the bill expired or was cancelled without
// the customer completing payment.
const FOREE_USER_FAILURE_STATUSES = ['expired', 'cancelled', 'canceled'];

/**
 * Builds the partial failure input (source/code/message/step) for a terminal
 * Foree bill status. Foree statuses/codes are proprietary (not ISO 8583), so
 * an explicit message is always passed. Foree exposes no authentication/3DS
 * detail — only the bill outcome — so the step is always PAYMENT_RESPONSE.
 * @param {string} billStatus - Foree `bill_status` value (e.g. 'expired')
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyForeeFailure(billStatus) {
	const status = String(billStatus || '').toLowerCase();
	let message = billStatus ? `Foree bill payment failed. Status: ${billStatus}` : 'Foree bill payment failed';
	if (status === 'expired') {
		message = 'Foree bill expired before payment was completed';
	} else if (status === 'cancelled' || status === 'canceled') {
		message = 'Foree bill payment was cancelled by the customer';
	}
	return {
		source: FOREE_USER_FAILURE_STATUSES.includes(status) ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code: billStatus || null,
		message,
		step: FAILURE_STEPS.PAYMENT_RESPONSE,
	};
}

class ForeeNonSeamlessClient extends IAcquirerClient {
	/**
	 * Creates a Foree bill via import_bill, then renders the JS Checkout page.
	 * Flow: import_bill API → render checkout.js with create_bill=false.
	 * @param {string} reqId - Request ID for logging.
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} merchantInfo - Merchant details.
	 * @param {object} credential - Contains { API_KEY, BASE_URL, CHECKOUT_URL, BILLER_NAME }.
	 *   API_KEY      : Foree API key (used for both import_bill and checkout.js).
	 *   BASE_URL     : Bill API base, e.g. https://api-sandbox.foreebill.com/
	 *   CHECKOUT_URL : checkout.js URL. Defaults to sandbox if not set.
	 *   BILLER_NAME  : Sub-biller / Till ID.
	 * @returns {Promise<object>} - render_type RENDER with view_name 'foree'.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const {
			API_KEY: api_key,
			BASE_URL: foreeURL,
			BILLER_NAME: sub_biller_name,
			CHECKOUT_URL: checkoutJsUrl,
		} = credential;

		const resolvedCheckoutUrl = (checkoutJsUrl || '').trim() || 'https://checkout-sandbox.foree.co/checkout.js';

		try {
			const consumerName = [order.customer_first_name, order.customer_last_name].filter(Boolean).join(' ') || '';
			const callbackUrl = `${appUrl}/core/payment/response/${order._id}`;

			// Step 1: Create the bill on Foree so checkout.js can find it by reference_number
			const billRequest = {
				crn: String(order.trans_id),
				sub_biller_name: sub_biller_name || '',
				consumer_name: consumerName,
				customer_email_address: order.customer_email || '',
				customer_phone_number: order.customer_mobile || '',
				amount: Number(order.amount),
				bill_details: { generate_qr: false },
			};

			const billResponse = await axios.post(`${foreeURL}business/import_bill`, billRequest, {
				headers: {
					'Content-Type': 'application/json',
					'X-API-KEY': api_key,
				},
				metadata: {
					reqId,
					order,
					name: AcqName.foree,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						if (responseData?.response_code !== 0) {
							return { customStatusCode: StepStatus.FAIL };
						}
						return { customStatusCode: StepStatus.SUCCESS };
					},
				},
			});

			const resData = billResponse.data;
			if (resData?.response_code !== 0) {
				// Genuine Foree import_bill rejection — persist failure classification
				// directly (some createOrder callers persist nothing from the return).
				const failureInput = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: resData?.response_code,
					message:
						resData?.response_message ||
						resData?.message ||
						`Foree import_bill failed. Response code: ${resData?.response_code}`,
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...failureInput,
								raw: {
									response_code: resData?.response_code ?? null,
									response_message: resData?.response_message || resData?.message || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist Foree createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: `Foree import_bill failed. Response code: ${resData?.response_code}`,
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

			const billData = resData?.response_data?.bill || resData?.response_data || {};
			const referenceNumber = billData?.reference_number || String(order.trans_id);

			// await Order.updateOne(
			// 	{ _id: order._id },
			// 	{ acquirer_transaction_id: referenceNumber, temp_order_id: referenceNumber }
			// );

			// Step 2: Render checkout.js page — bill already exists, so create_bill = false
			return {
				success: true,
				orderCreated: true,
				acquirer_transaction_id: referenceNumber,
				render_type: viewTypes.RENDER,
				acquirer_type: AcqName.foree + '_' + Type.nonseamless,
				render_data: {
					view_name: 'foree',
					method: 'GET',
					action_url: '',
					checkout_js_url: resolvedCheckoutUrl,
					foree_key: api_key,
					foree_amount: String(order.amount),
					foree_reference_number: referenceNumber,
					foree_callback_url: callbackUrl,
					foree_consumer_name: consumerName,
					foree_customer_email: order.customer_email || '',
					foree_customer_phone: order.customer_mobile || '',
					foree_cancel_url: order.pg_cancel_url || order.fail_url || callbackUrl,
				},
			};
		} catch (err) {
			console.error('Error in Foree createOrder:', err);
			// Genuine Foree error body (response_code/response_message) is an acquirer
			// failure; exceptions/network errors with no acquirer error body are OUR_END.
			const foreeError = err.response?.data;
			const hasForeeError = foreeError && (foreeError.response_code != null || foreeError.response_message);
			const failureInput = {
				source: hasForeeError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: hasForeeError
					? (foreeError.response_code ?? null)
					: String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message:
					foreeError?.response_message || foreeError?.message || err.message || 'Foree order creation failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist acquirer-wise failure classification (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: hasForeeError
								? {
										response_code: foreeError.response_code ?? null,
										response_message: foreeError.response_message || foreeError.message || null,
									}
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Foree createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				message: err.message || 'Unknown error with Foree',
				acquirer_down: Boolean(err.isAxiosError && !err.response),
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

	// /**
	//  * Creates a Foree bill (import_bill) and returns the payment link for redirect.
	//  * @param {string} reqId - Request ID for logging.
	//  * @param {object} order - The order document (MongoDB).
	//  * @param {object} merchantInfo - Merchant details.
	//  * @param {object} credential - Contains { api_key, foreeURL, sub_biller_name }.
	//  * @returns {Promise<object>} - { success, render_details } or error object.
	//  */
	// async createOrder(reqId, order, merchantInfo, credential) {
	// 	const { API_KEY: api_key, BASE_URL: foreeURL, BILLER_NAME: sub_biller_name } = credential;
	// 	const callbackUrl = `${appUrl}/core/payment/response/${order._id}`;

	// 	try {
	// 		const billRequest = {
	// 			crn: String(order.trans_id),
	// 			sub_biller_name: sub_biller_name || '',
	// 			consumer_name: [order.customer_first_name, order.customer_last_name].filter(Boolean).join(' ') || '',
	// 			customer_email_address: order.customer_email || '',
	// 			customer_phone_number: order.customer_mobile || '',
	// 			amount: Number(order.amount),
	// 			bill_details: {
	// 				generate_qr: true,
	// 			},
	// 			callback_url: callbackUrl,
	// 		};

	// 		if (order.due_date) {
	// 			billRequest.due_date = order.due_date;
	// 		}
	// 		if (order.expiry_date) {
	// 			billRequest.expiry_date = order.expiry_date;
	// 		}
	// 		if (order.late_amount != null) {
	// 			billRequest.late_amount = Number(order.late_amount);
	// 		}

	// 		const response = await axios.post(`${foreeURL}business/import_bill`, billRequest, {
	// 			headers: {
	// 				'Content-Type': 'application/json',
	// 				'X-API-KEY': api_key,
	// 			},
	// 			metadata: {
	// 				reqId,
	// 				order,
	// 				name: AcqName.foree,
	// 				type: Type.nonseamless,
	// 				steps: Steps.createOrder,
	// 				evaluateResponse: (responseData) => {
	// 					if (responseData?.response_code !== 0) {
	// 						return { customStatusCode: StepStatus.FAIL };
	// 					}
	// 					const paymentLink =
	// 						responseData?.response_data?.payment_link || responseData?.response_data?.bill?.payment_link;
	// 					if (!paymentLink) {
	// 						return { customStatusCode: StepStatus.LINK_MISSING };
	// 					}
	// 					return { customStatusCode: StepStatus.SUCCESS };
	// 				},
	// 			},
	// 		});

	// 		const resData = response.data;

	// 		if (resData?.response_code !== 0) {
	// 			return {
	// 				success: false,
	// 				message: `Foree bill creation failed. Response code: ${resData?.response_code}`,
	// 				acquirer_down: false,
	// 				render_type: viewTypes.RENDER,
	// 				render_data: {
	// 					view_name: 'error',
	// 					action_url: '',
	// 					form_fields: {},
	// 					method: 'GET',
	// 					errormsg: 'Create Order Failed.',
	// 				},
	// 			};
	// 		}

	// 		const billData = resData?.response_data?.bill || resData?.response_data || {};
	// 		const paymentLink = billData?.payment_link;
	// 		const referenceNumber = billData?.reference_number || String(order.trans_id);

	// 		if (!paymentLink) {
	// 			return {
	// 				success: false,
	// 				message: 'Foree bill creation failed: payment_link missing in response.',
	// 				acquirer_down: false,
	// 				render_type: viewTypes.RENDER,
	// 				render_data: {
	// 					view_name: 'error',
	// 					action_url: '',
	// 					form_fields: {},
	// 					method: 'GET',
	// 					errormsg: 'Create Order Failed.',
	// 				},
	// 			};
	// 		}

	// 		// await Order.updateOne(
	// 		// 	{ _id: order._id },
	// 		// 	{ acquirer_transaction_id: referenceNumber, temp_order_id: referenceNumber }
	// 		// );

	// 		return {
	// 			success: true,
	// 			orderCreated: true,
	// 			acquirer_transaction_id: referenceNumber,
	// 			render_type: viewTypes.REDIRECT,
	// 			actionUrl: paymentLink,
	// 			render_data: {
	// 				view_name: 'redirect',
	// 				type: 'REDIRECT',
	// 				action_url: paymentLink,
	// 				data: { action_url: paymentLink },
	// 			},
	// 			acquirer_type: AcqName.foree + '_' + Type.nonseamless,
	// 		};
	// 	} catch (err) {
	// 		console.error('Error in Foree createOrder:', err);
	// 		const message = err.response?.data?.message || err.message || 'Unknown error with Foree';
	// 		const acquirerDown = Boolean(err.isAxiosError && !err.response);
	// 		return {
	// 			success: false,
	// 			message,
	// 			acquirer_down: acquirerDown,
	// 			render_type: viewTypes.RENDER,
	// 			render_data: {
	// 				view_name: 'error',
	// 				action_url: '',
	// 				form_fields: {},
	// 				method: 'GET',
	// 				errormsg: 'Create Order Failed',
	// 			},
	// 		};
	// 	}
	// }

	/**
	 * Checks bill/payment status for a given Foree transaction.
	 * @param {string} reqId - Request ID for logging.
	 * @param {object} order - Should include acquirer_transaction_id (reference_number).
	 * @param {object} credential - Contains { api_key, foreeURL }.
	 * @returns {Promise<object>} - { success, data } or { success: false, message }.
	 */
	async statusCheck(reqId, order, credential) {
		const { API_KEY: api_key, BASE_URL: foreeURL } = credential;
		const referenceNumber = order.acquirer_transaction_id || String(order.trans_id);

		try {
			const { data: resp } = await axios.post(
				`${foreeURL}checkout/bill_status`,
				{ reference_number: referenceNumber },
				{
					headers: {
						'Content-Type': 'application/json',
						'X-API-KEY': api_key,
					},
					metadata: {
						reqId,
						order,
						name: AcqName.foree,
						type: Type.nonseamless,
						steps: Steps.statusCheck,
						evaluateResponse: (responseData) => {
							if (responseData?.response_code !== 0) {
								return { customStatusCode: StepStatus.STATUS_FAIL };
							}
							const billStatus =
								responseData?.response_data?.bill_status || responseData?.response_data?.bill?.bill_status;
							if (!billStatus) {
								return { customStatusCode: StepStatus.STATUS_MISSING };
							}
							if (billStatus === 'paid') {
								return { customStatusCode: StepStatus.STATUS_SUCCESS };
							}
							return { customStatusCode: StepStatus.STATUS_FAIL };
						},
					},
				}
			);

			if (resp?.response_code !== 0) {
				return {
					success: false,
					message: `Foree status check failed. Response code: ${resp?.response_code}`,
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Foree Status Check Failed.',
					},
				};
			}

			const billData = resp?.response_data?.bill || resp?.response_data || {};
			const billStatus = billData?.bill_status;
			const refNumber = billData?.reference_number || billData?.business_crn || referenceNumber;

			if (!billStatus) {
				return {
					success: false,
					message: 'Status check failed: bill_status missing in response.',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Foree Status Check Failed: Invalid response.',
					},
				};
			}

			if (billStatus === 'paid') {
				return {
					success: true,
					data: {
						status_code: billStatus,
						acquirer_transaction_id: order.acquirer_transaction_id,
						payment_ref: order._id,
						payment_type: billData?.instrument_type || '',
						payment_id: billData?.transaction_ref_id || refNumber,
						message: 'Foree NSL Transaction Successful',
						raw_response: resp,
					},
				};
			} else {
				// Acquirer-wise failure classification: only for terminal failure
				// statuses — 'unpaid' is pending and never produces failure_* fields.
				const isPending = FOREE_PENDING_STATUSES.includes(String(billStatus).toLowerCase());
				return {
					success: false,
					data: {
						status_code: billStatus,
						acquirer_transaction_id: order.acquirer_transaction_id,
						payment_ref: order._id,
						payment_type: billData?.instrument_type || '',
						payment_id: billData?.transaction_ref_id || refNumber,
						message: `Foree NSL Transaction Not Completed. Status: ${billStatus}`,
						raw_response: resp,
						...(isPending ? {} : toStatusFailureFields(classifyForeeFailure(billStatus))),
					},
				};
			}
		} catch (err) {
			console.error('Error in Foree statusCheck:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error during Foree status check';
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
					errormsg: 'Foree Status Check Failed',
				},
			};
		}
	}

	/**
	 * Handles incoming Foree payment confirmation webhooks.
	 * Foree POSTs the bill payment payload; merchant must respond with success JSON.
	 * @param {object} webhookData - The JSON payload from Foree.
	 * @returns {Promise<object>} - { status, order, status_code, ... }
	 */
	async webhook(webhookData) {
		const acquirerName = `${AcqName.foree}_${Type.nonseamless}`;
		try {
			const billData = webhookData?.response_data?.bill || webhookData;

			if (!billData) {
				console.error('Invalid Foree webhook data received:', webhookData);
				return {
					status: false,
					message: 'Invalid webhook data received',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			const billStatus = billData?.bill_status;
			const businessCrn = billData?.buisness_crn || billData?.business_crn;

			let status_code = '';
			switch (billStatus) {
				case 'paid':
					status_code = 'CAPTURED';
					break;
				case 'unpaid':
					status_code = 'PENDING';
					break;
				case 'expired':
					status_code = 'EXPIRED';
					break;
				default:
					status_code = 'FAIL';
			}

			// Acquirer-wise failure classification for terminal failure statuses
			// (additive — status mapping above is unchanged). 'paid'/'unpaid' never
			// produce a failure_reason.
			const webhookUpdateSet = { status: status_code };
			if (status_code === 'EXPIRED' || status_code === 'FAIL') {
				webhookUpdateSet.failure_reason = normalizeFailure({
					...classifyForeeFailure(billStatus),
					step: FAILURE_STEPS.WEBHOOK,
					raw: {
						bill_status: billStatus || null,
						transaction_ref_id: billData?.transaction_ref_id || null,
					},
				});
			}

			const searchConditions = [];
			if (businessCrn) {
				searchConditions.push({ trans_id: businessCrn }, { acquirer_transaction_id: businessCrn });
			}
			if (billData?.reference_number) {
				searchConditions.push(
					{ trans_id: billData.reference_number },
					{ acquirer_transaction_id: billData.reference_number }
				);
			}

			let order = null;
			if (searchConditions.length > 0) {
				order = await Order.findOneAndUpdate(
					{ $or: searchConditions },
					{ $set: webhookUpdateSet },
					{ new: true, lean: true }
				);
			}

			if (!order) {
				return {
					status: false,
					message: 'Order not found for webhook update',
					status_code,
					amount: billData?.paid_amount || '',
					transaction_id: '',
					pay_id: billData?.transaction_ref_id || businessCrn || '',
					req_body: webhookData,
					acqName: acquirerName,
				};
			}

			return {
				status: true,
				order,
				status_code,
				amount: billData?.paid_amount || '',
				transaction_id: order?.trans_id || '',
				pay_id: billData?.transaction_ref_id || businessCrn || '',
				req_body: webhookData,
				acqName: acquirerName,
			};
		} catch (error) {
			console.error('Error in Foree webhook handler:', error);
			return {
				status: false,
				message: 'Error processing Foree webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}
}

module.exports = { ForeeNonSeamlessClient };
