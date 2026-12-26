const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { HttpStatus } = require('../../../../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// PayTabs terminal failure statuses: V = Voided, E = Error, D = Declined.
const PAYTABS_FAILURE_STATUSES = ['V', 'E', 'D'];

/**
 * Builds the partial failure input (source/code/message/step) for a declined
 * PayTabs `payment_result`. PayTabs `response_code` is often a bank ISO 8583
 * code, so the shared classifier can backfill a description when PayTabs
 * sends no message. Step is '3DS' when the decline is authentication-related,
 * otherwise 'AUTHORIZATION'.
 * @param {object} paymentResult - PayTabs `payment_result` object
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyPayTabsFailure(paymentResult = {}) {
	const code = paymentResult.response_code || paymentResult.response_status || null;
	const message = paymentResult.response_message || paymentResult.acquirerMessage || null;
	const is3dsFailure =
		['T0', 'T2'].includes(String(code)) || /3-?d(s|\s?secure)|authenticat/i.test(message || '');
	return {
		source: FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class PayTabsNonSeamlessClient extends IAcquirerClient {

	/**
	 * Creates a hosted payment page request with PayTabs.
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order - The order document (MongoDB)
	 * @param {object} merchantInfo - Merchant details
	 * @param {object} credential - Contains { profile_id, server_key, payTabsURL }
	 * @returns {Promise<object>} - { success, render_details } or error object
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		// Fix: Extract from credential with correct property names
		const { PROFILE_ID: profile_id, SERVER_KEY: server_key, DOMAIN: payTabsDomain } = credential;

		// Construct the full URL
		const payTabsURL = `https://${payTabsDomain}`;

		try {
			// PayTabs API endpoint for hosted payment page
			const payTabsEndpoint = `${payTabsURL}/payment/request`;
			const additional_info = order.additional_info || {};
			// Prepare the payment request payload
			const orderRequest = {
				profile_id: profile_id,
				tran_type: 'sale',
				tran_class: 'ecom',
				cart_id: order.trans_id,
				cart_currency: (order.curr_code || 'AED').toUpperCase(),
				cart_amount: Number(order.amount),
				cart_description: order.desc || 'Payment for order',
				paypage_lang: 'en',
				customer_details: {
					name: additional_info.customer_details?.name || '',
					email: additional_info.customer_details?.email || order.customer_email || '',
					phone: additional_info.customer_details?.customer_mobile || order.customer_mobile || '',
					country: additional_info.customer_details?.country || 'AE',
					state: additional_info.customer_details?.state || 'Dubai',
					city: additional_info.customer_details?.city || 'Dubai',
					street1: additional_info.customer_details?.street1 || 'Dubai',
					zip: additional_info.customer_details?.zip || '000000',
				},
				hide_shipping: true,
				callback: `${appUrl}/core/acquirer_webhook/paytabs`, // Webhook URL for IPN
				return: `${appUrl}/core/payment/response/${order._id}`,
				cancel: order.pg_cancel_url,
			};

			// Add optional framing parameters only if they exist
			if (additional_info.customer_details?.framed !== undefined) {
				orderRequest.framed = additional_info.customer_details.framed;
			}
			if (additional_info.customer_details?.framed_return_top !== undefined) {
				orderRequest.framed_return_top = additional_info.customer_details.framed_return_top;
			}
			if (additional_info.customer_details?.framed_return_parent !== undefined) {
				orderRequest.framed_return_parent = additional_info.customer_details.framed_return_parent;
			}
			if (additional_info.customer_details?.force_full_ui !== undefined) {
				orderRequest.force_full_ui = additional_info.customer_details.force_full_ui;
			}
			const response = await axios.post(payTabsEndpoint, orderRequest, {
				headers: {
					Authorization: server_key,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.paytabs,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const hasTransactionRef = responseData?.tran_ref;
						const hasRedirectUrl = responseData?.redirect_url;

						if (!hasTransactionRef) {
							console.error('PayTabs createOrder failed: tran_ref missing');
							return {
								customStatusCode: StepStatus.REQID_MISSING,
							};
						} else if (!hasRedirectUrl) {
							console.error('PayTabs createOrder failed: redirect_url missing');
							return {
								customStatusCode: StepStatus.LINK_MISSING,
							};
						} else {
							return {
								customStatusCode: StepStatus.SUCCESS,
							};
						}
					},
				},
			});

			const responseData = response.data;
			const { tran_ref, redirect_url } = responseData;

			if (!tran_ref || !redirect_url) {
				// Persist acquirer-wise failure classification (additive — status flow unchanged).
				const paymentResult = responseData?.payment_result || {};
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								source: FAILURE_SOURCES.ACQUIRER,
								code: paymentResult.response_code || paymentResult.response_status || responseData?.code || null,
								message:
									paymentResult.response_message ||
									paymentResult.acquirerMessage ||
									responseData?.message ||
									'PayTabs payment page creation failed',
								step: FAILURE_STEPS.CREATE_ORDER,
								raw: {
									response_status: paymentResult.response_status || null,
									response_code: paymentResult.response_code || responseData?.code || null,
									response_message: paymentResult.response_message || responseData?.message || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist PayTabs createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: 'PayTabs payment page creation failed or missing transaction reference/redirect URL.',
					acquirer_down: false,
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

			// Update order with PayTabs transaction reference
			await Order.updateOne(
				{ _id: order._id },
				{
					acquirer_transaction_id: tran_ref,
					temp_order_id: tran_ref,
				}
			);

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.REDIRECT,
				actionUrl: redirect_url,
				render_data: {
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: redirect_url,
					data: { action_url: redirect_url },
				},
				acquirer_type: AcqName.paytabs + '_' + Type.nonseamless,
			};
		} catch (err) {
			console.error('Error in PayTabs createOrder:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error with PayTabs';
			const acquirerDown = err.isAxiosError && !err.response;

			// Persist failure classification: genuine PayTabs decline (payment_result
			// present on the error body) is ACQUIRER; exceptions/network errors are OUR_END.
			const errPaymentResult = err.response?.data?.payment_result;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure(
							errPaymentResult
								? {
										...classifyPayTabsFailure(errPaymentResult),
										message: errPaymentResult.response_message || errPaymentResult.acquirerMessage || message,
										step: FAILURE_STEPS.CREATE_ORDER,
										raw: {
											response_status: errPaymentResult.response_status || null,
											response_code: errPaymentResult.response_code || null,
											response_message: errPaymentResult.response_message || null,
										},
									}
								: {
										source: FAILURE_SOURCES.OUR_END,
										code: String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
										message,
										step: FAILURE_STEPS.CREATE_ORDER,
										raw: err.response?.data
											? { code: err.response.data.code, message: err.response.data.message }
											: null,
									}
						),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist PayTabs createOrder failure_reason to DB:', _dbErr);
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
			};
		}
	}

	/**
	 * Checks payment status for a given PayTabs transaction.
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order - Should include acquirer_transaction_id
	 * @param {object} credential - Contains { profile_id, server_key, payTabsURL }
	 * @returns {Promise<object>} - { success, data } or { success: false, message }
	 */
	async statusCheck(reqId, order, credential) {
		const { SERVER_KEY: server_key, DOMAIN: payTabsDomain, PROFILE_ID: profile_id } = credential;
		const payTabsURL = `https://${payTabsDomain}`;
		const transactionRef = order.acquirer_transaction_id;

		try {
			const statusEndpoint = `${payTabsURL}/payment/query`;

			const statusRequest = {
				profile_id: profile_id,
				tran_ref: transactionRef,
			};

			const response = await axios.post(statusEndpoint, statusRequest, {
				headers: {
					Authorization: server_key,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.paytabs,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						if (!responseData?.payment_result && !responseData?.tran_ref) {
							return {
								customStatusCode: StepStatus.STATUS_FAIL,
							};
						} else if (!responseData?.payment_result) {
							return {
								customStatusCode: StepStatus.STATUS_MISSING,
							};
						} else if (!responseData?.tran_ref) {
							return {
								customStatusCode: StepStatus.TRANSACTION_ID_MISSING,
							};
						} else {
							return {
								customStatusCode: StepStatus.STATUS_SUCCESS,
							};
						}
					},
				},
			});

			const responseData = response.data;

			if (!(responseData?.payment_result && responseData?.tran_ref)) {
				return {
					success: false,
					message: 'Status check failed: Missing payment result or transaction reference in response.',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'PayTabs Status Check Failed: Invalid response.',
					},
				};
			}

			// Map PayTabs payment result to internal status codes
			const paymentResult = responseData.payment_result;
			let statusCode = 'PENDING'; //NOSONAR

			// PayTabs payment result mapping
			switch (paymentResult?.response_status) {
				case 'A': // Authorized/Approved
					statusCode = paymentResult.response_code === '100' ? 'CAPTURED' : 'AUTHORIZED';
					break;
				case 'H': // Hold (pending)
					statusCode = 'PENDING'; //NOSONAR
					break;
				case 'P': // Pending
					statusCode = 'PENDING'; //NOSONAR
					break;
				case 'V': // Voided
					statusCode = 'CANCELLED';
					break;
				case 'E': // Error
				case 'D': // Declined
				default:
					statusCode = 'FAILED';
					break;
			}

			// Acquirer-wise failure classification: only for terminal failure statuses
			// (V/E/D, or anything the default branch mapped to FAILED). Pending/hold
			// states never produce failure_* fields.
			let failureDetails = {};
			if (PAYTABS_FAILURE_STATUSES.includes(paymentResult?.response_status) || statusCode === 'FAILED') {
				failureDetails = toStatusFailureFields(classifyPayTabsFailure(paymentResult));
			}

			const payload = {
				status_code: statusCode,
				acquirer_transaction_id: responseData.tran_ref,
				payment_ref: order._id,
				payment_id: responseData.payment_result?.transaction_id || responseData.tran_ref,
				message: responseData.payment_result?.response_message || 'PayTabs Transaction',
				raw_response: responseData,
				payment_type: responseData.payment_info.card_type || '',
				...failureDetails,
			};
			if (PAYTABS_FAILURE_STATUSES.includes(paymentResult?.response_status)) {
				return {
					success: false,
					data: payload,
				};
			}
			return {
				success: true,
				data: payload,
			};
		} catch (err) {
			console.error('Error in PayTabs statusCheck:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error during PayTabs status check';
			const acquirerDown = err.isAxiosError && !err.response;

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
					errormsg: 'PayTabs Status Check Failed',
				},
			};
		}
	}

	/**
	 * Initiates a refund for a completed PayTabs transaction.
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order - Should include acquirer_transaction_id
	 * @param {object} credential - Contains { profile_id, server_key, payTabsURL }
	 * @param {number} refundAmount - Amount to refund (in main currency units)
	 * @returns {Promise<object>}
	 */
	async refund(reqId, order, credential, refundAmount) {
		refundAmount = convertRefundAmount(refundAmount, AcqName.paytabs, Type.nonseamless);
		try {
			const { SERVER_KEY: server_key, DOMAIN: payTabsDomain, PROFILE_ID: profile_id } = credential;
			const payTabsURL = `https://${payTabsDomain}`;
			const refundEndpoint = `${payTabsURL}/payment/request`;

			const refundRequest = {
				profile_id: profile_id,
				tran_type: 'refund',
				tran_class: 'ecom',
				cart_id: order.trans_id,
				cart_currency: (order.curr_code || 'AED').toUpperCase(),
				cart_amount: Number(refundAmount),
				cart_description: `Refund for order ${order.trans_id}`,
				tran_ref: order.acquirer_transaction_id,
			};

			const response = await axios.post(refundEndpoint, refundRequest, {
				headers: {
					Authorization: server_key,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.paytabs,
					type: Type.nonseamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						if (!responseData.tran_ref) {
							return { customStatusCode: StepStatus.REFUND_FAIL };
						}

						const paymentResult = responseData.payment_result;
						if (paymentResult?.response_status === 'A') {
							return { customStatusCode: StepStatus.REFUND_SUCCESS };
						} else if (paymentResult?.response_status === 'P' || paymentResult?.response_status === 'H') {
							return { customStatusCode: StepStatus.REFUND_PENDING };
						} else {
							return { customStatusCode: StepStatus.REFUND_FAIL };
						}
					},
				},
			});

			const responseData = response.data;

			// Determine refund status based on PayTabs response
			let refundStatus = '';
			const paymentResult = responseData.payment_result;

			if (!responseData.tran_ref) {
				refundStatus = 'REFUND_FAILED';
			} else if (paymentResult?.response_status === 'A') {
				if (paymentResult.response_code && paymentResult.response_code !== '') {
					refundStatus = 'REFUNDED';
				} else {
					refundStatus = 'REFUND_PENDING';
				}
			} else if (paymentResult?.response_status === 'P') {
				refundStatus = 'REFUND_PENDING';
			} else if (paymentResult?.response_status === 'H') {
				refundStatus = 'REFUND_PENDING';
			} else if (paymentResult?.response_status === 'D' || paymentResult?.response_status === 'E') {
				refundStatus = 'REFUND_FAILED';
			} else {
				refundStatus = 'REFUND_PENDING';
			}

			if (paymentResult?.response_status === 'D' || paymentResult?.response_status === 'E') {
				return {
					success: false,
					status_code: refundStatus,
					refundid: responseData.tran_ref,
					payment_ref: responseData.cart_id,
					payment_id: order.trans_id,
					raw_response: responseData,
					payment_gateway_response: {
						supplier_id: responseData.tran_ref || '',
						sub_supplier_id: '',
						created: new Date().toISOString(),
					},
					error_code: HttpStatus.NOT_ACCEPTABLE,
					message: paymentResult?.response_message || 'PayTabs refund failed',
				};
			}

			return {
				success: true,
				status_code: refundStatus,
				refundid: responseData.tran_ref,
				payment_ref: responseData.cart_id,
				payment_id: order.trans_id,
				raw_response: responseData,
				payment_gateway_response: {
					supplier_id: responseData.tran_ref || '',
					sub_supplier_id: '',
					created: new Date().toISOString(),
				},
			};
		} catch (e) {
			console.error('PayTabs refund error:', e);
			const errorMessage = e.response?.data?.message || e.message || 'PayTabs refund failed';

			return {
				success: false,
				message: errorMessage,
				error_code: e.response?.status || HttpStatus.BAD_GATEWAY,
				raw_response: e.response?.data || {},
			};
		}
	}

	/**
	 * Handles PayTabs IPN (Instant Payment Notification) webhooks
	 * @param {object} webhookData - The raw webhook data from PayTabs
	 * @param {object} credential - Contains server_key for signature verification (optional)
	 * @returns {Promise<object>}
	 */
	async webhook(webhookData, credential = null) {
		const acquirerName = 'PAYTABS_NONSEAMLESS';

		try {
			const body = webhookData || {};

			// PayTabs IPN structure validation
			if (!body.tran_ref) {
				console.error('PayTabs webhook missing tran_ref');
				return {
					success: false,
					message: 'Invalid PayTabs webhook: missing transaction reference',
					error: 'Missing tran_ref',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			// Extract PayTabs webhook data according to IPN documentation
			const {
				tran_ref: transactionRef,
				payment_result = {},
				pt_invoice_id,
				cart_id: cartId,
				cart_currency: currency,
				cart_amount: amount,
				payment_info = {},
			} = body;

			const {
				response_status: responseStatus,
				response_code: responseCode,
				transaction_id: gatewayTransactionId,
				cvv_result,
				avs_result,
			} = payment_result;

			const { card_scheme, payment_method, card_first_six, card_last_four, digital_wallet } = payment_info || {};

			// Map PayTabs response status to internal status codes (based on actual PayTabs documentation)
			let statusCode = 'PENDING'; //NOSONAR

			switch (responseStatus) {
				case 'A': // Authorized/Approved
					if (responseCode === '100') {
						statusCode = 'CAPTURED'; // Successful payment
					} else {
						statusCode = 'AUTHORIZED'; // Authorized but not captured
					}
					break;

				case 'H': // Hold (pending review/fraud check)
					statusCode = 'PENDING'; //NOSONAR
					break;

				case 'P': // Pending
					statusCode = 'PENDING'; //NOSONAR
					break;

				case 'V': // Voided/Cancelled
					statusCode = 'CANCELLED';
					break;

				case 'E': // Error
					statusCode = 'FAILED';
					break;

				case 'D': // Declined
					statusCode = 'FAILED';
					break;

				default:
					console.warn(`Unknown PayTabs response status: ${responseStatus}`);
					statusCode = 'FAILED';
					break;
			}

			// Acquirer-wise failure classification for failed/voided payments
			// (additive — status mapping above is unchanged).
			const webhookUpdateSet = { status: statusCode };
			let webhookFailureDetails = {};
			if (PAYTABS_FAILURE_STATUSES.includes(responseStatus) || statusCode === 'FAILED') {
				const failureInput = classifyPayTabsFailure(payment_result);
				webhookUpdateSet.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						response_status: responseStatus || null,
						response_code: responseCode || null,
						response_message: payment_result.response_message || null,
					},
				});
				webhookFailureDetails = toStatusFailureFields(failureInput);
			}

			// Find and update order by cart_id (which should be our trans_id)
			const order = await Order.findOneAndUpdate(
				{ $or: [{ trans_id: cartId }, { acquirer_transaction_id: transactionRef }] },
				{
					$set: webhookUpdateSet,
				},
				{ new: true, lean: true }
			);

			if (!order) {
				console.error(`PayTabs webhook: Order not found for cart_id: ${cartId}`);
				return {
					success: false,
					message: `Order not found for cart_id: ${cartId}`,
					error: 'Order not found',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			return {
				success: true,
				order,
				status_code: statusCode,
				amount: amount || order.amount,
				currency: currency || order.curr_code,
				transaction_id: cartId,
				pay_id: gatewayTransactionId || transactionRef,
				payment_method: payment_method || card_scheme,
				req_body: body,
				acqName: acquirerName,
				message: 'PayTabs webhook processed successfully',
				// Additional PayTabs specific data
				pt_invoice_id,
				cvv_result,
				avs_result,
				card_info: {
					first_six: card_first_six,
					last_four: card_last_four,
					scheme: card_scheme,
					digital_wallet,
				},
				event: responseStatus,
				...webhookFailureDetails,
			};
		} catch (error) {
			console.error('Error processing PayTabs webhook:', error);
			return {
				success: false,
				message: error.message || 'Error processing PayTabs webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}
}

module.exports = { PayTabsNonSeamlessClient };
