const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class NgeniusNonSeamlessClient extends IAcquirerClient {

	/**
	 * Generate access token for Ngenius API
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} credential - Contains authentication details (will be used after testing)
	 * @returns {Promise<object>} - { success, data, acquirerDown, message }
	 */
	async generateToken(reqId, credential = null) {
		try {
			// For testing, use hardcoded values. Later use credential object
			const tokenUrl = credential?.TOKEN_URL;
			const apiKey = credential?.API_KEY;
			const realm = credential?.REALM;

			const response = await axios.post(
				tokenUrl,
				{
					realmName: realm,
				},
				{
					headers: {
						'Content-Type': 'application/vnd.ni-identity.v1+json',
						Accept: 'application/vnd.ni-identity.v1+json',
						Authorization: `Basic ${apiKey}`,
					},
					metadata: {
						reqId: reqId,
						order: { transactionId: reqId },
						name: AcqName.ngenius,
						type: Type.nonseamless,
						steps: Steps.generateToken,
						evaluateResponse: (_responseData) => {
							return {
								customStatusCode: StepStatus.GENERATE_TOKEN_SUCCESS,
							};
						},
					},
				}
			);

			return {
				success: true,
				data: response.data,
				acquirerDown: false,
				message: 'Token generated successfully',
			};
		} catch (error) {
			console.error('Error in Ngenius generateToken:', error);
			let message;
			let acquirerDown = false;
			let errorData = null;

			if (error.isAxiosError) {
				if (error.response) {
					message = `Token generation failed: ${error.response.data?.message || JSON.stringify(error.response.data)}`;
					errorData = error.response.data;
				} else {
					message = 'Token generation failed: no response from Ngenius';
				}
			} else {
				message = `Token generation error: ${error.message}`;
			}

			return {
				success: false,
				message,
				acquirerDown,
				data: errorData,
			};
		}
	}

	/**
	 * Creates a hosted-page payment request with Ngenius.
	 * @param {string} reqId - Request ID for tracking.
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} merchantInfo - Merchant details.
	 * @param {object} credential - Contains authentication details.
	 * @returns {Promise<object>} - { success, render_details } or error object.
	 */
	async createOrder(reqId, order, merchantInfo, credential = null) {
		try {
			// Generate token first

			const orderTokenResult = await this.generateToken(reqId, credential);
			if (!orderTokenResult?.success || !orderTokenResult?.data?.access_token) {
				return {
					success: false,
					message: orderTokenResult.message || 'Token generation failed or token not found.',
					acquirer_down: orderTokenResult.acquirerDown || false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: orderTokenResult.message || 'Create Order Failed: Token issue.',
					},
				};
			}

			const tokenData = orderTokenResult.data;

			// For testing, use hardcoded values. Later use credential object
			const baseUrl = credential?.BASE_URL || credential?.CREATE_URL;
			const outletId = credential?.OUTLET_ID || credential?.OUTLET_REF;

			const payload = {
				action: 'PURCHASE',
				language: 'en',
				merchantOrderReference: order.trans_id,
				amount: {
					currencyCode: order.curr_code.toUpperCase(),
					value: Math.round(Number(order.amount) * 100),
				},
				merchantAttributes: {
					skip3DS: false,
					skipConfirmationPage: true,
					cancelUrl: appUrl + '/core/payment/response/' + order._id,
					redirectUrl: appUrl + '/core/payment/response/' + order._id,
					paymentAttempts: 3,
				},
				emailAddress: order.customer_email,
				billingAddress: {
					firstName: order.customer_first_name || 'Customer',
					lastName: order.customer_last_name || 'User',
					countryCode: 'AE',
					address1: 'NA',
					city: 'Dubai',
				},
				shippingAddress: {
					firstName: order.customer_first_name || 'Customer',
					lastName: order.customer_last_name || 'User',
					countryCode: 'AE',
					address1: 'NA',
					city: 'Dubai',
				},
			};

			const response = await axios.post(`${baseUrl}/transactions/outlets/${outletId}/orders`, payload, {
				headers: {
					'Content-Type': 'application/vnd.ni-payment.v2+json',
					Accept: 'application/vnd.ni-payment.v2+json',
					Authorization: `Bearer ${tokenData.access_token}`,
				},
				metadata: {
					reqId: reqId,
					order,
					name: AcqName.ngenius,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData?.reference && responseData?._links?.payment?.href;
						return {
							customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
						};
					},
				},
			});
			const orderDetail = response.data;

			if (!orderDetail.reference || !orderDetail._links?.payment?.href) {
				return {
					success: false,
					message: 'Invalid response from Ngenius API',
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Create Order Failed: Invalid API response',
					},
				};
			}

			// Update order with acquirer transaction ID
			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: orderDetail.reference });

			// Extract payment URL and code for redirect
			const paymentUrl = orderDetail._links.payment.href;
			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.REDIRECT,
				render_data: {
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: paymentUrl,
					form_fields: {},
					method: 'GET',
				},
				acquirer_type: AcqName.ngenius + '_' + Type.nonseamless,
				acquirer_transaction_id: orderDetail.reference,
			};
		} catch (err) {
			console.error('Error in Ngenius createOrder:', err);
			// 🔥 ADD THIS TO SEE THE DETAILED ERROR:
			if (err.response?.data) {
				console.error('📋 NGENIUS API ERROR DETAILS:', JSON.stringify(err.response.data, null, 2));
			}
			const message = err.response?.data?.message || err.message || 'Unknown error with Ngenius';
			const acquirerDown = !err.response || err.response?.status >= 500;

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
	 * Checks payment status for a given Ngenius transaction.
	 * @param {string} reqId - Request ID for tracking.
	 * @param {object} order - Should include acquirer_transaction_id.
	 * @param {object} credential - Authentication details.
	 * @returns {Promise<object>} - { success, data } or { success: false, message }.
	 */
	async statusCheck(reqId, order, credential = null) {
		try {
			// Generate token first
			const statusTokenResult = await this.generateToken(reqId, credential);
			if (!statusTokenResult?.success || !statusTokenResult?.data?.access_token) {
				return {
					success: false,
					message: statusTokenResult.message || 'Token generation failed for status check.',
					acquirer_down: statusTokenResult.acquirerDown || false,
				};
			}

			const tokenData = statusTokenResult.data;
			// For testing, use hardcoded values. Later use credential object
			const baseUrl = credential?.BASE_URL || credential?.CREATE_URL;
			const outletId = credential?.OUTLET_ID || credential?.OUTLET_REF;

			const response = await axios.get(
				`${baseUrl}/transactions/outlets/${outletId}/orders/${order.acquirer_transaction_id}`,
				{
					headers: {
						Authorization: `Bearer ${tokenData.access_token}`,
					},
					metadata: {
						reqId,
						order,
						name: AcqName.ngenius,
						type: Type.nonseamless,
						steps: Steps.statusCheck,
						evaluateResponse: (responseData) => {
							const payment = responseData._embedded?.payment?.[0];
							const isSuccess =
								payment &&
								['CAPTURED', 'AUTHORISED', 'PURCHASED', 'REVERSED', 'REFUNDED', 'CANCELLED', 'VOID'].includes(
									payment.state
								);
							return {
								customStatusCode: isSuccess ? StepStatus.STATUS_SUCCESS : StepStatus.STATUS_FAIL,
							};
						},
					},
				}
			);
			const statusCheckResp = response.data;

			if (!statusCheckResp._embedded?.payment?.[0]) {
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
						errormsg: 'Ngenius Status Check Failed: Invalid response.',
					},
				};
			}

			const payment = statusCheckResp._embedded.payment[0];

			return {
				success: true,
				data: {
					status_code: payment.state,
					payment_ref: payment.merchantOrderReference,
					payment_id: payment.reference,
					payment_type: payment.paymentMethod?.name || 'UNKNOWN',
					message: 'Ngenius NSL Status Check Successful',
					raw_response: statusCheckResp,
				},
			};
		} catch (error) {
			console.error('Error in Ngenius statusCheck:', error);
			const message = error.response?.data?.message || error.message || 'Unknown error during Ngenius status check';
			const acquirerDown = error.isAxiosError && !error.response;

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
					errormsg: 'Ngenius Status Check Failed',
				},
			};
		}
	}

	/**
	 * Initiates a refund or cancel for a completed Ngenius transaction.
	 * First checks the transaction status to determine available actions,
	 * then performs either cancel or refund based on what's available.
	 * @param {string} reqId - Request ID for tracking.
	 * @param {object} order - Should include acquirer_transaction_id.
	 * @param {object} credential - Authentication details.
	 * @param {number} refundAmount - Amount to refund (in main currency units).
	 * @returns {Promise<object>}
	 */
	async refund(reqId, order, credential = null, refundAmount) { //NOSONAR
		try {
			refundAmount = convertRefundAmount(refundAmount, AcqName.ngenius, Type.nonseamless);

			// Generate token first
			const refundTokenResult = await this.generateToken(reqId, credential);
			if (!refundTokenResult?.success || !refundTokenResult?.data?.access_token) {
				return {
					success: false,
					message: refundTokenResult.message || 'Token generation failed for refund.',
					acquirer_down: refundTokenResult.acquirerDown || false,
					error_code: 401,
					raw_response: refundTokenResult.data || {},
				};
			}

			const tokenData = refundTokenResult.data;
			const baseURL = credential?.BASE_URL || credential?.CREATE_URL; // NOSONAR - duplication is intentional
			const outletId = credential?.OUTLET_ID || credential?.OUTLET_REF;

			// Validate required parameters
			if (!baseURL) { // NOSONAR - duplication is intentional
				return {
					success: false,
					message: 'Base URL not found in credentials for refund operation',
					acquirer_down: false,
					error_code: 'MISSING_BASE_URL',
					status_code: 'REFUND_FAILED',
					raw_response: { credential },
				};
			}

			if (!outletId) {
				return {
					success: false,
					message: 'Outlet ID not found in credentials for refund operation',
					acquirer_down: false,
					error_code: 'MISSING_OUTLET_ID',
					status_code: 'REFUND_FAILED',
					raw_response: { credential },
				};
			}

			// Step 1: Get the current order status to determine available actions
			const statusCheckResponse = await this.statusCheck(reqId, order, credential);

			if (!statusCheckResponse.success) {
				return {
					success: false,
					message: 'Failed to get order status for refund: ' + statusCheckResponse.message,
					acquirer_down: statusCheckResponse.acquirer_down || false,
					error_code: 'STATUS_CHECK_FAILED',
					status_code: 'REFUND_FAILED',
					raw_response: statusCheckResponse,
				};
			}

			const orderStatusCheck = statusCheckResponse.data.raw_response;
			if (!orderStatusCheck._embedded?.payment?.[0]) { // NOSONAR - duplication is intentional
				return {
					success: false,
					message: 'Failed to get order status for refund - invalid response structure',
					acquirer_down: false,
					error_code: 'STATUS_CHECK_FAILED',
					status_code: 'REFUND_FAILED',
					raw_response: orderStatusCheck,
				};
			}

			const payment = orderStatusCheck._embedded.payment[0];
			const paymentLink = payment._links || {};

			// Step 2: Determine action based on available links
			let actionType = null;
			let actionUrl = null;
			let actionPayload = null;
			let httpMethod = 'POST'; //NOSONAR
			if (paymentLink['cnp:cancel'] && refundAmount === payment.amount.value / 100) {
				// Cancel is available - typically for authorized but not captured payments
				// Use PUT method for cancel as per your Postman example
				actionType = 'cancel';
				actionUrl = paymentLink['cnp:cancel'].href;
				httpMethod = 'PUT';
			} else if (payment._embedded?.['cnp:capture']?.[0]?._links?.['cnp:refund']) {
				// Refund is available through capture - for captured/settled payments
				actionType = 'refund';
				actionUrl = payment._embedded['cnp:capture'][0]._links['cnp:refund'].href;
				actionPayload = {
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Math.round(refundAmount * 100), // Convert to smallest currency unit
					},
				};
			} else if (paymentLink['cnp:refund']) {
				// Direct refund link available
				actionType = 'refund';
				actionUrl = paymentLink['cnp:refund'].href;
				actionPayload = {
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Math.round(refundAmount * 100), // Convert to smallest currency unit
					},
				};
			} else if (paymentLink['cnp:partial-refund']) {
				// Partial refund is available
				actionType = 'partial-refund';
				actionUrl = paymentLink['cnp:partial-refund'].href;
				actionPayload = { // NOSONAR - duplication is intentional
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Math.round(refundAmount * 100), // Convert to smallest currency unit
					},
				};
			} else { // NOSONAR - duplication is intentional
				// No refund/cancel actions available
				const availableActions = Object.keys(paymentLink).join(', ');
				const captureActions = payment._embedded?.['cnp:capture']?.[0]?._links
					? Object.keys(payment._embedded['cnp:capture'][0]._links).join(', ')
					: 'none';

				return {
					success: false,
					message: `No refund or cancel actions available. Payment state: ${payment.state}. Available payment actions: ${availableActions}. Available capture actions: ${captureActions}`,
					acquirer_down: false,
					error_code: 'NO_REFUND_ACTION_AVAILABLE',
					status_code: 'REFUND_NOT_ALLOWED',
					raw_response: {
						payment_state: payment.state,
						available_payment_actions: availableActions,
						available_capture_actions: captureActions,
						order_status: orderStatusCheck,
					},
				};
			}

			// Step 3: Execute the appropriate action
			const actionOptions = {
				headers: {
					'Content-Type': 'application/vnd.ni-payment.v2+json',
					Accept: 'application/vnd.ni-payment.v2+json',
					Authorization: `Bearer ${tokenData.access_token}`,
				},
				metadata: {
					reqId,
					order,
					name: AcqName.ngenius,
					type: Type.nonseamless,
					steps: actionType === 'cancel' ? Steps.cancelOrder : Steps.refundOrder,
					evaluateResponse: (responseData) => {
						const isSuccess =
							responseData &&
							(responseData.state === 'REFUNDED' ||
								responseData.state === 'CANCELLED' ||
								responseData.state === 'REVERSED' ||
								responseData.state === 'PARTIALLY_REFUNDED' ||
								responseData.state === 'VOID');
						return {
							customStatusCode: isSuccess ? StepStatus.REFUND_SUCCESS : StepStatus.REFUND_FAILED,
						};
					},
				},
			};

			let actionResponseResult;  // NOSONAR - duplication is intentional
			// Use appropriate HTTP method based on action type
			if (actionPayload) {
				if (httpMethod === 'POST') {
					actionResponseResult = await axios.post(actionUrl, actionPayload, actionOptions);
				} else if (httpMethod === 'PUT') { //NOSONAR
					actionResponseResult = await axios.put(actionUrl, actionPayload, actionOptions);
				}
			} else {
				if (httpMethod === 'PUT') { //NOSONAR
					actionResponseResult = await axios.put(actionUrl, null, actionOptions);
				} else {
					actionResponseResult = await axios.post(actionUrl, null, actionOptions);
				}
			}
			const actionResult = actionResponseResult.data;

			// Step 4: Process the response based on action type and result
			if (actionResult) {
				let status_code;
				let isSuccess = false;
				let message = '';

				// Check if we have a state in the response
				if (actionResult.state) { //NOSONAR
					// Map the response states to our status codes
					switch (actionResult.state) {
						case 'REFUNDED':
							status_code = 'REFUNDED';
							isSuccess = true;
							message = 'Refund successful';
							break;
						case 'CANCELLED':
						case 'VOID':
						case 'REVERSED':
							status_code = 'REFUND_SUCCESS'; // Treat cancel/void/reversed as successful refund
							isSuccess = true;
							message = 'Cancel/Void/Reversed successful';
							break;
						case 'PARTIALLY_REFUNDED': //NOSONAR
							status_code = 'PARTIAL_REFUNDED';
							isSuccess = true;
							message = 'Partial refund successful';
							break;
						case 'PENDING': //NOSONAR
							status_code = 'REFUND_PENDING';
							isSuccess = true;
							message = 'Refund/Cancel pending';
							break;
						case 'FAILED':
							status_code = 'REFUND_FAILED';
							isSuccess = false; //NOSONAR
							message = 'Refund/Cancel failed';
							break;
						default:
							status_code = 'REFUND_PENDING'; // Default to pending for unknown states
							isSuccess = true;
							message = `${actionType} completed with state: ${actionResult.state}`;
							break;
					}
				} else {
					// If no state, check for success indicators
					if (actionResult.reference || actionResult.orderReference) { //NOSONAR
						status_code = 'REFUND_SUCCESS';
						isSuccess = true;
						message = `${actionType.charAt(0).toUpperCase() + actionType.slice(1)} completed successfully`;
					} else {
						status_code = 'REFUND_FAILED';
						isSuccess = false; //NOSONAR
						message = `${actionType} failed - no reference returned`;
					}
				}

				return {
					success: isSuccess,
					status_code: status_code,
					refundid: actionResult.reference || actionResult.orderReference || actionResult._id,
					payment_ref: actionResult.reference || actionResult.orderReference || actionResult._id,
					payment_id: order.trans_id,
					message: message,
					raw_response: actionResult,
					payment_gateway_response: {
						supplier_id: actionResult.reference || actionResult.orderReference || actionResult._id || '',
						sub_supplier_id: '',
						created: actionResult.updateDateTime || new Date().toISOString(),
						action_type: actionType,
						original_state: actionResult.state || 'UNKNOWN',
					},
					action_performed: actionType,
					original_payment_state: payment.state,
					http_method_used: httpMethod,
				};
			} else {
				return {
					success: false,
					message: `${actionType} failed - no response data`,
					acquirer_down: false,
					error_code: `${actionType.toUpperCase()}_FAILED`,
					status_code: 'REFUND_FAILED',
					raw_response: actionResult || {}, //NOSONAR
					action_performed: actionType,
					original_payment_state: payment.state,
					http_method_used: httpMethod,
				};
			}
		} catch (err) {
			console.error('Ngenius refund/cancel error:', err);

			// Enhanced error handling with detailed response data
			const acquirerDown = err.isAxiosError && !err.response;
			let message = 'Unknown Ngenius refund error';
			let errorCode = 'UNKNOWN_ERROR';
			let statusCode = 'REFUND_FAILED';

			if (err.response?.data) {
				console.error('Ngenius API Error Details:', JSON.stringify(err.response.data, null, 2));

				// Parse specific error messages from NGenius API
				if (err.response.data.message) {
					message = err.response.data.message;
				} else if (err.response.data.errors && Array.isArray(err.response.data.errors)) {
					message = err.response.data.errors.map((error) => error.message || error).join(', ');
				} else if (typeof err.response.data === 'string') {
					message = err.response.data;
				}

				errorCode = err.response.data.errorCode || err.response.status;

				// Handle specific error scenarios
				if (err.response.status === 400) {
					message = 'Bad request: ' + message;
				} else if (err.response.status === 401) {
					message = 'Authentication failed during refund';
				} else if (err.response.status === 404) {
					message = 'Transaction not found for refund';
				} else if (err.response.status === 405) {
					message = 'Method not allowed - check HTTP method and endpoint';
				} else if (err.response.status === 409) {
					message = 'Refund conflict - transaction may already be refunded';
				}
			} else if (err.message) {
				message = err.message;

				// Handle specific client-side errors
				if (err.code === 'ERR_INVALID_URL') {
					message = 'Invalid URL configuration for refund operation';
					errorCode = 'INVALID_URL_CONFIG';
				}
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				error_code: errorCode,
				status_code: statusCode,
				raw_response: err.response?.data || {},
			};
		}
	}

	async webhook(webhookData) { // NOSONAR - duplication is intentional
		const acquirerName = 'NGENIUS_NONSEAMLESS';
		try {
			const body = webhookData || {};

			// Handle both old and new webhook formats
			let event, webhookOrder, transaction, orderReference, orderId, amount, transactionId, transactionState;

			// New format (current)
			if (body.eventName && body.order) {
				event = body.eventName;
				webhookOrder = body.order;

				// Extract order details from new format
				orderReference = webhookOrder.reference;
				orderId = webhookOrder._id;
				amount = webhookOrder.amount;

				// Extract transaction details from embedded payment
				const payment = webhookOrder._embedded?.payment?.[0];
				if (payment) {
					transactionId = payment.reference;
					transactionState = payment.state;
				}
			}
			// Old format (fallback)
			else if (body.event && body.order) {
				event = body.event;
				webhookOrder = body.order;
				transaction = body.transaction;

				// Extract order details from old format
				orderReference = webhookOrder.reference;
				orderId = webhookOrder.id;
				amount = webhookOrder.amount;

				// Extract transaction details
				transactionId = transaction?.id;
				transactionState = transaction?.state;
			} else {
				console.error('Invalid NGenius webhook data structure:', body);
				return {
					success: false,
					message: 'Invalid webhook data structure - missing event/eventName or order',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			if (!event || !webhookOrder) {
				console.error('Invalid NGenius webhook data structure:', body);
				return {
					success: false,
					message: 'Invalid webhook data structure - missing event or order',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			// Map NGenius event names to internal status codes
			// NOSONAR - duplication is intentional
			let statusCode;
			// NOSONAR: Duplicate code is intentional; two flows must stay identical for compliance.
			switch (event.toUpperCase()) { // NOSONAR: Duplicate code is intentional; two flows must stay identical for compliance.
				case 'CAPTURED':
				case 'PURCHASED':
				case 'PAYMENT.CAPTURED':
				case 'PAYMENT.PURCHASED':
					statusCode = 'CAPTURED';
					break;

				case 'AUTHORIZED':
				case 'AUTHORISED':
				case 'PAYMENT.AUTHORIZED':
				case 'PAYMENT.AUTHORISED':
					statusCode = 'AUTHORIZED';
					break;

				case 'STARTED':
				case 'PROCESSING':
				case 'PENDING':
				case 'PAYMENT.STARTED':
				case 'PAYMENT.PROCESSING':
					statusCode = 'PENDING';
					break;

				case 'FAILED':
				case 'DECLINED':
				case 'EXPIRED':
				case 'PAYMENT.FAILED':
				case 'PAYMENT.DECLINED':
				case 'PAYMENT.EXPIRED':
					statusCode = 'FAIL';
					break;

				case 'CANCELLED':
				case 'CANCELED':
				case 'VOIDED':
				case 'PAYMENT.CANCELLED':
				case 'PAYMENT.CANCELED':
				case 'PAYMENT.VOIDED':
					statusCode = 'CANCELLED';
					break;

				case 'REFUNDED':
				case 'REVERSED':
				case 'PAYMENT.REFUNDED':
				case 'PAYMENT.REVERSED':
					statusCode = 'REFUNDED';
					break;

				case 'PARTIALLY_REFUNDED':
				case 'PAYMENT.PARTIALLY_REFUNDED':
					statusCode = 'PARTIAL_REFUNDED';
					break;

				case 'REFUND_CREATED':
				case 'REFUND_PROCESSED':
				case 'REFUND.CREATED':
				case 'REFUND.PROCESSED':
					statusCode = 'REFUNDED';
					break;

				case 'REFUND_FAILED':
				case 'REFUND.FAILED':
					statusCode = 'REFUND_FAILED';
					break;

				default:
					// Fallback to transaction state mapping if event is not recognized
					if (transactionState) {// NOSONAR - duplication is intentional
						switch (transactionState.toUpperCase()) {
							case 'PURCHASED':
							case 'CAPTURED':
								statusCode = 'CAPTURED';
								break;
							case 'AUTHORISED':
							case 'AUTHORIZED':
								statusCode = 'AUTHORIZED';
								break;
							case 'STARTED':
							case 'PROCESSING':
							case 'PENDING':
								statusCode = 'PENDING';
								break;
							case 'FAILED':
							case 'DECLINED':
							case 'EXPIRED':
								statusCode = 'FAIL';
								break;
							case 'CANCELLED':
							case 'CANCELED':
							case 'VOIDED':
								statusCode = 'CANCELLED';
								break;
							case 'REFUNDED':
							case 'REVERSED':
								statusCode = 'REFUNDED';
								break;
							case 'PARTIALLY_REFUNDED':
								statusCode = 'PARTIAL_REFUNDED';
								break;
							default:
								console.warn(`Unknown NGenius transaction state: ${transactionState} for event: ${event}`);
								statusCode = 'PENDING'; // Default to pending for unknown states
						}
					} else {
						console.warn(`Unknown NGenius event: ${event} with no transaction state`);
						statusCode = 'PENDING'; // Default to pending
					}
			}

			// Enhanced order search strategies
			let order = null;

			// Strategy 1: Search by acquirer_transaction_id (order.reference from webhook)
			if (orderReference) {
				order = await Order.findOne({
					acquirer_transaction_id: orderReference,
				});
			}

			// Strategy 2: Search by trans_id using merchantOrderReference (most reliable)
			if (!order && webhookOrder.merchantOrderReference) {
				order = await Order.findOne({
					trans_id: webhookOrder.merchantOrderReference,
				});
			}

			// Strategy 3: Search by trans_id (transaction.id from webhook)
			if (!order && transactionId) {
				order = await Order.findOne({
					trans_id: transactionId,
				});
			}

			// Strategy 4: Search by payment_gateway_response.supplier_id
			if (!order && (orderReference || transactionId || orderId)) {
				const searchIds = [orderReference, transactionId, orderId].filter(Boolean);
				order = await Order.findOne(
					{
						$or: searchIds.map((id) => ({ 'payment_gateway_response.supplier_id': id })),
					},
					null,
					{ strictQuery: false }
				);
			}

			if (!order) {
				console.error('NGenius webhook: Order not found');
				console.error('Searched for:', {
					acquirer_transaction_id: orderReference,
					trans_id: transactionId,
					merchant_order_reference: webhookOrder.merchantOrderReference,
					supplier_ids: [orderReference, transactionId, orderId],
				});
				return {
					success: false,
					message: `Order not found for reference ${orderReference}, transaction ID ${transactionId}, merchant order reference ${webhookOrder.merchantOrderReference}, or order ID ${orderId}`,
					error: 'Order not found',
					raw_response: webhookData,
					acqName: acquirerName,
					search_attempted: {
						acquirer_transaction_id: orderReference,
						trans_id: transactionId,
						merchant_order_reference: webhookOrder.merchantOrderReference,
						order_id: orderId,
					},
				};
			}

			// Update the order status
			const updateData = {
				status: statusCode,
			};

			// Update acquirer_transaction_id if it's different (useful for tracking)
			if (orderReference && order.acquirer_transaction_id !== orderReference) {
				updateData.acquirer_transaction_id = orderReference;
			}

			const updatedOrder = await Order.findOneAndUpdate({ _id: order._id }, updateData, { new: true, lean: true });

			return {
				success: true,
				order: updatedOrder,
				status_code: statusCode,
				amount: amount?.value || order.amount || '',
				transaction_id: updatedOrder.trans_id,
				pay_id: transactionId || orderReference || orderId || '',
				req_body: body,
				acqName: acquirerName,
				message: 'NGenius webhook processed successfully',
				webhook_event: event,
				event: event,
				transaction_state: transactionState,
				updated_fields: Object.keys(updateData),
			};
		} catch (error) {
			console.error('Error processing NGenius webhook:', error);
			return {
				success: false,
				message: error.message || 'Error processing NGenius webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
				stack: error.stack,
			};
		}
	}
}

module.exports = { NgeniusNonSeamlessClient };
