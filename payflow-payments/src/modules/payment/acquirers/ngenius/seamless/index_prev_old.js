const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const OrderLogs = require('../../../../../database/models/orderLogs.js'); // Adjusted path assuming standard Node resolution
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { extraLogger } = require('../../../../../shared/utils/logger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class NgeniusSeamlessClient extends IAcquirerClient {
	/**
	 * Capture a previously authorized transaction (NGenius)
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order - Order object (should include acquirer_transaction_id)
	 * @param {object} credential - Authentication details
	 * @param {string} paymentId - Payment reference to capture
	 * @param {object} amountObj - { currencyCode: string, value: number }
	 * @returns {Promise<object>} - Capture API response
	 */
	async captureTransaction(reqId, order, credential, paymentId, amountObj) {
		try {
			const baseUrl = credential?.CREATE_URL || credential?.BASE_URL;
			const outletId = credential?.OUTLET_REF || credential?.OUTLET_ID;
			const orderId = order.acquirer_transaction_id;
			if (!baseUrl || !outletId || !orderId || !paymentId) {
				return {
					success: false,
					message: 'Missing required parameters for capture transaction',
					acquirer_down: false,
				};
			}

			// Generate token
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed for capture transaction.',
					acquirer_down: tokenResult.acquirerDown || false,
				};
			}
			const tokenData = tokenResult.data;

			const captureUrl = `${baseUrl}/transactions/outlets/${outletId}/orders/${orderId}/payments/${paymentId}/captures`;
			const payload = { amount: amountObj };

			const resp = await axios.post(captureUrl, payload, {
				headers: {
					Authorization: `Bearer ${tokenData.access_token}`,
					'Content-Type': 'application/vnd.ni-payment.v2+json',
					Accept: 'application/vnd.ni-payment.v2+json',
				},
			});
			return {
				success: true,
				data: resp.data,
				message: 'Capture transaction successful',
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('Error in NGenius captureTransaction:', err);
			return {
				success: false,
				message: err.response?.data?.message || err.message || 'Capture transaction failed',
				acquirer_down: err.isAxiosError && !err.response,
				raw_response: err.response?.data || {},
			};
		}
	}
	constructor() {
		super();
	}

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
			await extraLogger(
				reqId,
				{ tokenUrl: credential?.TOKEN_URL },
				{
					url: tokenUrl,
					data: {
						realmName: realm,
					},
					headers: {
						'Content-Type': 'application/vnd.ni-identity.v1+json',
						Accept: 'application/vnd.ni-identity.v1+json',
						Authorization: `Basic ${apiKey}`,
					},
				},
				`ACQUIRER_${AcqName.ngenius.toUpperCase()}_${Type.seamless.toUpperCase()}_GenerateToken_Req`
			);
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
						order: { trans_id: reqId },
						name: AcqName.ngenius,
						type: Type.seamless,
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
		} catch (err) {
			console.error('Error in Ngenius SL generateToken:', err);
			let message;
			let acquirerDown = false;
			let errorData = null;

			if (err.isAxiosError) {
				if (err.response) {
					message = `Token generation failed: ${err.response.data?.message || JSON.stringify(err.response.data)}`;
					errorData = err.response.data;
				} else {
					message = 'Token generation failed: no response from Ngenius SL';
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

	/**
	 * Creates a one-stage payment (PURCHASE action) - Direct card payment
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} orderData - Contains payment details
	 * @param {object} credential - Authentication details
	 * @returns {Promise<object>}
	 */
	async createOrderOneStage(reqId, orderData, credential = null) {
		try {
			// Generate token first
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed for payment creation.',
					acquirer_down: tokenResult.acquirerDown || false,
				};
			}

			const tokenData = tokenResult.data;
			const baseUrl = credential?.BASE_URL || credential?.CREATE_URL;
			const outletId = credential?.OUTLET_ID || credential?.OUTLET_REF;

			// Validate required parameters
			if (!baseUrl) {
				return {
					success: false,
					message: 'Base URL not found in credentials for payment creation',
					acquirer_down: false,
				};
			}

			if (!outletId) {
				return {
					success: false,
					message: 'Outlet ID not found in credentials for payment creation',
					acquirer_down: false,
				};
			}

			// Prepare the payment payload
			const paymentPayload = {
				order: {
					action: orderData.acq_action_mode || 'PURCHASE', // One-stage payment
					amount: {
						currencyCode: orderData.curr_code.toUpperCase(),
						value: Number(orderData.amount), // Convert to smallest currency unit (fils/cents)
					},
				},
				payment: {
					pan: orderData.card_number,
					expiry: orderData.expiry_date, // Format: "YYYY-MM"
					cvv: orderData.cvv,
					cardholderName: orderData.cardholder_name || orderData.first_name + ' ' + orderData.last_name,
				},
				language: 'en',
				merchantOrderReference: orderData.trans_id,
				merchantAttributes: {
					skip3DS: orderData.skip_3ds || false,
					skipConfirmationPage: true,
					cancelUrl: orderData.cancel_url || `${appUrl}/payment/cancel`,
					redirectUrl: orderData.success_url || `${appUrl}/payment/success`,
					cancelText: 'continue',
					paymentAttempts: 3,
				},
				emailAddress: orderData.email || orderData.user_email,
				billingAddress: {
					firstname: orderData.first_name || 'Customer',
					lastname: orderData.last_name || 'User',
					countryCode: orderData.country_code || 'AE',
					address1: orderData.address || orderData.billing_address || 'AE',
					city: orderData.city || orderData.billing_city || 'Dubai',
				},
			};

			const response = await axios.post(`${baseUrl}/transactions/outlets/${outletId}/payment/card`, paymentPayload, {
				headers: {
					'Content-Type': 'application/vnd.ni-payment.v2+json',
					Accept: 'application/vnd.ni-payment.v2+json',
					Authorization: `Bearer ${tokenData.access_token}`,
				},
				metadata: {
					reqId,
					order: orderData,
					name: AcqName.ngenius,
					type: Type.seamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const payment = responseData._embedded?.payment?.[0];
						let customStatusCode;

						if (responseData._links?.['cnp:3ds'] || responseData._links?.['cnp:3ds2-authentication']) {
							// 3DS challenge required
							customStatusCode = StepStatus.PAYMENT_PENDING;
						} else if (payment && ['CAPTURED', 'AUTHORISED', 'PURCHASED'].includes(payment.state)) {
							// Direct payment success
							customStatusCode = StepStatus.PAYMENT_SUCCESS;
						} else if (payment && ['FAILED', 'DECLINED', 'EXPIRED'].includes(payment.state)) {
							// Direct payment failure
							customStatusCode = StepStatus.PAYMENT_FAIL;
						} else {
							// Pending or unknown state
							customStatusCode = StepStatus.PAYMENT_PENDING;
						}

						return { customStatusCode };
					},
				},
			});

			// Return the raw response as-is
			return {
				success: true,
				data: response.data,
				raw_response: response.data,
			};
		} catch (err) {
			console.error('Error in NGenius SL createOrderOneStage:', err);

			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: err.response?.data?.message || 'NGenius payment failed',
				},
			};
		}
	}

	/**
	 * Standard createOrder function - handles both one-stage and two-stage payments
	 * Based on additional_info.action_key: "AUTH" for two-stage, otherwise one-stage
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order - The order document (MongoDB)
	 * @param {object} merchantInfo - Merchant details
	 * @param {object} credential - Authentication details
	 * @returns {Promise<object>} - Standard payment response
	 */
	async createOrder(reqId, order, merchantInfo, credential = null) {
		try {
			// Check if this is a two-stage payment request
			const actionKey = order.additional_info?.acq_action_stage;
			const isTwoStage = actionKey === '2';

			//expiry_date: '29-02',require 2024-02

			const [expMonth, expYear] = order.payment_method_details.card_details.exp_date
				.split('/')
				.map((part) => part.trim());
			order.payment_method_details.card_details.exp_date = `20${expYear}-${expMonth.padStart(2, '0')}`;

			// Prepare order data in the format expected by our existing functions
			const orderData = {
				_id: order._id,
				trans_id: order.trans_id,
				curr_code: order.curr_code,
				amount: Number(order.amount), // Convert back to major currency unit
				card_number: order.payment_method_details.card_details.card_number,
				expiry_date: order.payment_method_details.card_details.exp_date, // Format: "YYYY-MM"
				cvv: order.payment_method_details.card_details.card_cvv,
				cardholder_name: order.payment_method_details.card_details.card_holder_name,
				first_name: order.customer_first_name,
				last_name: order.customer_last_name,
				email: order.customer_email,
				user_email: order.customer_email,
				country_code: order.country_code || 'AE',
				address: order.billing_address || order.address,
				billing_address: order.billing_address,
				billing_city: order.billing_city,
				city: order.billing_city || 'Dubai',
				cancel_url: order.pg_cancel_url || `${appUrl}/payment/cancel`,
				success_url: order.success_url || `${appUrl}/payment/success`,
				acq_action_stage: order.additional_info?.acq_action_stage || '1',
				acq_action_mode: order.additional_info?.acq_action_mode || 'PURCHASE',
				skip_3ds: order.additional_info?.skip3DS || false,
			};

			let result;

			if (isTwoStage) {
				// Use two-stage payment (AUTH then CAPTURE)
				result = await this.createOrderTwoStage(reqId, orderData, credential);
			} else {
				// Use one-stage payment (PURCHASE)
				result = await this.createOrderOneStage(reqId, orderData, credential);
			}

			if (!result.success) {
				return {
					success: false,
					message: result.message || 'Payment creation failed',
					acquirer_down: result.acquirer_down || false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: result.message || 'NGenius SL Payment Creation Failed',
					},
				};
			}

			// Update order with acquirer transaction ID if available
			const acquirerTransactionId = result.data?.orderReference || '';
			const paymentId = result.data?.reference || '';
			if (acquirerTransactionId) {
				await Order.updateOne(
					{ _id: order._id },
					{ acquirer_transaction_id: acquirerTransactionId, temp_order_id: paymentId }
				);
			}

			if (
				result?.data?.state === 'PURCHASED' ||
				result?.data?.state === 'CAPTURED' ||
				result?.data?.state === 'AUTHORISED'
			) {
				if (result?.data?.state === 'AUTHORISED') {
					order.acquirer_transaction_id = acquirerTransactionId;
					await this.captureTransaction(reqId, order, credential, paymentId, {
						currencyCode: order.curr_code.toUpperCase(),
						value: Number(order.amount),
					});
				}

				return {
					success: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'success',
						type: 'REDIRECT',
						action_url: order.success_url || `${appUrl}/payment/success`,
						form_fields: {},
						method: 'GET',
					},
					acquirer_type: AcqName.ngenius + '_' + Type.seamless,
					acquirer_transaction_id: acquirerTransactionId,
					status: result?.data?.state,
				};
			}

			// Check if 3DS challenge is required
			const response = result.data || result.raw_response;
			const has3DS = response?._links?.['cnp:3ds2-authentication'] || response?._links?.['cnp:3ds'];
			const paymentState = response?.state;

			if (has3DS) {
				// 3DS challenge required - return form for 3DS authentication
				const threeDsUrl = response._links['cnp:3ds2-authentication']?.href || response._links['cnp:3ds']?.href;

				// Call the 3DS authentication API
				const browserInfo = {
					notificationURL: `${appUrl}/core/payment/response/${order._id}`,
					browserAcceptHeader: 'application/json',
					browserJavaEnabled: true,
					browserLanguage: 'en',
					browserTZ: '0',
					browserUserAgent: order.userAgent || 'Mozilla/5.0 (compatible; PayFlow/1.0)',
					browserColorDepth: '30',
					browserScreenHeight: '1055',
					browserScreenWidth: '1680',
					browserJavascriptEnabled: true,
					browserIP: order.ipAddress || '192.168.1.1',
					challengeWindowSize: '05',
				};

				const threeDsResult = await this.send3dsChallenge(reqId, orderData, threeDsUrl, browserInfo, credential);

				if (!threeDsResult.success) {
					return {
						success: false,
						message: threeDsResult.message || '3DS authentication request failed',
						acquirer_down: threeDsResult.acquirer_down || false,
						render_type: viewTypes.RENDER,
						render_data: {
							view_name: 'error',
							action_url: '',
							form_fields: {},
							method: 'GET',
							errormsg: threeDsResult.message || '3DS authentication failed',
						},
					};
				}

				// Check if challenge is required (EMV 3DS)
				const threeDsResponse = threeDsResult.data;
				const base64EncodedCReq = threeDsResponse?.['3ds2']?.base64EncodedCReq;
				const acsUrl = threeDsResponse?.['3ds2']?.acsURL;

				if (
					threeDsResult.data?.state === 'PURCHASED' ||
					threeDsResult.data?.state === 'CAPTURED' ||
					threeDsResult.data?.state === 'AUTHORISED'
				) {
					if (threeDsResult.data?.state === 'AUTHORISED') {
						order.acquirer_transaction_id = acquirerTransactionId;
						await this.captureTransaction(reqId, order, credential, paymentId, {
							currencyCode: order.curr_code.toUpperCase(),
							value: Number(order.amount),
						});
					}
					return {
						success: true,
						render_type: viewTypes.REDIRECT,
						render_data: {
							view_name: 'success',
							type: 'REDIRECT',
							action_url: order.success_url || `${appUrl}/payment/success`,
							form_fields: {},
							method: 'GET',
						},
						acquirer_type: AcqName.ngenius + '_' + Type.seamless,
						acquirer_transaction_id: acquirerTransactionId,
						status: result?.data?.state,
					};
				}

				//handle error for below
				if (!base64EncodedCReq || !acsUrl) {
					//payment  if returns purchased then success url

					return {
						success: false,
						message: '3DS authentication response missing required fields',
						acquirer_down: false,
						render_type: viewTypes.RENDER,
						render_data: {
							view_name: 'error',
							action_url: '',
							form_fields: {},
							method: 'GET',
							errormsg: '3DS authentication failed - incomplete response',
						},
					};
				}

				// EMV 3DS challenge required

				if (base64EncodedCReq && acsUrl) {
					// EMV 3DS challenge required - redirect to ACS

					// Call EMV 3DS Challenge API to submit challenge request to ACS
					const emvChallengeResult = await this.EMV3dsChallenge(reqId, orderData, acsUrl, base64EncodedCReq);

					if (!emvChallengeResult.success) {
						return {
							success: false,
							message: emvChallengeResult.message || 'EMV 3DS challenge request failed',
							acquirer_down: emvChallengeResult.acquirer_down || false,
							render_type: viewTypes.RENDER,
							render_data: {
								view_name: 'error',
								action_url: '',
								form_fields: {},
								method: 'GET',
								errormsg: emvChallengeResult.message || 'EMV 3DS challenge failed',
							},
						};
					}

					return {
						success: true,
						render_type: viewTypes.RENDER,
						type: 'POST_FORM_3DS',
						action_url: emvChallengeResult.data || '',
						form: emvChallengeResult.data || '',
						method: 'post',
					};
				}
			} else {
				// Payment failed
				return {
					success: false,
					message: 'Order Creation Failed NGenius SL',
					acquirer_down: false,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'failure',
						type: 'REDIRECT',
						action_url: order.fail_url || `${appUrl}/payment/failure`,
						form_fields: {},
						method: 'GET',
					},
					acquirer_type: AcqName.ngenius + '_' + Type.seamless,
					acquirer_transaction_id: acquirerTransactionId,
					payment_stage: isTwoStage ? 'two_stage' : 'one_stage',
					requires_3ds: false,
					payment_status: paymentState,
					error_code: response.error || 'PAYMENT_FAILED',
					raw_response: response,
				};
			}
		} catch (err) {
			console.error('Error in NGenius SL createOrder:', err);
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: err.response?.data?.message || 'NGenius payment failed',
				},
			};
		}
	}

	/**
	 * Creates a two-stage payment (AUTH action) - Authorization first, then capture separately
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} orderData - Contains payment details
	 * @param {object} credential - Authentication details
	 * @returns {Promise<object>}
	 */
	async createOrderTwoStage(reqId, orderData, credential = null) {
		try {
			// Generate token first
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed for two-stage payment creation.',
					acquirer_down: tokenResult.acquirerDown || false,
				};
			}

			const tokenData = tokenResult.data;
			const baseUrl = credential?.BASE_URL || credential?.CREATE_URL;
			const outletId = credential?.OUTLET_ID || credential?.OUTLET_REF;

			// Validate required parameters
			if (!baseUrl) {
				return {
					success: false,
					message: 'Base URL not found in credentials for two-stage payment creation',
					acquirer_down: false,
				};
			}

			if (!outletId) {
				return {
					success: false,
					message: 'Outlet ID not found in credentials for two-stage payment creation',
					acquirer_down: false,
				};
			}

			// Step 1: Create an order with AUTH action
			const orderPayload = {
				action: orderData.acq_action_mode || 'PURCHASE', // Two-stage payment - authorization only
				amount: {
					currencyCode: orderData.curr_code.toUpperCase(),
					value: Number(orderData.amount), // Convert to smallest currency unit (fils/cents)
				},
			};

			const orderResponse = await axios.post(`${baseUrl}/transactions/outlets/${outletId}/orders`, orderPayload, {
				headers: {
					'Content-Type': 'application/vnd.ni-payment.v2+json',
					Accept: 'application/vnd.ni-payment.v2+json',
					Authorization: `Bearer ${tokenData.access_token}`,
				},
				metadata: {
					reqId,
					order: orderData,
					name: AcqName.ngenius,
					type: Type.seamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const hasPayment = responseData._embedded?.payment?.[0];
						return {
							customStatusCode: hasPayment ? StepStatus.ORDER_CREATED : StepStatus.ORDER_CREATION_FAILED,
						};
					},
				},
			});

			const orderResult = orderResponse.data;

			// Extract payment reference and order reference for Step 2
			const paymentRef = orderResult._embedded?.payment?.[0]?.reference;
			const orderRef = orderResult.reference;

			if (!paymentRef || !orderRef) {
				return {
					success: false,
					message: 'Order created but missing payment or order reference',
					acquirer_down: false,
					error_code: 'MISSING_REFERENCES',
					raw_response: orderResult,
				};
			}

			// Step 2: Submit payment card information
			const cardPayload = {
				pan: orderData.card_number,
				expiry: orderData.expiry_date, // Format: "YYYY-MM"
				cvv: orderData.cvv,
				cardholderName: orderData.cardholder_name || orderData.first_name + ' ' + orderData.last_name,
			};

			const cardResponse = await axios.put(
				`${baseUrl}/transactions/outlets/${outletId}/orders/${orderRef}/payments/${paymentRef}/card`,
				cardPayload,
				{
					headers: {
						'Content-Type': 'application/vnd.ni-payment.v2+json',
						Accept: 'application/vnd.ni-payment.v2+json',
						Authorization: `Bearer ${tokenData.access_token}`,
					},
					metadata: {
						reqId,
						order: orderData,
						name: AcqName.ngenius,
						type: Type.seamless,
						steps: Steps.submitCard,
						evaluateResponse: (responseData) => {
							const payment = responseData._embedded?.payment?.[0];
							let customStatusCode;

							if (responseData._links?.['cnp:3ds'] || responseData._links?.['cnp:3ds2-authentication']) {
								// 3DS challenge required
								customStatusCode = StepStatus.PAYMENT_PENDING;
							} else if (payment && ['AUTHORISED', 'AUTHORIZED'].includes(payment.state)) {
								// Authorization successful
								customStatusCode = StepStatus.PAYMENT_SUCCESS;
							} else if (payment && ['FAILED', 'DECLINED', 'EXPIRED'].includes(payment.state)) {
								// Authorization failed
								customStatusCode = StepStatus.PAYMENT_FAIL;
							} else {
								// Pending or unknown state
								customStatusCode = StepStatus.PAYMENT_PENDING;
							}

							return { customStatusCode };
						},
					},
				}
			);

			// Return the raw response as-is (from card submission step)
			return {
				success: true,
				data: cardResponse.data,
				raw_response: cardResponse.data,
				order_reference: orderRef,
				payment_reference: paymentRef,
				order_creation_response: orderResult,
			};
		} catch (err) {
			console.error('Error in NGenius SL createOrderTwoStage:', err);

			return {
				success: false,
				message: err.response?.data?.message || err.message || 'Two-stage payment creation failed',
				acquirer_down: err.isAxiosError && !err.response,
				error_code: err.response?.status || 'UNKNOWN_ERROR',
				raw_response: err.response?.data || {},
			};
		}
	}

	/**
	 * Send 3DS challenge authentication request
	 * @param {string} reqId - Request ID for tracking
	 * @param {string} threeDsAuthUrl - 3DS authentication URL from createOrderOneStage response
	 * @param {object} browserInfo - Browser information for 3DS
	 * @param {object} credential - Authentication details
	 * @returns {Promise<object>}
	 */
	async send3dsChallenge(reqId, orderData, threeDsAuthUrl, browserInfo = {}, credential = null) {
		try {
			// Generate token first
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed for 3DS challenge.',
					acquirer_down: tokenResult.acquirerDown || false,
				};
			}

			const tokenData = tokenResult.data;

			// Validate required parameter
			if (!threeDsAuthUrl) {
				return {
					success: false,
					message: '3DS authentication URL is required',
					acquirer_down: false,
				};
			}

			// Prepare the 3DS challenge payload with browser info
			const challengePayload = {
				deviceChannel: 'BRW',
				threeDSCompInd: 'Y',
				notificationURL: browserInfo.notificationURL || `${appUrl}/payment/3dsresponse/${reqId}`,
				browserInfo: {
					browserAcceptHeader: browserInfo.browserAcceptHeader,
					browserJavaEnabled: browserInfo.browserJavaEnabled !== undefined ? browserInfo.browserJavaEnabled : true,
					browserLanguage: browserInfo.browserLanguage,
					browserTZ: browserInfo.browserTZ,
					browserUserAgent: browserInfo.browserUserAgent,
					browserColorDepth: browserInfo.browserColorDepth,
					browserScreenHeight: browserInfo.browserScreenHeight,
					browserScreenWidth: browserInfo.browserScreenWidth,
					browserJavascriptEnabled:
						browserInfo.browserJavascriptEnabled !== undefined ? browserInfo.browserJavascriptEnabled : true,
					browserIP: browserInfo.browserIP,
					challengeWindowSize: browserInfo.challengeWindowSize,
				},
			};

			const response = await axios.post(threeDsAuthUrl, challengePayload, {
				headers: {
					'Content-Type': 'application/vnd.ni-payment.v2+json',
					Accept: 'application/vnd.ni-payment.v2+json',
					Authorization: `Bearer ${tokenData.access_token}`,
				},
				metadata: {
					reqId,
					order: orderData,
					name: AcqName.ngenius,
					type: Type.seamless,
					steps: Steps.send3ds,
					evaluateResponse: (responseData) => {
						const hasChallenge = responseData['3ds2']?.base64EncodedCReq;
						return {
							customStatusCode: hasChallenge ? StepStatus.THREEDS_CHALLENGE_REQUIRED : StepStatus.THREEDS_SUCCESS,
						};
					},
				},
			});

			// Return the raw response as-is
			return {
				success: true,
				data: response.data,
				raw_response: response.data,
			};
		} catch (err) {
			console.error('Error in NGenius SL send3dsChallenge:', err);

			return {
				success: false,
				message: err.response?.data?.message || err.message || '3DS challenge request failed',
				acquirer_down: err.isAxiosError && !err.response,
				error_code: err.response?.status || 'UNKNOWN_ERROR',
				raw_response: err.response?.data || {},
			};
		}
	}

	/**
	 * EMV 3DS Challenge - Submit challenge request to ACS
	 * @param {string} reqId - Request ID for tracking
	 * @param {string} acsUrl - ACS URL from 3DS authentication response
	 * @param {string} base64EncodedCReq - Base64 encoded challenge request
	 * @param {string} challengeNotificationUrl - Notification URL for challenge completion
	 * @returns {Promise<object>}
	 */
	async EMV3dsChallenge(reqId, orderData, acsUrl, base64EncodedCReq) {
		try {
			// Validate required parameters
			if (!acsUrl) {
				return {
					success: false,
					message: 'ACS URL is required for EMV 3DS challenge',
					acquirer_down: false,
				};
			}

			if (!base64EncodedCReq) {
				return {
					success: false,
					message: 'Base64 encoded challenge request (CReq) is required',
					acquirer_down: false,
				};
			}

			// Prepare the challenge payload
			const challengePayload = new URLSearchParams();
			challengePayload.append('creq', base64EncodedCReq);

			// Use the payment response route as notification URL
			let finalAcsUrl = acsUrl;
			//const notificationUrl = challengeNotificationUrl || `${appUrl}/core/payment/response/${reqId}`;

			// if (notificationUrl) {
			// 	const urlObj = new URL(acsUrl);
			// 	urlObj.searchParams.set('challengeNotificationUrl', notificationUrl);
			// 	finalAcsUrl = urlObj.toString();
			// }

			const response = await axios.post(finalAcsUrl, challengePayload, {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				metadata: {
					reqId,
					order: orderData,
					name: AcqName.ngenius,
					type: Type.seamless,
					steps: Steps.emv3dsChallenge,
					evaluateResponse: (responseData) => {
						// EMV 3DS challenge typically returns HTML or redirect response
						const isSuccess = responseData && typeof responseData === 'string';
						return {
							customStatusCode: isSuccess ? StepStatus.THREEDS_CHALLENGE_SUCCESS : StepStatus.THREEDS_CHALLENGE_FAILED,
						};
					},
				},
			});
			// Return the raw response as-is

			const logEntry = new OrderLogs({
				orderid: orderData._id,
				title: 'HTML Response from NGenius EMV 3DS Challenge',
				rawdata: response.data,
			});
			await logEntry.save();

			return {
				success: true,
				data: response.data,
				raw_response: response.data,
				response_type: typeof response.data === 'string' ? 'html' : 'json',
			};
		} catch (err) {
			console.error('Error in NGenius SL EMV3dsChallenge:', err);

			return {
				success: false,
				message: err.response?.data?.message || err.message || 'EMV 3DS challenge failed',
				acquirer_down: err.isAxiosError && !err.response,
				error_code: err.response?.status || 'UNKNOWN_ERROR',
				raw_response: err.response?.data || {},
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
	async statusCheck(reqId, order, credential = null, args = {}) {
		try {
			const baseUrl = credential?.CREATE_URL || credential?.BASE_URL;
			const outletId = credential?.OUTLET_REF || credential?.OUTLET_ID;
			const orderId = order.acquirer_transaction_id; // Should be the order reference
			const paymentId = order.temp_order_id || ''; // You may need to pass this in args

			let cres = args.body?.cres || args.body?.PaRes || null;

			// Generate token first
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed for 3DS challenge-response.',
					acquirer_down: tokenResult.acquirerDown || false,
				};
			}
			const tokenData = tokenResult.data;

			// If cres is present, call the NGenius 3DS challenge-response API
			if (cres) {
				const challengeUrl = `${baseUrl}/transactions/outlets/${outletId}/orders/${orderId}/payments/${paymentId}/card/3ds2/challenge-response`;

				try {
					const resp = await axios.post(
						challengeUrl,
						{ base64EncodedCRes: cres },
						{
							headers: {
								Authorization: `Bearer ${tokenData.access_token}`,
								'Content-Type': 'application/vnd.ni-payment.v2+json',
							},
						}
					);
					const actionKey = order.additional_info?.acq_action_stage;
					const isTwoStage = actionKey === '2';

					if (resp.data?.state == 'AUTHORISED' && isTwoStage) {
						// Call capture API for two-stage payments after successful 3DS authentication
						// The payment data is directly in resp.data, not in _embedded.payment

						const captureAmount = {
							currencyCode: order.curr_code.toUpperCase(),
							value: Number(order.amount), // Order amount is already in minor units (fils/cents)
						};

						const captureResult = await this.captureTransaction(reqId, order, credential, paymentId, captureAmount);

						if (!captureResult.success) {
							console.error('NGenius SL capture failed:', captureResult.message);
							// Continue with the original response even if capture fails
							// The merchant can manually capture later if needed
						} else {
							// Update the response data with capture information
							if (captureResult.data) {
								resp.data.capture_result = captureResult.data;
								resp.data.capture_status = 'CAPTURED';
							}
						}
					}
				} catch (err) {
					console.error('Error in NGenius 3DS challenge-response:', err);
					return {
						success: false,
						message: err.response?.data?.message || err.message || '3DS challenge-response failed',
						acquirer_down: err.isAxiosError && !err.response,
						raw_response: err.response?.data || {},
					};
				}
			}

			const response = await axios.get(`${baseUrl}/transactions/outlets/${outletId}/orders/${orderId}`, {
				headers: {
					Authorization: `Bearer ${tokenData.access_token}`,
				},
				metadata: {
					reqId,
					order,
					name: AcqName.ngenius,
					type: Type.seamless,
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
			});

			const statusResp = response.data;

			if (!statusResp._embedded?.payment?.[0]) {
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
						errormsg: 'Ngenius SL Status Check Failed: Invalid response.',
					},
				};
			}

			const payment = statusResp._embedded.payment[0];

			return {
				success: true,
				data: {
					status_code: payment.state,
					payment_ref: payment.merchantOrderReference,
					payment_id: payment.reference,
					payment_type: payment.paymentMethod.name,
					message: 'Ngenius SL Status Check Successful',
					raw_response: statusResp,
				},
			};
		} catch (err) {
			console.error('Error in Ngenius SL statusCheck:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error during Ngenius SL status check';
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
					errormsg: 'Ngenius SL Status Check Failed',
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
	async refund(reqId, order, credential = null, refundAmount) {
		try {
			refundAmount = convertRefundAmount(refundAmount, AcqName.ngenius, Type.seamless);
			// Generate token first
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed for refund.',
					acquirer_down: tokenResult.acquirerDown || false,
					error_code: 401,
					raw_response: tokenResult.data || {},
				};
			}

			const tokenData = tokenResult.data;
			const baseUrl = credential?.BASE_URL || credential?.CREATE_URL;
			const outletId = credential?.OUTLET_ID || credential?.OUTLET_REF;

			// Validate required parameters
			if (!baseUrl) {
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
			const statusResponse = await this.statusCheck(reqId, order, credential);

			if (!statusResponse.success) {
				return {
					success: false,
					message: 'Failed to get order status for refund: ' + statusResponse.message,
					acquirer_down: statusResponse.acquirer_down || false,
					error_code: 'STATUS_CHECK_FAILED',
					status_code: 'REFUND_FAILED',
					raw_response: statusResponse,
				};
			}

			const orderStatus = statusResponse.data.raw_response;

			if (!orderStatus._embedded?.payment?.[0]) {
				return {
					success: false,
					message: 'Failed to get order status for refund - invalid response structure',
					acquirer_down: false,
					error_code: 'STATUS_CHECK_FAILED',
					status_code: 'REFUND_FAILED',
					raw_response: orderStatus,
				};
			}

			const payment = orderStatus._embedded.payment[0];
			const paymentLinks = payment._links || {};

			// Step 2: Determine action based on available links
			let actionType = null;
			let actionUrl = null;
			let actionPayload = null;
			let httpMethod = 'POST';

			if (paymentLinks['cnp:cancel'] && refundAmount === payment.amount.value / 100) {
				// Cancel is available - typically for authorized but not captured payments
				// Use PUT method for cancel as per your Postman example
				actionType = 'cancel';
				actionUrl = paymentLinks['cnp:cancel'].href;
				httpMethod = 'PUT';
				actionPayload = null; // No payload for cancel
			} else if (payment._embedded?.['cnp:capture']?.[0]?._links?.['cnp:refund']) {
				// Refund is available through capture - for captured/settled payments
				actionType = 'refund';
				actionUrl = payment._embedded['cnp:capture'][0]._links['cnp:refund'].href;
				httpMethod = 'POST';
				actionPayload = {
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Math.round(refundAmount * 100), // Convert to smallest currency unit
					},
				};
			} else if (paymentLinks['cnp:refund']) {
				// Direct refund link available
				actionType = 'refund';
				actionUrl = paymentLinks['cnp:refund'].href;
				httpMethod = 'POST';
				actionPayload = {
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Math.round(refundAmount * 100), // Convert to smallest currency unit
					},
				};
			} else if (paymentLinks['cnp:partial-refund']) {
				// Partial refund is available
				actionType = 'partial-refund';
				actionUrl = paymentLinks['cnp:partial-refund'].href;
				httpMethod = 'POST';
				actionPayload = {
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Math.round(refundAmount * 100), // Convert to smallest currency unit
					},
				};
			} else {
				// No refund/cancel actions available
				const availableActions = Object.keys(paymentLinks).join(', ');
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
						order_status: orderStatus,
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
					type: Type.seamless,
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

			let actionResponseResult;
			// Use appropriate HTTP method based on action type
			if (actionPayload) {
				if (httpMethod === 'POST') {
					actionResponseResult = await axios.post(actionUrl, actionPayload, actionOptions);
				} else if (httpMethod === 'PUT') {
					actionResponseResult = await axios.put(actionUrl, actionPayload, actionOptions);
				}
			} else {
				if (httpMethod === 'PUT') {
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
				if (actionResult.state) {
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
						case 'PARTIALLY_REFUNDED':
							status_code = 'PARTIAL_REFUNDED';
							isSuccess = true;
							message = 'Partial refund successful';
							break;
						case 'PENDING':
							status_code = 'REFUND_PENDING';
							isSuccess = true;
							message = 'Refund/Cancel pending';
							break;
						case 'FAILED':
							status_code = 'REFUND_FAILED';
							isSuccess = false;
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
					if (actionResult.reference || actionResult.orderReference) {
						status_code = 'REFUND_SUCCESS';
						isSuccess = true;
						message = `${actionType.charAt(0).toUpperCase() + actionType.slice(1)} completed successfully`;
					} else {
						status_code = 'REFUND_FAILED';
						isSuccess = false;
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
					raw_response: actionResult || {},
					action_performed: actionType,
					original_payment_state: payment.state,
					http_method_used: httpMethod,
				};
			}
		} catch (err) {
			console.error('Ngenius SL refund/cancel error:', err);

			// Enhanced error handling with detailed response data
			const acquirerDown = err.isAxiosError && !err.response;
			let message = 'Unknown Ngenius SL refund error';
			let errorCode = 'UNKNOWN_ERROR';
			let statusCode = 'REFUND_FAILED';

			if (err.response?.data) {
				console.error('Ngenius SL API Error Details:', JSON.stringify(err.response.data, null, 2));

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
					statusCode = 'REFUND_FAILED';
					message = 'Bad request: ' + message;
				} else if (err.response.status === 401) {
					statusCode = 'REFUND_FAILED';
					message = 'Authentication failed during refund';
				} else if (err.response.status === 404) {
					statusCode = 'REFUND_FAILED';
					message = 'Transaction not found for refund';
				} else if (err.response.status === 405) {
					statusCode = 'REFUND_FAILED';
					message = 'Method not allowed - check HTTP method and endpoint';
				} else if (err.response.status === 409) {
					statusCode = 'REFUND_FAILED';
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

	async webhook(webhookData) {
		const acquirerName = 'NGENIUS_SEAMLESS';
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
				console.error('Invalid NGenius SL webhook data structure:', body);
				return {
					success: false,
					message: 'Invalid webhook data structure - missing event/eventName or order',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			if (!event || !webhookOrder) {
				console.error('Invalid NGenius SL webhook data structure:', body);
				return {
					success: false,
					message: 'Invalid webhook data structure - missing event or order',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			// Map NGenius event names to internal status codes
			let statusCode;
			switch (event.toUpperCase()) {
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
					if (transactionState) {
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
								console.warn(`Unknown NGenius SL transaction state: ${transactionState} for event: ${event}`);
								statusCode = 'PENDING'; // Default to pending for unknown states
						}
					} else {
						console.warn(`Unknown NGenius SL event: ${event} with no transaction state`);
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
				order = await Order.findOne({
					$or: searchIds.map((id) => ({ 'payment_gateway_response.supplier_id': id })),
				});
			}

			if (!order) {
				console.error('NGenius SL webhook: Order not found');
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
				message: 'NGenius SL webhook processed successfully',
				webhook_event: event,
				event: event,
				transaction_state: transactionState,
				updated_fields: Object.keys(updateData),
			};
		} catch (error) {
			console.error('Error processing NGenius SL webhook:', error);
			return {
				success: false,
				message: error.message || 'Error processing NGenius SL webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
				stack: error.stack,
			};
		}
	}
}

module.exports = { NgeniusSeamlessClient };
