const { appUrl, environment, ngeniusSdkUrl } = require('../../../../../config.js');
const Merchant = require('../../../../../database/models/merchant.js');
const Order = require('../../../../../database/models/order.js');
const OrderLogs = require('../../../../../database/models/orderLogs.js'); // Adjusted path assuming standard Node resolution
const RefundModel = require('../../../../../database/models/refundModel.js');
const XlsPoints = require('../../../../../database/models/xlsPoints.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { extraLogger } = require('../../../../../shared/utils/logger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { pointsRedeemService, cancelRedemptionService } = require('../../../../NiWrapper/service.js');
const { decryptCardDetails } = require('../../../../payment/util.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

/**
 * Maps ISO 8583 bank response codes to human-readable decline reasons.
 * NGenius does not always include a detailed error message — this fills the gap.
 * @param {string|null} responseCode - Bank response code from authResponse
 * @param {string} state - NGenius payment state
 * @returns {string|null}
 */
function ngenius_describe_failure(responseCode, state) {
	// Source: https://docs.ngenius-payments.com/reference/error-codes-details
	// All keys are strings — NGenius returns resultCode as a string
	const ISO_8583_MESSAGES = {
		'01': 'Refer to card issuer — customer should contact their bank or use another card',
		'02': 'Refer to card issuer (special condition) — customer should contact their bank',
		'03': 'Invalid merchant ID — merchant should verify their account number with their bank',
		'04': 'Pick up card — card reported lost or stolen, customer should use a different card',
		'05': 'Do not honour — security check failure, funds frozen or depleted',
		'06': 'General card error — customer should contact their bank or try an alternate card',
		'07': 'Pick up card (special condition) — card reported lost or stolen',
		'09': 'Request in progress — customer should retry later or contact their bank',
		12: 'Invalid transaction — check transaction details and retry',
		13: 'Invalid amount — amount field contains invalid characters',
		14: 'Invalid card number — card number does not exist',
		15: 'No issuer — card issuer does not exist, customer should use another card',
		19: 'Re-enter last transaction — transaction not processed, customer should retry',
		21: 'No action taken — customer should contact their bank or use a different card',
		22: 'Suspected malfunction — issuer could not be contacted, retry or use another card',
		23: 'Unacceptable transaction fee — customer should retry or use a different card',
		25: 'Unable to locate record — bank does not recognise card details, check and re-enter',
		30: 'Format error — invalid transaction format',
		31: 'Bank not supported by switch — issuer does not allow online transactions',
		33: 'Expired card — card expired or expiry date incorrect',
		34: 'Suspected fraud — customer should contact their bank immediately',
		35: 'Card acceptor contact acquirer — card may be lost or stolen',
		36: 'Restricted card — card reported lost or stolen, customer should contact their bank',
		37: 'Contact acquirer security — card may be lost or stolen',
		38: 'PIN tries exceeded — card blocked, customer should contact their bank',
		39: 'No credit account — card is not a credit account, customer should use a credit card',
		40: 'Function not supported — transaction type not supported by this card',
		41: 'Lost card — customer should use a different card and contact their bank',
		42: 'No universal account — account type mismatch, customer should use a different card',
		43: 'Stolen card — customer should use a different card and contact their bank',
		44: 'No investment account — invalid account type, customer should use another card',
		51: 'Insufficient funds — not enough funds, customer should use another card or top up',
		52: 'No cheque account — cheque account does not exist',
		53: 'No savings account — savings account does not exist',
		54: 'Expired card — card has expired, customer should use another card',
		55: 'Incorrect PIN — wrong PIN entered, customer should retry or use another card',
		56: 'No card record — card number does not exist, customer should verify card details',
		57: 'Function not permitted to cardholder — card not valid for this transaction',
		58: 'Function not permitted to terminal — transaction type not supported',
		59: 'Suspected fraud — customer should contact their bank',
		60: 'Acceptor contact acquirer — issuer declined, customer should contact their bank',
		61: 'Exceeds withdrawal limit — card limit exceeded, customer should use another card',
		62: 'Restricted card — card has restrictions, customer should contact their bank',
		63: 'Security violation — customer should use another card',
		64: 'Original amount incorrect — transaction amount mismatch',
		65: 'Exceeds withdrawal frequency limit — customer should try later or use another card',
		66: 'Acceptor contact acquirer security — security issue, merchant should contact acquirer',
		67: 'Capture card — suspected counterfeit card, customer should contact their bank',
		70: 'Contact card issuer',
		75: 'PIN tries exceeded — customer should contact their bank and use another card',
		76: 'Invalid or non-existent account — do not retry',
		78: 'Blocked card — first use not permitted without activation',
		82: 'CVV validation error — incorrect CVV, customer should check and re-enter',
		83: 'Invalid transaction — OTP authentication failed',
		85: 'No reason to decline',
		90: 'Cutoff in progress — temporary issuer issue, customer should retry later',
		91: 'Card issuer unavailable — issuer could not be contacted, customer should retry later',
		92: 'Unable to route transaction — routing issue, customer should retry or use another card',
		93: 'Transaction not permitted — possible legal or compliance violation',
		94: 'Duplicate transaction detected',
		96: 'System error — general system issue, customer should retry or use another card',
		N3: 'Cash service not available',
		N4: 'Cash request exceeds issuer limit',
		N7: 'CVV2 failure',
		T0: '3DS authentication failed',
		T2: '3DS authentication unavailable',
	};

	if (responseCode && ISO_8583_MESSAGES[String(responseCode)]) {
		return ISO_8583_MESSAGES[String(responseCode)];
	}

	// NGenius state-level fallbacks when no response code is provided
	const STATE_MESSAGES = {
		FAILED: 'Payment declined by the card issuer',
		CANCELLED: 'Payment was cancelled',
		EXPIRED: 'Payment session expired',
		AWAIT_3DS: '3DS authentication is pending or timed out',
		AWAIT_CAPTURE: 'Payment is awaiting capture',
		POST_AUTH_REVIEW: 'Payment is under post-authorisation review',
	};

	return STATE_MESSAGES[state] || null;
}

class NgeniusSeamlessClient extends IAcquirerClient {
	/**
	 * Calls the points-redeem service directly
	 * @param {object} order - The order object
	 * @param {object} merchantInfo - Merchant information with mid and password
	 * @returns {Promise<object>} - API response
	 */
	async callPointsRedeemAPI(order, merchantInfo = null, xlsPointsData = null) {
		try {
			const cardnumber = await decryptCardDetails(order, merchantInfo.aes_salt);

			const requestData = {
				cardnumber: cardnumber,
				pointstoreedem: xlsPointsData?.used,
				entityid: xlsPointsData?.entityid,
			};

			// Call the service directly with bypass to avoid duplicate DB query
			const result = await pointsRedeemService(
				{
					data: requestData,
					reqId: order.trans_id || order._id.toString(),
					merchantInfo: {
						mid: merchantInfo?.mid || order.merchant?.mid,
						password: merchantInfo?.password || order.merchant?.password,
					},
					reqHeaders: {},
					fullMerchantInfo: merchantInfo,
					order,
				},
				true
			);

			if (result.success) {
				return {
					success: true,
					data: result.data,
				};
			} else {
				const redeemErrMsg =
					result.data?.lgstatuscode || result.data?.lgmessage || result.message || 'Points redeem failed';
				return {
					success: false,
					message: redeemErrMsg,
					failure_source: 'ACQUIRER',
					failure_code: String(result.data?.statuscode || result.data?.message || 'REDEEM_FAILED'),
					failure_message: redeemErrMsg,
					failure_step: 'REDEEM_POINTS',
					raw_response: result.data || {},
				};
			}
		} catch (err) {
			console.error('Error calling points-redeem service:', err);
			return {
				success: false,
				message: err.message || 'ENBD points-redeem service call failed',
				failure_source: 'OUR_END',
				failure_code: 'REDEEM_EXCEPTION',
				failure_message: err.message || 'ENBD points-redeem service call failed',
				failure_step: 'REDEEM_POINTS',
				raw_response: {},
			};
		}
	}

	/**
	 * Calls the cancel-redeem service directly
	 * @param {object} order - The order object
	 * @param {string} refId - Reference ID from the redeem response
	 * @param {object} fullMerchantInfo - Complete merchant information with mid and password
	 * @returns {Promise<object>} - API response
	 */
	async callCancelRedeemAPI(order, refId, fullMerchantInfo = null) {
		try {
			// Prepare request data

			const cardnumber = await decryptCardDetails(order, fullMerchantInfo.aes_salt);
			const requestData = {
				cardnumber: cardnumber,
				refid: refId,
			};

			// Call the service directly with bypass to avoid duplicate DB query
			const result = await cancelRedemptionService(
				{
					data: requestData,
					reqId: order.trans_id || order._id.toString(),
					merchantInfo: {
						mid: fullMerchantInfo?.mid || order.merchant?.mid,
						password: fullMerchantInfo?.password,
					},
					reqHeaders: {},
					fullMerchantInfo: fullMerchantInfo,
					order,
				},
				true
			);

			if (result.success) {
				return {
					success: true,
					data: result.data,
					requestID: result.requestID || result?.data?.requestID || '',
				};
			} else {
				const cancelErrMsg =
					result.data?.lgstatuscode || result.data?.lgmessage || result.message || 'Cancel redeem failed';
				return {
					success: false,
					message: cancelErrMsg,
					failure_source: 'ACQUIRER',
					failure_code: String(result.data?.statuscode || result.data?.message || 'CANCEL_REDEEM_FAILED'),
					failure_message: cancelErrMsg,
					failure_step: 'CANCEL_REDEEM',
					raw_response: result.data || {},
				};
			}
		} catch (err) {
			console.error('Error calling cancel-redeem service:', err);
			return {
				success: false,
				message: err.message || 'ENBD cancel-redeem service call failed',
				failure_source: 'OUR_END',
				failure_code: 'CANCEL_REDEEM_EXCEPTION',
				failure_message: err.message || 'ENBD cancel-redeem service call failed',
				failure_step: 'CANCEL_REDEEM',
				raw_response: {},
			};
		}
	}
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

			// Check if payment was declined immediately (no 3DS, no success)
			const payment = response.data._embedded?.payment?.[0];
			if (payment && ['FAILED', 'DECLINED', 'EXPIRED'].includes(payment.state)) {
				const authResponse = payment.authResponse || {};
				const responseCode =
					authResponse.responseCode || authResponse.cvvResponseCode || authResponse.resultCode || null;
				const errMessages = payment.errors || payment.error || [];
				const errArrayMsg =
					Array.isArray(errMessages) && errMessages.length > 0
						? errMessages.map((e) => e.message || e).join('; ')
						: null;
				const describe = ngenius_describe_failure(responseCode, payment.state);
				// Priority: errors[] > acquirer resultMessage > static code map > state fallback
				const failureMsg =
					errArrayMsg || authResponse.resultMessage || describe?.message || `NGenius payment ${payment.state}`;
				return {
					success: false,
					message: failureMsg,
					failure_source: 'ACQUIRER',
					failure_code: responseCode || payment.state,
					failure_message: failureMsg,
					failure_action: describe?.action || null,
					failure_step: 'CREATE_ORDER',
					failure_raw: { authResponse: payment.authResponse || null, errors: payment.errors || payment.error || [] },
					raw_response: response.data,
				};
			}

			// Return the raw response as-is
			return {
				success: true,
				data: response.data,
				raw_response: response.data,
			};
		} catch (err) {
			console.error('Error in NGenius SL createOrderOneStage:', err);
			const errorsArr = err.response?.data?.errors || [];
			const specificMsg = errorsArr.length > 0 ? errorsArr.map((e) => e.message).join('; ') : null;
			const errCode = errorsArr[0]?.errorCode || String(err.response?.status || 'CREATE_ORDER_ERROR');
			// Only use specific acquirer message; fall back to generic placeholder
			const errMsg = specificMsg || 'Error from N-Genius';
			// Genuine = acquirer explicitly returned error details (errors[] populated)
			const isGenuine = errorsArr.length > 0;
			return {
				success: false,
				message: errMsg,
				genuine_failure: isGenuine,
				failure_source: 'ACQUIRER',
				failure_code: errCode,
				failure_message: errMsg,
				failure_step: 'CREATE_ORDER',
				failure_raw:
					errorsArr.length > 0
						? { errors: errorsArr, message: err.response?.data?.message, code: err.response?.data?.code }
						: null,
				raw_response: err.response?.data || null,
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
		//NOSONAR
		try {
			// Check if this is a two-stage payment request
			const actionKey = order.additional_info?.acq_action_stage;
			const isTwoStage = actionKey === '2';
			const cardNumberFrmMrt = merchantInfo.dummyCardNo ?? order.payment_method_details?.card_details?.card_number;

			// const cardNumberFrmMrt = '6082015309577308'; // Test card number for bypass as per NI call
			const sdkUrl = ngeniusSdkUrl;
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
				// card_number: '4093191766216474',
				card_number:
					String(environment).toUpperCase() !== 'PROD'
						? cardNumberFrmMrt // Test card number for bypass as per NI call
						: order.payment_method_details?.card_details?.card_number,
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
				// Only mark FAIL when acquirer gave us a confirmed/genuine failure reason;
				// network errors or unknown exceptions leave the order INPROGRESS
				if (result.genuine_failure !== false) {
					await Order.updateOne(
						{ _id: order._id },
						{
							status: 'FAIL',
							message: result.message || 'Payment creation failed',
							failure_reason: {
								source: result.failure_source || 'ACQUIRER',
								code: result.failure_code || null,
								message: result.failure_message || result.message || 'Payment creation failed',
								step: result.failure_step || 'CREATE_ORDER',
								raw: result.raw_response || null,
							},
						}
					);
				}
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

			return {
				success: true,
				render_type: viewTypes.RENDER,
				type: 'ngenius_3ds',
				acquirer_type: AcqName.ngenius + '_' + Type.seamless,
				order_id: order._id,
				render_data: {
					view_name: 'ngenius_3ds',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
					form_fields: { result: result, sdkUrl: sdkUrl },
				},
			};
		} catch (err) {
			console.error('Error in NGenius SL createOrder:', err);
			const errMsg = err.response?.data?.message || err.message || 'NGenius payment failed';
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						status: 'FAIL',
						message: errMsg,
						failure_reason: {
							source: 'OUR_END',
							code: String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: errMsg,
							step: 'CREATE_ORDER',
							raw: err.response?.data
								? { message: err.response.data.message, code: err.response.data.code, errors: err.response.data.errors }
								: null,
						},
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist createOrder failure to DB:', _dbErr);
			}
			return {
				success: false,
				message: errMsg,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: errMsg,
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

			// Check if the card submission was declined immediately
			const cardPayment = cardResponse.data._embedded?.payment?.[0];
			if (cardPayment && ['FAILED', 'DECLINED', 'EXPIRED'].includes(cardPayment.state)) {
				const authResponse = cardPayment.authResponse || {};
				const responseCode =
					authResponse.responseCode || authResponse.cvvResponseCode || authResponse.resultCode || null;
				const errMessages = cardPayment.errors || cardPayment.error || [];
				const errArrayMsg =
					Array.isArray(errMessages) && errMessages.length > 0
						? errMessages.map((e) => e.message || e).join('; ')
						: null;
				const describe = ngenius_describe_failure(responseCode, cardPayment.state);
				// Priority: errors[] > acquirer resultMessage > static code map > state fallback
				const failureMsg =
					errArrayMsg || authResponse.resultMessage || describe?.message || `NGenius payment ${cardPayment.state}`;
				return {
					success: false,
					message: failureMsg,
					failure_source: 'ACQUIRER',
					failure_code: responseCode || cardPayment.state,
					failure_message: failureMsg,
					failure_action: describe?.action || null,
					failure_step: 'AUTHORIZATION',
					failure_raw: {
						authResponse: cardPayment.authResponse || null,
						errors: cardPayment.errors || cardPayment.error || [],
					},
					raw_response: cardResponse.data,
				};
			}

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
			const errorsArr = err.response?.data?.errors || [];
			const specificMsg = errorsArr.length > 0 ? errorsArr.map((e) => e.message).join('; ') : null;
			const errCode = errorsArr[0]?.errorCode || String(err.response?.status || 'CREATE_ORDER_ERROR');
			// Only use specific acquirer message; fall back to generic placeholder
			const errMsg = specificMsg || 'Error from N-Genius';
			// Genuine = acquirer explicitly returned error details (errors[] populated)
			const isGenuine = errorsArr.length > 0;
			return {
				success: false,
				message: errMsg,
				genuine_failure: isGenuine,
				acquirer_down: err.isAxiosError && !err.response,
				error_code: err.response?.status || 'UNKNOWN_ERROR',
				failure_source: 'ACQUIRER',
				failure_code: errCode,
				failure_message: errMsg,
				failure_step: 'CREATE_ORDER',
				failure_raw:
					errorsArr.length > 0
						? { errors: errorsArr, message: err.response?.data?.message, code: err.response?.data?.code }
						: null,
				raw_response: err.response?.data || null,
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
	async send3dsChallenge(reqId, orderData, threeDsAuthUrl, browserInfo = {}, credential = null, threeDSCompInd) {
		//NOSONAR
		//NOSONAR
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
				threeDSCompInd: threeDSCompInd || 'Y',
				notificationURL: browserInfo.notificationURL || `${appUrl}/payment/response/${reqId}`,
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
	 * Common 3DS authentication handler - can be used in both createOrder and statusCheck
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order - Order object
	 * @param {object} orderData - Order data for API calls
	 * @param {object} response - Response object with 3DS links
	 * @param {object} credential - Authentication details
	 * @param {string} acquirerTransactionId - Acquirer transaction ID
	 * @param {string} paymentId - Payment ID
	 * @returns {Promise<object>} - 3DS authentication result
	 */
	async handle3DSAuthentication( //NOSONAR
		reqId,
		order,
		orderData,
		threeDsUrl,
		credential,
		acquirerTransactionId,
		paymentId,
		threeDSCompInd
	) {
		//NOSONAR
		try {
			// 3DS challenge required - return form for 3DS authentication
			// const threeDsUrl = response._links['cnp:3ds2-authentication']?.href || response._links['cnp:3ds']?.href;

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

			const threeDsResult = await this.send3dsChallenge(
				reqId,
				orderData,
				threeDsUrl,
				browserInfo,
				credential,
				threeDSCompInd
			);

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

				// Handle redemption call for non 3ds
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
					status: threeDsResult.data?.state,
				};
			}

			// Handle error for missing required fields
			if (!base64EncodedCReq || !acsUrl) {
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
				// Generate the HTML content with dynamic values for acsURL and creq

				const htmlContent = `<!DOCTYPE html>
<html>
<head>
    <title>3DS Authentication</title>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body>
    <div>
        <iframe width="800" height="500" name="challengeIframe"></iframe>
    </div>
    <script>
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = '${acsUrl}';
        form.target = 'challengeIframe';
        
        const creq = "${base64EncodedCReq}";
        
        const inputElement = document.createElement('input');
        inputElement.type = 'hidden';
        inputElement.name = 'creq';
        inputElement.value = creq;
        
        form.appendChild(inputElement);
        document.body.appendChild(form);
        form.submit();
        document.body.removeChild(form);
    </script>
</body>
</html>`;

				return {
					success: true,
					type: 'ACS3DSAuth',
					html: htmlContent,
				};
			}

			return {
				success: false,
				message: 'Unexpected 3DS flow condition',
				acquirer_down: false,
			};
		} catch (err) {
			console.error('Error in handle3DSAuthentication:', err);
			return {
				success: false,
				message: err.message || '3DS authentication handler failed',
				acquirer_down: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: '3DS authentication handler failed',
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
	async statusCheck(reqId, order, credential = null, args = {}, isRedeemption = true) {
		//NOSONAR

		// const cardNumberFrmMrt =
		// 	order.merchantInfo?.dummyCardNo ??
		// 	(await Merchant.findOne({ mid: order.merchant.mid }, { dummyCardNo: 1 }).lean())?.dummyCardNo;
		const cardNumberFrmMrt =
			order.merchantInfo?.dummyCardNo ??
			(await Merchant.findOne({ mid: order.merchant.mid }, { dummyCardNo: 1 }).lean())?.dummyCardNo ??
			order.payment_method_details?.card_details?.card_number;

		let xlsPointsData = order.xlsPointsData;
		try {
			const baseUrl = credential?.CREATE_URL || credential?.BASE_URL;
			const outletId = credential?.OUTLET_REF || credential?.OUTLET_ID;
			const orderId = order.acquirer_transaction_id; // Should be the order reference
			const paymentId = order.temp_order_id || ''; // You may need to pass this in args

			let cres = args.body?.cres || args.body?.PaRes || null;

			if (args.body?.threeDSMethodData) {
				const orderData = {
					_id: order._id,
					trans_id: order.trans_id,
					curr_code: order.curr_code,
					amount: Number(order.amount), // Convert back to major currency unit
					// card_number: '4093191766216474',
					card_number:
						String(environment).toUpperCase() !== 'PROD'
							? cardNumberFrmMrt // Test card number for bypass as per NI call
							: order.payment_method_details?.card_details?.card_number,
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

				const threeDSUrl = `${baseUrl}/transactions/outlets/${outletId}/orders/${orderId}/payments/${paymentId}/card/3ds2/authentications`;
				let threeDSCompInd = 'Y';

				return await this.handle3DSAuthentication(
					reqId,
					order,
					orderData,
					threeDSUrl,
					credential,
					order.acquirer_transaction_id,
					paymentId,
					threeDSCompInd
				);
			}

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
								//NOSONAR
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

			const isCapturedAmount100WithPrev =
				['CAPTURED', 'PURCHASED', 'INPROGRESS', 'PENDING'].includes(order.status) &&
				order.amount == 100 &&
				order.prev_amount != null;

			const isFullPointsUtilized = order.prev_amount / 100 - xlsPointsData?.used * xlsPointsData?.ratio <= 0;

			const isPointToPointConversion = xlsPointsData?.conversionType === 'POINT_TO_POINT';

			// Helper: perform refund/cancel of full order.amount using available NGenius links
			const performOrderAmountRefund = async () => {
				try {
					const refundAmountMinor = Number(order.amount);
					const paymentLinks = payment._links || {};

					let actionType = null;
					let actionUrl = null;
					let actionPayload = null;
					let httpMethod = 'POST'; // default

					// Prefer cancel for full-amount, otherwise fall back to refund links
					if (paymentLinks['cnp:cancel'] && refundAmountMinor === payment.amount.value) {
						actionType = 'cancel';
						actionUrl = paymentLinks['cnp:cancel'].href;
						httpMethod = 'PUT';
					} else if (payment._embedded?.['cnp:capture']?.[0]?._links?.['cnp:refund']) {
						actionType = 'refund';
						actionUrl = payment._embedded['cnp:capture'][0]._links['cnp:refund'].href;
						actionPayload = {
							amount: {
								currencyCode: order.curr_code.toUpperCase(),
								value: refundAmountMinor,
							},
						};
					} else if (paymentLinks['cnp:refund']) {
						actionType = 'refund';
						actionUrl = paymentLinks['cnp:refund'].href;
						actionPayload = {
							amount: {
								currencyCode: order.curr_code.toUpperCase(),
								value: refundAmountMinor,
							},
						};
					} else {
						const availableActions = Object.keys(paymentLinks).join(', ');
						const captureActions = payment._embedded?.['cnp:capture']?.[0]?._links
							? Object.keys(payment._embedded['cnp:capture'][0]._links).join(', ')
							: 'none';

						console.error(
							`NGenius inline refund: No refund/cancel links. State=${payment.state}, actions=${availableActions}, captureActions=${captureActions}`
						);
						return false;
					}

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
					if (actionPayload) {
						if (httpMethod === 'POST') {
							actionResponseResult = await axios.post(actionUrl, actionPayload, actionOptions);
						} else {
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
					if (!actionResult) {
						console.error(`NGenius inline refund: ${actionType} failed - no response data`);
						return false;
					}

					let isSuccess = false;
					if (actionResult.state) {
						if (['REFUNDED', 'CANCELLED', 'VOID', 'REVERSED', 'PARTIALLY_REFUNDED'].includes(actionResult.state)) {
							isSuccess = true;
						}
					} else if (actionResult.reference || actionResult.orderReference) {
						isSuccess = true;
					}

					return isSuccess;
				} catch (err) {
					console.error('Ngenius SL inline refund/cancel error:', err);

					const acquirerDown = err.isAxiosError && !err.response;
					let message = 'Unknown Ngenius SL refund error';
					let errorCode = 'UNKNOWN_ERROR';
					let statusCode = 'REFUND_FAILED';

					if (err.response?.data) {
						console.error('Ngenius SL inline refund API Error Details:', JSON.stringify(err.response.data, null, 2));

						if (err.response.data.message) {
							message = err.response.data.message;
						} else if (err.response.data.errors && Array.isArray(err.response.data.errors)) {
							message = err.response.data.errors.map((error) => error.message || error).join(', ');
						} else if (typeof err.response.data === 'string') {
							message = err.response.data;
						}

						errorCode = err.response.data.errorCode || err.response.status;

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

						if (err.code === 'ERR_INVALID_URL') {
							message = 'Invalid URL configuration for refund operation';
							errorCode = 'INVALID_URL_CONFIG';
						}
					}

					console.error(
						`NGenius inline refund error details: message=${message}, errorCode=${errorCode}, statusCode=${statusCode}`
					);
					return false;
				}
			};

			// The 1 AED card auth of a full-points order is cancelled right after the points are redeemed, so
			// NGenius reports REVERSED. The mapping below reads numberofpointsredeemed / remaining_cancel_points,
			// but `order.xlsPointsData` is a copy the caller read BEFORE this method ran (the 3DS callback reads
			// it at its start, then spends seconds on NGenius calls) and can predate the redemption being saved.
			// The cancel is only issued after that save, so a fresh read at this point is settled. Without it the
			// callback maps the 1 AED cancel to PARTIALLY_REFUNDED and marks the order failed.
			if (payment.state === 'REVERSED' && xlsPointsData && order.amount == 100 && order.prev_amount != null) {
				try {
					xlsPointsData = (await XlsPoints.findOne({ orderId: order._id }).lean()) || xlsPointsData;
				} catch (rereadError) {
					// A failed re-read must never break the payment flow: keep using the caller's copy.
					console.error(
						'NGenius SL statusCheck: xlsPoints re-read failed, using caller snapshot:',
						rereadError?.message
					);
				}
			}

			let actualPaymentState = payment.state;

			if (
				actualPaymentState === 'REVERSED' &&
				order.amount == 100 &&
				order.prev_amount != null &&
				(order.prev_amount / 100 - xlsPointsData?.used * xlsPointsData?.ratio <= 0 ||
					xlsPointsData?.conversionType === 'POINT_TO_POINT')
			) {
				actualPaymentState = 'PARTIALLY_REFUNDED';
				if (xlsPointsData?.numberofpointsredeemed === xlsPointsData?.remaining_cancel_points) {
					actualPaymentState = 'CAPTURED';
				}
				if (
					xlsPointsData?.remaining_cancel_points <= 0 &&
					xlsPointsData?.numberofpointsredeemed === xlsPointsData?.cancel_points
				) {
					actualPaymentState = 'REVERSED';
				}
			}
			// After payment successful, check for redeemption object and IsRedeem true
			if (['CAPTURED', 'PURCHASED'].includes(actualPaymentState) && xlsPointsData && isRedeemption) {
				// Atomic claim: only one concurrent process can set IsRedeemProcessing=true.
				// Returns the pre-update doc when the claim succeeds, null if already claimed/redeemed.
				const claimedDoc = await XlsPoints.findOneAndUpdate(
					{ orderId: order._id, IsRedeem: false, IsRedeemProcessing: false, IsCancel: false },
					{ $set: { IsRedeemProcessing: true } },
					{ new: false }
				).lean();

				if (!claimedDoc) {
					// Claim failed — find out why before deciding what to do.
					// Possible reasons: lock is held by another process (IsRedeemProcessing: true),
					// redemption already completed (IsRedeem: true), or order was cancelled (IsCancel: true).
					const currentDoc = await XlsPoints.findOne({ orderId: order._id }).lean();

					await extraLogger(
						reqId,
						{ _id: order._id, trans_id: order.trans_id },
						{
							IsRedeem: currentDoc?.IsRedeem,
							IsRedeemProcessing: currentDoc?.IsRedeemProcessing,
							IsCancel: currentDoc?.IsCancel,
							actualPaymentState,
						},
						'NGENIUS_SL_REDEEM_CLAIM_MISSED — another process holds the lock or redemption is already settled'
					);

					if (currentDoc?.IsRedeemProcessing === true) {
						// Lock is held by another in-flight process (callback / webhook / status-check race).
						// Poll until the lock is released so we always return the settled value.
						await extraLogger(
							reqId,
							{ _id: order._id, trans_id: order.trans_id },
							{ IsRedeemProcessing: true, action: 'entering poll-wait loop', maxPolls: 10, intervalMs: 500 },
							'NGENIUS_SL_REDEEM_LOCK_DETECTED — race condition confirmed, starting poll-wait'
						);

						let settled = currentDoc;
						const MAX_POLLS = 40; //VP-3307
						const POLL_INTERVAL_MS = 500;
						for (let i = 0; i < MAX_POLLS; i++) {
							await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
							settled = await XlsPoints.findOne({ orderId: order._id }).lean();

							await extraLogger(
								reqId,
								{ _id: order._id, trans_id: order.trans_id },
								{
									pollAttempt: i + 1,
									IsRedeemProcessing: settled?.IsRedeemProcessing,
									IsRedeem: settled?.IsRedeem,
								},
								`NGENIUS_SL_REDEEM_POLL_ATTEMPT_${i + 1}`
							);

							if (!settled?.IsRedeemProcessing) break;
						}

						const didSettle = !settled?.IsRedeemProcessing;
						const redeemSuccess = settled?.IsRedeem === true;

						await extraLogger(
							reqId,
							{ _id: order._id, trans_id: order.trans_id },
							{
								didSettle,
								IsRedeem: settled?.IsRedeem,
								IsRedeemProcessing: settled?.IsRedeemProcessing,
								IsCancel: settled?.IsCancel,
								outcome: redeemSuccess ? 'REDEEMED' : didSettle ? 'NOT_REDEEMED' : 'LOCK_TIMEOUT',
							},
							didSettle
								? 'NGENIUS_SL_REDEEM_LOCK_RELEASED — poll-wait complete, returning settled state'
								: 'NGENIUS_SL_REDEEM_LOCK_TIMEOUT — lock still held after max polls, returning best-effort state'
						);

						// Return with the final settled state so callers (callback redirect,
						// merchant status-check, webhook) all see the true IsRedeem value.
						// If redemption failed or lock timed out, treat the overall result as FAILED
						// so the caller redirects to the failure URL — not the success URL.
						if (redeemSuccess) {
							return {
								success: true,
								data: {
									status_code: actualPaymentState,
									payment_ref: payment.merchantOrderReference,
									payment_id: statusResp.reference,
									payment_type: payment.paymentMethod.name,
									authorizationCode: payment.authResponse?.authorizationCode || null,
									message: 'Points Redemption Completed (waited for concurrent lock)',
									raw_response: statusResp,
								},
							};
						}

						// Redemption failed (winner released lock with IsRedeem=false) or lock timed out.
						// Both are failure scenarios — return FAILED so service redirects to fail URL.
						return {
							success: true,
							data: {
								status_code: 'FAILED',
								payment_ref: payment.merchantOrderReference,
								payment_id: statusResp.reference,
								payment_type: payment.paymentMethod.name,
								authorizationCode: payment.authResponse?.authorizationCode || null,
								message: didSettle
									? 'Points Redemption Failed (concurrent process failed to redeem)'
									: 'Points Redemption Failed (lock timeout — concurrent process did not settle)',
								failure_source: 'ACQUIRER',
								failure_code: 'REDEEM_FAILED',
								failure_step: 'REDEEM_POINTS',
								raw_response: statusResp,
							},
						};
					}

					// IsRedeem: true or IsCancel: true — nothing left to do, return immediately.
					await extraLogger(
						reqId,
						{ _id: order._id, trans_id: order.trans_id },
						{
							IsRedeem: currentDoc?.IsRedeem,
							IsCancel: currentDoc?.IsCancel,
							reason: currentDoc?.IsRedeem ? 'ALREADY_REDEEMED' : 'ORDER_CANCELLED',
						},
						'NGENIUS_SL_REDEEM_SKIP — no action needed, returning immediately'
					);

					return {
						success: true,
						data: {
							status_code: actualPaymentState,
							payment_ref: payment.merchantOrderReference,
							payment_id: statusResp.reference,
							payment_type: payment.paymentMethod.name,
							authorizationCode: payment.authResponse?.authorizationCode || null,
							message: currentDoc?.IsRedeem
								? 'Skipping Points Redemption (Already Redeemed)'
								: 'Skipping Points Redemption (Order Cancelled)',
							raw_response: statusResp,
						},
					};
				}

				// Log that this process won the atomic claim and will perform redemption.
				// Use reqId in Kibana to trace which API (CALLBACK / STATUS_OR_WEBHOOK) triggered this.
				await extraLogger(
					reqId,
					{ _id: order._id, trans_id: order.trans_id },
					{ actualPaymentState, callerSource: order._callerSource || 'UNKNOWN' },
					`NGENIUS_SL_REDEEM_LOCK_ACQUIRED — [${order._callerSource || 'UNKNOWN'}] won the claim and will perform redemption`
				);

				const merchantInfo = await Merchant.findById(order.merchant.id, {
					mid: 1,
					password: 1,
					aes_salt: 1,
					oauth2_config: 1,
					reedem_api: 1,
					reedem_api_headers: 1,
					reedem_api_body: 1,
					cancel_reedem_api: 1,
					cancel_reedem_api_headers: 1,
					cancel_reedem_api_body: 1,
					token_api: 1,
					token_storage: 1,
					dummyCardNo: 1,
				}).lean();
				// Get full merchant info for bypass (use from order if available, otherwise fetch)
				const fullMerchantInfo = order.merchantInfo || merchantInfo;

				let pointsRedeemResult;
				try {
					// Call ENBD points-redeem API using the atomically claimed doc as the source of truth
					pointsRedeemResult = await this.callPointsRedeemAPI(order, fullMerchantInfo, claimedDoc);
				} catch (redeemErr) {
					// Unexpected error — release the lock so next status check can retry, then return gracefully
					await XlsPoints.updateOne({ orderId: order._id }, { $set: { IsRedeemProcessing: false } });
					pointsRedeemResult = {
						success: false,
						message: redeemErr.message || 'Points redemption failed due to an unexpected error',
					};
					console.error('Error during points redemption API call:', redeemErr);
					// Continue to refund flow below since redemption failed
				}

				//q:update order table IsRedeem to true if success
				if (pointsRedeemResult.success) {
					await XlsPoints.updateOne(
						{ orderId: order._id },
						{
							$set: {
								IsRedeem: true,
								IsRedeemProcessing: false,
								numberofpointsredeemed: pointsRedeemResult.data?.numberofpointsredeemed || 0,
								requestID: pointsRedeemResult.data?.requestID || '',
								refId: pointsRedeemResult.data?.refId || '',
								remaining_cancel_points: pointsRedeemResult.data?.numberofpointsredeemed || 0,
							},
						}
					);

					//TODO: if full points are utilised then refund 1 AED from here
					// After successful points redemption, trigger refund of order.amount
					// using whichever acquirer link is available (cancel or refund).
					let refundSuccess = false;

					if (isCapturedAmount100WithPrev && (isFullPointsUtilized || isPointToPointConversion)) {
						refundSuccess = await performOrderAmountRefund();
					}
					if (refundSuccess) {
						await RefundModel.create({
							trans_id: order.trans_id,
							amount: order.amount,
							remaining_amnt: 0,
							status: 'PARTIAL_REFUNDED',
							currency: order.curr_code,
							acq_refund_id: payment.reference,
							mrt_refund_id: '',
							acquirer_status_code: 'REVERSED',
							cancel_points: 0,
							raw_response: 'Auto-refund after points redemption',
						});

						await Order.updateOne(
							{ _id: order._id },
							{
								$inc: { refunded_amount: order.amount === 100 ? order.amount : 0 },
							}
						);
					}

					return {
						success: true,
						data: {
							status_code: actualPaymentState,
							payment_ref: payment.merchantOrderReference,
							payment_id: statusResp.reference,
							payment_type: payment.paymentMethod.name,
							authorizationCode: payment.authResponse?.authorizationCode || null,
							message: 'Ngenius SL Status Check Successful (Points Redeemed)',
							points_redeem: pointsRedeemResult.data,
							raw_response: statusResp,
						},
					};
				} else {
					// Redemption API failed — release the processing lock so next attempt can retry
					await XlsPoints.updateOne({ orderId: order._id }, { $set: { IsRedeemProcessing: false } });

					// Persist redemption failure to order table
					const redeemFailCode = pointsRedeemResult.failure_code || 'REDEEM_FAILED';
					const redeemFailMsg =
						pointsRedeemResult.failure_message || pointsRedeemResult.message || 'Points redemption failed';
					try {
						await Order.updateOne(
							{ _id: order._id },
							{
								failure_reason: {
									source: pointsRedeemResult.failure_source || 'ACQUIRER',
									code: redeemFailCode,
									message: redeemFailMsg,
									action: null,
									step: pointsRedeemResult.failure_step || 'REDEEM_POINTS',
									raw: {
										statuscode: pointsRedeemResult.raw_response?.statuscode || null,
										lgstatuscode: pointsRedeemResult.raw_response?.lgstatuscode || null,
										lgmessage: pointsRedeemResult.raw_response?.lgmessage || null,
									},
								},
							}
						);
					} catch (_dbErr) {
						console.error('Failed to persist redemption failure_reason to DB:', _dbErr);
					}

					// need to do refund
					const refundSuccess = await performOrderAmountRefund();
					if (refundSuccess) {
						await RefundModel.create({
							trans_id: order.trans_id,
							amount: order.amount,
							remaining_amnt: 0,
							status: 'PARTIAL_REFUNDED',
							currency: order.curr_code,
							acq_refund_id: payment.reference,
							mrt_refund_id: '',
							acquirer_status_code: 'REVERSED',
							cancel_points: 0,
							raw_response: 'Auto-refund after points redemption',
						});

						await Order.updateOne(
							{ _id: order._id },
							{
								$inc: { refunded_amount: order.amount === 100 ? order.amount : 0 },
							}
						);

						await XlsPoints.updateOne(
							{ orderId: order._id },
							{
								$set: {
									requestID: pointsRedeemResult.data?.requestID || '',
								},
							}
						);

						return {
							success: true,
							data: {
								status_code: 'FAILED',
								authorizationCode: payment.authResponse?.authorizationCode || null,
								message: 'Points redeem failed, refund initiated',
								points_redeem_error: pointsRedeemResult.message,
								failure_source: pointsRedeemResult.failure_source || 'ACQUIRER',
								failure_code: redeemFailCode,
								failure_message: redeemFailMsg,
								failure_step: pointsRedeemResult.failure_step || 'REDEEM_POINTS',
								raw_response: statusResp,
							},
						};
					} else {
						const refundResult = await this.refund(reqId, order, credential, order.amount, false);
						if (!refundResult.success) {
							console.error('NGenius SL refund after points redemption failure also failed:', refundResult.message);
							return {
								success: true,
								data: {
									status_code: 'FAILED',
									message: 'Points redeem failed, refund also failed',
									authorizationCode: payment.authResponse?.authorizationCode || null,
									points_redeem_error: pointsRedeemResult.message,
									refund_error: refundResult.message,
									failure_source: pointsRedeemResult.failure_source || 'ACQUIRER',
									failure_code: redeemFailCode,
									failure_message: redeemFailMsg,
									failure_step: pointsRedeemResult.failure_step || 'REDEEM_POINTS',
									raw_response: statusResp,
								},
							};
						}
						return {
							success: true,
							data: {
								status_code: 'FAILED',
								message: 'Points redeem failed, refund initiated',
								points_redeem_error: pointsRedeemResult.message,
								authorizationCode: payment.authResponse?.authorizationCode || null,
								refund_result: refundResult,
								failure_source: pointsRedeemResult.failure_source || 'ACQUIRER',
								failure_code: redeemFailCode,
								failure_message: redeemFailMsg,
								failure_step: pointsRedeemResult.failure_step || 'REDEEM_POINTS',
								raw_response: statusResp,
							},
						};
					}
				}
			} else {
				// Fetch redemption data from database

				// For failed payment states, extract as much context as NGenius provides.
				// Use an explicit allowlist of terminal failure states so that transient/pending
				// states (AWAIT_3DS, AWAIT_CAPTURE, POST_AUTH_REVIEW, INPROGRESS, etc.) never
				// produce failure_* fields — those states may still resolve to a successful capture.
				const NGENIUS_FAILURE_STATES = ['FAILED', 'DECLINED', 'EXPIRED', 'REJECTED'];
				const isFailedState = NGENIUS_FAILURE_STATES.includes(actualPaymentState);

				let failureDetails = {};
				if (isFailedState) {
					// NGenius may return auth response codes, errors array, or 3DS status
					const authResponse = payment.authResponse || {};
					const errors = payment.errors || payment.error || [];

					// Bank response code (ISO 8583 codes like '05' = Do not honour, '51' = Insufficient funds)
					const responseCode =
						authResponse.responseCode || authResponse.cvvResponseCode || authResponse.resultCode || null;
					const errArrayMsg =
						!authResponse.authorizationCode && Array.isArray(errors) && errors.length > 0
							? errors.map((e) => e.message || e.reason || JSON.stringify(e)).join('; ')
							: null;

					// Detect 3DS-related failure — check both 3DS v1 and v2 status fields.
					// 3DS v1 uses payment['3ds'].status; 3DS v2 uses payment['3ds2'].transStatus.
					const threeDsStatus =
						payment['3ds']?.status || payment.threeDSDetails?.status || payment['3ds2']?.transStatus || null;
					// 3DS v2 transStatus 'Y' = authenticated, 'A' = attempted (both treated as success).
					const is3DSFailure = threeDsStatus && !['SUCCESS', 'Y', 'A'].includes(threeDsStatus);
					const failureStep = is3DSFailure ? '3DS' : responseCode ? 'AUTHORIZATION' : 'PAYMENT';

					// Human-readable descriptions for 3DS v2 transStatus codes (EMV 3DS spec).
					const THREEDSA_V2_MESSAGES = {
						N: '3DS authentication failed — card not authenticated by issuer',
						U: '3DS authentication could not be performed — user did not complete OTP or session timed out',
						R: '3DS authentication rejected by issuer',
						C: '3DS challenge required — authentication incomplete',
					};
					const threeDsMsg = is3DSFailure
						? THREEDSA_V2_MESSAGES[threeDsStatus] || `3DS authentication failed (${threeDsStatus})`
						: null;

					const describe = ngenius_describe_failure(responseCode, actualPaymentState);
					// Priority: errors[] > acquirer resultMessage > 3DS transStatus > static code map > state fallback
					let failureMsg =
						errArrayMsg ||
						authResponse.resultMessage ||
						threeDsMsg ||
						describe?.message ||
						`NGenius payment ${actualPaymentState}`;

					// Append 3DS2 summaryText if present in the response (provides issuer context).
					const summaryText = payment['3ds2']?.summaryText;
					if (summaryText) {
						failureMsg = `${failureMsg} - ${summaryText}`;
					}

					failureDetails = {
						failure_source: 'ACQUIRER',
						failure_code: responseCode || threeDsStatus || actualPaymentState,
						failure_message: failureMsg,
						failure_action: describe?.action || null,
						failure_step: failureStep,
					};
				}

				return {
					success: true,
					data: {
						status_code: actualPaymentState,
						payment_ref: payment.merchantOrderReference,
						payment_id: statusResp.reference,
						payment_type: payment.paymentMethod.name,
						authorizationCode: payment.authResponse?.authorizationCode || null,
						message: isFailedState
							? failureDetails.failure_message || `NGenius payment ${actualPaymentState}`
							: 'Ngenius SL Status Check Successful',
						raw_response: statusResp,
						...failureDetails,
					},
				};
			}
		} catch (err) {
			console.dir(err?.response || err, { depth: null });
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
	// async refund(reqId, order, credential = null, refundAmount) {
	// 	//NOSONAR
	// 	try {
	// 		const refundAmountForCheck = refundAmount;
	// 		const xlsPointsDetails = await XlsPoints.findOne(
	// 			{ orderId: order._id },
	// 			{ numberofpointsredeemed: 1, ratio: 1 }
	// 		).lean();
	// 		const usedPoints = xlsPointsDetails?.numberofpointsredeemed || 0;
	// 		const calculatedPreviousAmount = usedPoints * xlsPointsDetails?.ratio + refundAmount;
	// 		const isFullAmount = order.amount === refundAmount && calculatedPreviousAmount === order.prev_amount;
	// 		let xlsPointsData = null;

	// 		refundAmount = convertRefundAmount(refundAmount, AcqName.ngenius, Type.seamless);
	// 		// Generate token first
	// 		const tokenResult = await this.generateToken(reqId, credential);
	// 		if (!tokenResult?.success || !tokenResult?.data?.access_token) {
	// 			return {
	// 				success: false,
	// 				message: tokenResult.message || 'Token generation failed for refund.',
	// 				acquirer_down: tokenResult.acquirerDown || false,
	// 				error_code: 401,
	// 				raw_response: tokenResult.data || {},
	// 			};
	// 		}

	// 		const tokenData = tokenResult.data;
	// 		const baseUrl = credential?.BASE_URL || credential?.CREATE_URL;
	// 		const outletId = credential?.OUTLET_ID || credential?.OUTLET_REF;

	// 		// Validate required parameters
	// 		if (!baseUrl) {
	// 			return {
	// 				success: false,
	// 				message: 'Base URL not found in credentials for refund operation',
	// 				acquirer_down: false,
	// 				error_code: 'MISSING_BASE_URL',
	// 				status_code: 'REFUND_FAILED',
	// 				raw_response: { credential },
	// 			};
	// 		}

	// 		if (!outletId) {
	// 			return {
	// 				success: false,
	// 				message: 'Outlet ID not found in credentials for refund operation',
	// 				acquirer_down: false,
	// 				error_code: 'MISSING_OUTLET_ID',
	// 				status_code: 'REFUND_FAILED',
	// 				raw_response: { credential },
	// 			};
	// 		}

	// 		// Step 1: Get the current order status to determine available actions
	// 		const statusResponse = await this.statusCheck(reqId, order, credential, undefined, false);

	// 		if (!statusResponse.success) {
	// 			return {
	// 				success: false,
	// 				message: 'Failed to get order status for refund: ' + statusResponse.message,
	// 				acquirer_down: statusResponse.acquirer_down || false,
	// 				error_code: 'STATUS_CHECK_FAILED',
	// 				status_code: 'REFUND_FAILED',
	// 				raw_response: statusResponse,
	// 			};
	// 		}

	// 		const orderStatus = statusResponse.data.raw_response;

	// 		if (!orderStatus._embedded?.payment?.[0]) {
	// 			return {
	// 				success: false,
	// 				message: 'Failed to get order status for refund - invalid response structure',
	// 				acquirer_down: false,
	// 				error_code: 'STATUS_CHECK_FAILED',
	// 				status_code: 'REFUND_FAILED',
	// 				raw_response: orderStatus,
	// 			};
	// 		}

	// 		const payment = orderStatus._embedded.payment[0];
	// 		const paymentLinks = payment._links || {};

	// 		// Step 2: Determine action based on available links
	// 		let actionType = null;
	// 		let actionUrl = null;
	// 		let actionPayload = null;
	// 		let httpMethod = 'POST'; //NOSONAR

	// 		if (paymentLinks['cnp:cancel'] && refundAmount === payment.amount.value / 100) {
	// 			// Cancel is available - typically for authorized but not captured payments
	// 			// Use PUT method for cancel as per your Postman example
	// 			actionType = 'cancel';
	// 			actionUrl = paymentLinks['cnp:cancel'].href;
	// 			httpMethod = 'PUT';
	// 			actionPayload = null; //NOSONAR
	// 		} else if (payment._embedded?.['cnp:capture']?.[0]?._links?.['cnp:refund']) {
	// 			// Refund is available through capture - for captured/settled payments
	// 			actionType = 'refund';
	// 			actionUrl = payment._embedded['cnp:capture'][0]._links['cnp:refund'].href;
	// 			httpMethod = 'POST'; //NOSONAR
	// 			actionPayload = {
	// 				amount: {
	// 					currencyCode: order.curr_code.toUpperCase(),
	// 					value: Math.round(refundAmount * 100), // Convert to smallest currency unit
	// 				},
	// 			};
	// 		} else if (paymentLinks['cnp:refund']) {
	// 			// Direct refund link available
	// 			actionType = 'refund';
	// 			actionUrl = paymentLinks['cnp:refund'].href;
	// 			httpMethod = 'POST'; //NOSONAR
	// 			actionPayload = {
	// 				amount: {
	// 					currencyCode: order.curr_code.toUpperCase(),
	// 					value: Math.round(refundAmount * 100), // Convert to smallest currency unit
	// 				},
	// 			};
	// 		} else if (paymentLinks['cnp:partial-refund']) {
	// 			// Partial refund is available
	// 			actionType = 'partial-refund';
	// 			actionUrl = paymentLinks['cnp:partial-refund'].href;
	// 			httpMethod = 'POST'; //NOSONAR
	// 			actionPayload = {
	// 				amount: {
	// 					currencyCode: order.curr_code.toUpperCase(),
	// 					value: Math.round(refundAmount * 100), // Convert to smallest currency unit
	// 				},
	// 			};
	// 		} else {
	// 			// No refund/cancel actions available
	// 			const availableActions = Object.keys(paymentLinks).join(', ');
	// 			const captureActions = payment._embedded?.['cnp:capture']?.[0]?._links
	// 				? Object.keys(payment._embedded['cnp:capture'][0]._links).join(', ')
	// 				: 'none';

	// 			return {
	// 				success: false,
	// 				message: `No refund or cancel actions available. Payment state: ${payment.state}. Available payment actions: ${availableActions}. Available capture actions: ${captureActions}`,
	// 				acquirer_down: false,
	// 				error_code: 'NO_REFUND_ACTION_AVAILABLE',
	// 				status_code: 'REFUND_NOT_ALLOWED',
	// 				raw_response: {
	// 					payment_state: payment.state,
	// 					available_payment_actions: availableActions,
	// 					available_capture_actions: captureActions,
	// 					order_status: orderStatus,
	// 				},
	// 			};
	// 		}

	// 		// Step 3: Execute the appropriate action
	// 		const actionOptions = {
	// 			headers: {
	// 				'Content-Type': 'application/vnd.ni-payment.v2+json',
	// 				Accept: 'application/vnd.ni-payment.v2+json',
	// 				Authorization: `Bearer ${tokenData.access_token}`,
	// 			},
	// 			metadata: {
	// 				reqId,
	// 				order,
	// 				name: AcqName.ngenius,
	// 				type: Type.seamless,
	// 				steps: actionType === 'cancel' ? Steps.cancelOrder : Steps.refundOrder,
	// 				evaluateResponse: (responseData) => {
	// 					const isSuccess =
	// 						responseData &&
	// 						(responseData.state === 'REFUNDED' ||
	// 							responseData.state === 'CANCELLED' ||
	// 							responseData.state === 'REVERSED' ||
	// 							responseData.state === 'PARTIALLY_REFUNDED' ||
	// 							responseData.state === 'VOID');
	// 					return {
	// 						customStatusCode: isSuccess ? StepStatus.REFUND_SUCCESS : StepStatus.REFUND_FAILED,
	// 					};
	// 				},
	// 			},
	// 		};

	// 		let actionResponseResult;
	// 		// Use appropriate HTTP method based on action type
	// 		if (actionPayload) {
	// 			if (httpMethod === 'POST') {
	// 				actionResponseResult = await axios.post(actionUrl, actionPayload, actionOptions);
	// 			} else if (httpMethod === 'PUT') {
	// 				actionResponseResult = await axios.put(actionUrl, actionPayload, actionOptions);
	// 			}
	// 		} else {
	// 			if (httpMethod === 'PUT') {
	// 				//NOSONAR
	// 				actionResponseResult = await axios.put(actionUrl, null, actionOptions);
	// 			} else {
	// 				actionResponseResult = await axios.post(actionUrl, null, actionOptions);
	// 			}
	// 		}
	// 		const actionResult = actionResponseResult.data;

	// 		// Step 4: Process the response based on action type and result
	// 		if (actionResult) {
	// 			let status_code;
	// 			let isSuccess = false;
	// 			let message = '';

	// 			// Check if we have a state in the response
	// 			if (actionResult.state) {
	// 				// Fetch XlsPoints data to check if redemption needs to be cancelled
	// 				xlsPointsData = await XlsPoints.findOne({ orderId: order._id }).lean();
	// 				const fullMerchantInfo =
	// 					order.merchantInfo ||
	// 					(await Merchant.findById(order.merchant.id, {
	// 						acquirers: 1,
	// 						credentials: 1,
	// 						mid: 1,
	// 						name: 1,
	// 						password: 1,
	// 						aes_salt: 1,
	// 						cancel_reedem_api: 1,
	// 						cancel_reedem_api_headers: 1,
	// 						cancel_reedem_api_body: 1,
	// 						oauth2_config: 1,
	// 						token_api: 1,
	// 						token_storage: 1,
	// 					}).lean());
	// 				if (
	// 					['REFUNDED', 'CANCELLED', 'REVERSED', 'VOID'].includes(actionResult.state) &&
	// 					isFullAmount &&
	// 					xlsPointsData &&
	// 					xlsPointsData?.IsRedeem === true
	// 				) {
	// 					// Call Cancel Redemption API
	// 					// Get full merchant info

	// 					// Get refId from XlsPoints data (should be stored during redemption)
	// 					const refId = xlsPointsData.refId || '';

	// 					if (refId) {
	// 						const cancelRedeemResponse = await this.callCancelRedeemAPI(order, refId, fullMerchantInfo);

	// 						// Only update cancel_points if cancellation succeeded
	// 						if (cancelRedeemResponse.success && cancelRedeemResponse.data?.isRedeemCanceled === 'Yes') {
	// 							await RefundModel.findOneAndUpdate(
	// 								{ trans_id: order.trans_id },
	// 								{ $set: { cancel_points: order.cancel_points } },
	// 								{ sort: { createdAt: -1 }, new: true }
	// 							);
	// 							await extraLogger(reqId, order, { cancelRedeemResponse }, 'ENBD_Cancel_Redeem_Success');
	// 						} else {
	// 							// Log failure but don't block refund
	// 							await extraLogger(
	// 								reqId,
	// 								order,
	// 								{
	// 									cancelRedeemResponse,
	// 									error: 'Cancel redemption failed',
	// 									statuscode: cancelRedeemResponse.data?.statuscode,
	// 								},
	// 								'ENBD_Cancel_Redeem_Failed',
	// 								'ERROR'
	// 							);
	// 						}
	// 					} else {
	// 						await extraLogger(
	// 							reqId,
	// 							order,
	// 							{ message: 'Cannot cancel redemption - refId not found in XlsPoints data', xlsPointsData },
	// 							'ENBD_Cancel_Redeem_Warning',
	// 							'ERROR'
	// 						);
	// 					}
	// 				} else if (order.cancel_points < xlsPointsData.numberofpointsredeemed && xlsPointsData?.IsRedeem === true) {
	// 					// Note: For partial refunds, we don't cancel redemption, just store the points value
	// 					await RefundModel.findOneAndUpdate(
	// 						{ trans_id: order.trans_id },
	// 						{ $set: { cancel_points: order.cancel_points } },
	// 						{ sort: { createdAt: -1 }, new: true }
	// 					);
	// 					extraLogger(
	// 						reqId,
	// 						order,
	// 						{
	// 							message: 'Partial refund - updated cancel_points in refund record',
	// 							refundAmount,
	// 							orderAmount: order.amount,
	// 							usedPoints,
	// 							pointsToCancel: xlsPointsData.used,
	// 							trans_id: order.trans_id,
	// 						},
	// 						'ENBD_Partial_Refund_Points_Updated',
	// 						'INFO'
	// 					);
	// 				}
	// 				// Map the response states to our status codes
	// 				switch (actionResult.state) {
	// 					case 'REFUNDED':
	// 						status_code = 'REFUNDED';
	// 						isSuccess = true;
	// 						message = 'Refund successful';
	// 						break;
	// 					case 'CANCELLED':
	// 					case 'VOID':
	// 					case 'REVERSED':
	// 						status_code = 'REFUND_SUCCESS'; // Treat cancel/void/reversed as successful refund
	// 						isSuccess = true;
	// 						message = 'Cancel/Void/Reversed successful';
	// 						break;
	// 					case 'PARTIALLY_REFUNDED':
	// 						status_code = 'PARTIAL_REFUNDED';
	// 						isSuccess = true;
	// 						message = 'Partial refund successful';
	// 						break;
	// 					case 'PENDING':
	// 						status_code = 'REFUND_PENDING';
	// 						isSuccess = true;
	// 						message = 'Refund/Cancel pending';
	// 						break;
	// 					case 'FAILED':
	// 						status_code = 'REFUND_FAILED';
	// 						isSuccess = false; //NOSONAR
	// 						message = 'Refund/Cancel failed';
	// 						break;
	// 					default:
	// 						status_code = 'REFUND_PENDING'; // Default to pending for unknown states
	// 						isSuccess = true;
	// 						message = `${actionType} completed with state: ${actionResult.state}`;
	// 						break;
	// 				}
	// 			} else {
	// 				// If no state, check for success indicators
	// 				if (actionResult.reference || actionResult.orderReference) {
	// 					//NOSONAR
	// 					status_code = 'REFUND_SUCCESS';
	// 					isSuccess = true;
	// 					message = `${actionType.charAt(0).toUpperCase() + actionType.slice(1)} completed successfully`;
	// 				} else {
	// 					status_code = 'REFUND_FAILED';
	// 					isSuccess = false; //NOSONAR
	// 					message = `${actionType} failed - no reference returned`;
	// 				}
	// 			}

	// 			return {
	// 				success: isSuccess,
	// 				status_code: status_code,
	// 				refundid: actionResult.reference || actionResult.orderReference || actionResult._id,
	// 				payment_ref: actionResult.reference || actionResult.orderReference || actionResult._id,
	// 				payment_id: order.trans_id,
	// 				message: message,
	// 				cancel_points: xlsPointsData?.numberofpointsredeemed || 0, // ADD THIS
	// 				raw_response: actionResult,
	// 				payment_gateway_response: {
	// 					supplier_id: actionResult.reference || actionResult.orderReference || actionResult._id || '',
	// 					sub_supplier_id: '',
	// 					created: actionResult.updateDateTime || new Date().toISOString(),
	// 					action_type: actionType,
	// 					original_state: actionResult.state || 'UNKNOWN',
	// 				},
	// 				action_performed: actionType,
	// 				original_payment_state: payment.state,
	// 				http_method_used: httpMethod,
	// 			};
	// 		} else {
	// 			return {
	// 				success: false,
	// 				message: `${actionType} failed - no response data`,
	// 				acquirer_down: false,
	// 				error_code: `${actionType.toUpperCase()}_FAILED`,
	// 				status_code: 'REFUND_FAILED',
	// 				raw_response: actionResult || {}, //NOSONAR
	// 				action_performed: actionType,
	// 				original_payment_state: payment.state,
	// 				http_method_used: httpMethod,
	// 			};
	// 		}
	// 	} catch (err) {
	// 		console.error('Ngenius SL refund/cancel error:', err);

	// 		// Enhanced error handling with detailed response data
	// 		const acquirerDown = err.isAxiosError && !err.response;
	// 		let message = 'Unknown Ngenius SL refund error';
	// 		let errorCode = 'UNKNOWN_ERROR';
	// 		let statusCode = 'REFUND_FAILED';

	// 		if (err.response?.data) {
	// 			console.error('Ngenius SL API Error Details:', JSON.stringify(err.response.data, null, 2));

	// 			// Parse specific error messages from NGenius API
	// 			if (err.response.data.message) {
	// 				message = err.response.data.message;
	// 			} else if (err.response.data.errors && Array.isArray(err.response.data.errors)) {
	// 				message = err.response.data.errors.map((error) => error.message || error).join(', ');
	// 			} else if (typeof err.response.data === 'string') {
	// 				message = err.response.data;
	// 			}

	// 			errorCode = err.response.data.errorCode || err.response.status;

	// 			// Handle specific error scenarios
	// 			if (err.response.status === 400) {
	// 				statusCode = 'REFUND_FAILED'; //NOSONAR
	// 				message = 'Bad request: ' + message;
	// 			} else if (err.response.status === 401) {
	// 				statusCode = 'REFUND_FAILED'; //NOSONAR
	// 				message = 'Authentication failed during refund';
	// 			} else if (err.response.status === 404) {
	// 				statusCode = 'REFUND_FAILED'; //NOSONAR
	// 				message = 'Transaction not found for refund';
	// 			} else if (err.response.status === 405) {
	// 				statusCode = 'REFUND_FAILED'; //NOSONAR
	// 				message = 'Method not allowed - check HTTP method and endpoint';
	// 			} else if (err.response.status === 409) {
	// 				statusCode = 'REFUND_FAILED'; //NOSONAR
	// 				message = 'Refund conflict - transaction may already be refunded';
	// 			}
	// 		} else if (err.message) {
	// 			message = err.message;

	// 			// Handle specific client-side errors
	// 			if (err.code === 'ERR_INVALID_URL') {
	// 				message = 'Invalid URL configuration for refund operation';
	// 				errorCode = 'INVALID_URL_CONFIG';
	// 			}
	// 		}

	// 		return {
	// 			success: false,
	// 			message,
	// 			acquirer_down: acquirerDown,
	// 			error_code: errorCode,
	// 			status_code: statusCode,
	// 			raw_response: err.response?.data || {},
	// 		};
	// 	}
	// }

	async refund(reqId, order, credential = null, refundAmount) {
		//NOSONAR
		try {
			const refundAmountForCheck = refundAmount / 100;
			const usedPoints = order.xlsPointsData?.numberofpointsredeemed || 0;
			const calculatedPreviousAmount = usedPoints * order.xlsPointsData?.ratio + refundAmountForCheck;
			const isFullAmount = order.amount === refundAmount && calculatedPreviousAmount === order.prev_amount / 100;
			let isCancelSuccess = false;
			let xlsPointsData = null;
			let cancelRedeemResponse = null;

			refundAmount = convertRefundAmount(refundAmount, AcqName.ngenius, Type.seamless);

			// Step 1: Get the current order status to determine available actions
			const statusResponse = await this.statusCheck(reqId, order, credential, undefined, false);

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
			let refundLink = null;
			let cancelLink = null;
			if (paymentLinks['cnp:refund']) {
				refundLink = paymentLinks['cnp:refund']?.href;
			}
			if (paymentLinks['cnp:cancel']) {
				cancelLink = paymentLinks['cnp:cancel']?.href;
			}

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

			const fullMerchantInfo =
				order.merchantInfo ||
				(await Merchant.findById(order.merchant.id, {
					acquirers: 1,
					credentials: 1,
					mid: 1,
					name: 1,
					password: 1,
					aes_salt: 1,
					cancel_reedem_api: 1,
					cancel_reedem_api_headers: 1,
					cancel_reedem_api_body: 1,
					oauth2_config: 1,
					token_api: 1,
					token_storage: 1,
				}).lean());

			// Calculate if refund amount is less than points value
			const pointsValue = (order.xlsPointsData?.used || 0) * (order.xlsPointsData?.ratio || 0);
			const isRefundLessThanPoints = refundAmount - pointsValue < 0;

			if (refundAmount === 0 && order.cancel_points > 0) {
				if (order.cancel_points === usedPoints && order.xlsPointsData.refId && !isCancelSuccess) {
					const cancelRedeemResponse = await this.callCancelRedeemAPI(
						order,
						order.xlsPointsData.refId,
						fullMerchantInfo
					);
					if (cancelRedeemResponse.success && cancelRedeemResponse.data?.isRedeemCanceled === 'Yes') {
						isCancelSuccess = true;
						// await RefundModel.findOneAndUpdate(
						//  { trans_id: order.trans_id },
						//  { $inc: { cancel_points: order.cancel_points } },
						//  { sort: { createdAt: -1 }, new: true }
						// );
						// await XlsPoints.updateOne(
						//  { orderId: order._id },
						//  {
						//    $set: {
						//      IsCancel: true,
						//    },
						//  }
						// );
						await extraLogger(reqId, order, { cancelRedeemResponse }, 'ENBD_Cancel_Redeem_Success');

						// Return a standard response for points-only cancellation
						return {
							success: true,
							status_code: 'REFUND_SUCCESS',
							refundid: order.xlsPointsData?.refId || null,
							payment_ref: order.xlsPointsData?.refId || null,
							payment_id: order.trans_id,
							cancel_points: order.cancel_points,
							requestID:
								cancelRedeemResponse.data?.requestID ||
								cancelRedeemResponse.raw_response?.requestID ||
								cancelRedeemResponse.requestID ||
								'',
							isCancelSuccess,
							message: 'Points cancellation successful',
							raw_response: cancelRedeemResponse.data || cancelRedeemResponse.raw_response || {},
							payment_gateway_response: {
								supplier_id: order.xlsPointsData?.refId || '',
								sub_supplier_id: '',
								created: new Date().toISOString(),
								action_type: 'points-cancel',
								original_state: payment.state || 'UNKNOWN',
							},
							action_performed: 'points-cancel',
							original_payment_state: payment.state,
							http_method_used: 'NONE',
						};
					} else {
						isCancelSuccess = false;
						// Log failure but don't block refund
						await extraLogger(
							reqId,
							order,
							{
								cancelRedeemResponse,
								error: 'Cancel redemption failed',
								statuscode: cancelRedeemResponse.data?.statuscode,
							},
							'ENBD_Cancel_Redeem_Failed',
							'ERROR'
						);
						try {
							await Order.updateOne(
								{ _id: order._id },
								{
									failure_reason: {
										source: cancelRedeemResponse.failure_source || 'ACQUIRER',
										code:
											cancelRedeemResponse.failure_code ||
											cancelRedeemResponse.data?.statuscode ||
											'CANCEL_REDEEM_FAILED',
										message:
											cancelRedeemResponse.failure_message ||
											cancelRedeemResponse.message ||
											'Cancel redemption failed',
										action: null,
										step: cancelRedeemResponse.failure_step || 'CANCEL_REDEEM',
										raw: {
											statuscode: cancelRedeemResponse.raw_response?.statuscode || null,
											lgstatuscode: cancelRedeemResponse.raw_response?.lgstatuscode || null,
											lgmessage: cancelRedeemResponse.raw_response?.lgmessage || null,
										},
									},
								}
							);
						} catch (_dbErr) {
							console.error('Failed to persist cancel redeem failure_reason to DB:', _dbErr);
						}

						// Return a standard failure response for points-only cancellation attempt
						return {
							success: false,
							status_code: 'REFUND_FAILED',
							refundid: order.xlsPointsData?.refId || null,
							payment_ref: order.xlsPointsData?.refId || null,
							payment_id: order.trans_id,
							cancel_points: order.cancel_points,
							requestID:
								cancelRedeemResponse.data?.requestID ||
								cancelRedeemResponse.raw_response?.requestID ||
								cancelRedeemResponse.requestID ||
								'',
							isCancelSuccess,
							message: 'Points cancellation failed',
							raw_response: cancelRedeemResponse.data || cancelRedeemResponse.raw_response || {},
							payment_gateway_response: {
								supplier_id: order.xlsPointsData?.refId || '',
								sub_supplier_id: '',
								created: new Date().toISOString(),
								action_type: 'points-cancel',
								original_state: payment.state || 'UNKNOWN',
							},
							action_performed: 'points-cancel',
							original_payment_state: payment.state,
							http_method_used: 'NONE',
						};
					}
				} else {
					isCancelSuccess = true;
					// await RefundModel.findOneAndUpdate(
					//  { trans_id: order.trans_id },
					//  { $set: { cancel_points: order.cancel_points } },
					//  { sort: { createdAt: -1 }, new: true }
					// );
					// await XlsPoints.updateOne(
					//  { orderId: order._id },
					//  {
					//    $set: {
					//      IsCancel: true,
					//    },
					//  }
					// );
					await extraLogger(
						reqId,
						order,
						{
							message: 'Partial refund - updated cancel_points in refund record',
							refundAmount,
							orderAmount: order.amount,
							usedPoints,
							pointsToCancel: order.xlsPointsData.used,
							trans_id: order.trans_id,
						},
						'ENBD_Partial_Refund_Points_Updated',
						'INFO'
					);

					// Return a standard response indicating points metadata updated (no acquirer refund invoked)
					return {
						success: true,
						status_code: 'REFUND_SUCCESS',
						refundid: order.xlsPointsData?.refId || null,
						payment_ref: order.xlsPointsData?.refId || null,
						payment_id: order.trans_id,
						cancel_points: order.cancel_points,
						isCancelSuccess,
						message: 'Points cancel not required; metadata updated',
						raw_response: {
							info: 'Points metadata updated without cancel API call',
							usedPoints,
							pointsToCancel: order.xlsPointsData?.used || 0,
						},
						payment_gateway_response: {
							supplier_id: order.xlsPointsData?.refId || '',
							sub_supplier_id: '',
							created: new Date().toISOString(),
							action_type: 'points-update',
							original_state: payment.state || 'UNKNOWN',
						},
						action_performed: 'points-update',
						original_payment_state: payment.state,
						http_method_used: 'NONE',
					};
				}
			}

			//FLOW -1: Handle points cancellation when:
			// 1. refundAmount is 0 and status is REFUNDED/REVERSED, OR
			// 2. refundAmount is less than the value of points used
			if (
				(refundAmount === 0 &&
					(statusResponse.status_code === 'REFUNDED' || statusResponse.status_code === 'REVERSED')) ||
				isRefundLessThanPoints
			) {
				console.log('FLOW-1 triggered for points cancellation');
				// Log which condition triggered FLOW-1
				const flow1Reason = isRefundLessThanPoints
					? 'Refund amount less than points value'
					: 'Refund amount is 0 with REFUNDED/REVERSED status';

				await extraLogger(
					reqId,
					order,
					{
						message: 'FLOW-1 triggered for points cancellation',
						reason: flow1Reason,
						refundAmount,
						pointsValue,
						statusCode: statusResponse.status_code,
						usedPoints,
						redeemPoints: order.cancel_points,
					},
					'ENBD_Flow1_Points_Cancellation_Started',
					'INFO'
				);

				if (order.cancel_points === usedPoints && order.xlsPointsData.refId && !isCancelSuccess) {
					console.log('Initiating full points cancellation via Cancel Redeem API');
					cancelRedeemResponse = await this.callCancelRedeemAPI(order, order.xlsPointsData.refId, fullMerchantInfo);
					if (cancelRedeemResponse.success && cancelRedeemResponse.data?.isRedeemCanceled === 'Yes') {
						isCancelSuccess = true;
						// await RefundModel.findOneAndUpdate(
						// 	{ trans_id: order.trans_id },
						// 	{ $inc: { cancel_points: order.cancel_points } },
						// 	{ sort: { createdAt: -1 }, new: true }
						// );
						// await XlsPoints.updateOne(
						// 	{ orderId: order._id },
						// 	{
						// 		$set: {
						// 			IsCancel: true,
						// 		},
						// 	}
						// );
						await extraLogger(reqId, order, { cancelRedeemResponse }, 'ENBD_Cancel_Redeem_Success');
					} else {
						isCancelSuccess = false;
						// Log failure but don't block refund
						await extraLogger(
							reqId,
							order,
							{
								cancelRedeemResponse,
								error: 'Cancel redemption failed',
								statuscode: cancelRedeemResponse.data?.statuscode,
							},
							'ENBD_Cancel_Redeem_Failed',
							'ERROR'
						);
						try {
							await Order.updateOne(
								{ _id: order._id },
								{
									failure_reason: {
										source: cancelRedeemResponse.failure_source || 'ACQUIRER',
										code:
											cancelRedeemResponse.failure_code ||
											cancelRedeemResponse.data?.statuscode ||
											'CANCEL_REDEEM_FAILED',
										message:
											cancelRedeemResponse.failure_message ||
											cancelRedeemResponse.message ||
											'Cancel redemption failed',
										action: null,
										step: cancelRedeemResponse.failure_step || 'CANCEL_REDEEM',
										raw: {
											statuscode: cancelRedeemResponse.raw_response?.statuscode || null,
											lgstatuscode: cancelRedeemResponse.raw_response?.lgstatuscode || null,
											lgmessage: cancelRedeemResponse.raw_response?.lgmessage || null,
										},
									},
								}
							);
						} catch (_dbErr) {
							console.error('Failed to persist cancel redeem failure_reason to DB:', _dbErr);
						}
					}
				} else {
					isCancelSuccess = true;
					// await RefundModel.findOneAndUpdate(
					// 	{ trans_id: order.trans_id },
					// 	{ $set: { cancel_points: order.cancel_points } },
					// 	{ sort: { createdAt: -1 }, new: true }
					// );
					// await XlsPoints.updateOne(
					// 	{ orderId: order._id },
					// 	{
					// 		$set: {
					// 			IsCancel: true,
					// 		},
					// 	}
					// );
					await extraLogger(
						reqId,
						order,
						{
							message: 'Partial refund - updated cancel_points in refund record',
							refundAmount,
							orderAmount: order.amount,
							usedPoints,
							pointsToCancel: order.xlsPointsData.used,
							trans_id: order.trans_id,
						},
						'ENBD_Partial_Refund_Points_Updated',
						'INFO'
					);
				}
			} else if (
				refundAmount === 0 &&
				(statusResponse.status_code === 'CAPTURED' || statusResponse.status_code === 'PURCHASED') &&
				order.amount === 100
			) {
				// Special case: refundAmount is 0 but we need to refund the full order.amount (100)
				// This happens when payment was made with full points, but we still need to process a refund
				await extraLogger(
					reqId,
					order,
					{
						message: 'Special refund case: refundAmount=0, order.amount=100, executing full refund',
						refundAmount,
						orderAmount: order.amount,
						paymentState: payment.state,
						availableLinks: Object.keys(paymentLinks),
					},
					'ENBD_Special_Refund_Case_Started',
					'INFO'
				);

				// Determine which refund action to use based on available links
				let refundActionUrl = null;
				let refundHttpMethod = 'POST';
				let refundPayload = null;
				let refundActionType = null;

				// Prepare refund amount as order.amount (100)
				const actualRefundAmount = order.amount;

				if (paymentLinks['cnp:cancel'] && actualRefundAmount === payment.amount.value / 100) {
					// Full cancel available
					refundActionType = 'cancel';
					refundActionUrl = paymentLinks['cnp:cancel'].href;
					refundHttpMethod = 'PUT';
					refundPayload = null;
				} else if (payment._embedded?.['cnp:capture']?.[0]?._links?.['cnp:refund']) {
					// Refund through capture
					refundActionType = 'refund';
					refundActionUrl = payment._embedded['cnp:capture'][0]._links['cnp:refund'].href;
					refundHttpMethod = 'POST';
					refundPayload = {
						amount: {
							currencyCode: order.curr_code.toUpperCase(),
							value: Math.round(actualRefundAmount),
						},
					};
				} else if (paymentLinks['cnp:refund']) {
					// Direct refund link
					refundActionType = 'refund';
					refundActionUrl = paymentLinks['cnp:refund'].href;
					refundHttpMethod = 'POST';
					refundPayload = {
						amount: {
							currencyCode: order.curr_code.toUpperCase(),
							value: Math.round(actualRefundAmount),
						},
					};
				} else if (paymentLinks['cnp:partial-refund']) {
					// Partial refund
					refundActionType = 'partial-refund';
					refundActionUrl = paymentLinks['cnp:partial-refund'].href;
					refundHttpMethod = 'POST';
					refundPayload = {
						amount: {
							currencyCode: order.curr_code.toUpperCase(),
							value: Math.round(actualRefundAmount),
						},
					};
				}

				if (!refundActionUrl) {
					await extraLogger(
						reqId,
						order,
						{
							message: 'No refund action available for special case',
							availableLinks: Object.keys(paymentLinks),
							paymentState: payment.state,
						},
						'ENBD_Special_Refund_No_Action',
						'ERROR'
					);
					// Continue with normal flow - don't block the entire refund process
				} else {
					// Execute the refund
					try {
						const refundOptions = {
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
								steps: refundActionType === 'cancel' ? Steps.cancelOrder : Steps.refundOrder,
								evaluateResponse: (responseData) => {
									const isSuccess =
										responseData &&
										(responseData.state === 'REFUNDED' ||
											responseData.state === 'CANCELLED' ||
											responseData.state === 'REVERSED' ||
											responseData.state === 'VOID');
									return {
										customStatusCode: isSuccess ? StepStatus.REFUND_SUCCESS : StepStatus.REFUND_FAILED,
									};
								},
							},
						};

						let specialRefundResult;
						if (order.status !== 'REFUNDED') {
							if (refundPayload) {
								if (refundHttpMethod === 'POST') {
									specialRefundResult = await axios.post(refundActionUrl, refundPayload, refundOptions);
								} else if (refundHttpMethod === 'PUT') {
									specialRefundResult = await axios.put(refundActionUrl, refundPayload, refundOptions);
								}
							} else {
								if (refundHttpMethod === 'PUT') {
									specialRefundResult = await axios.put(refundActionUrl, null, refundOptions);
								} else {
									specialRefundResult = await axios.post(refundActionUrl, null, refundOptions);
								}
							}
						} else {
							specialRefundResult = {
								data: {
									state: 'REVERSED',
								},
							};
							await extraLogger(
								reqId,
								order,
								{
									specialRefundData: {
										state: 'REVERSED',
									},
									message: 'Order already marked as REFUNDED - skipping special refund execution',
								},
								'ENBD_Special_Refund_Already_Refunded',
								'INFO'
							);
							return;
						}

						const specialRefundData = specialRefundResult.data;

						await extraLogger(
							reqId,
							order,
							{
								message: 'Special refund executed',
								refundActionType,
								refundHttpMethod,
								refundState: specialRefundData?.state,
								refundReference: specialRefundData?.reference,
							},
							'ENBD_Special_Refund_Executed',
							'INFO'
						);

						// Check if refund was successful
						if (
							specialRefundData &&
							(specialRefundData.state === 'REFUNDED' ||
								specialRefundData.state === 'CANCELLED' ||
								specialRefundData.state === 'REVERSED' ||
								specialRefundData.state === 'VOID')
						) {
							// Refund successful - now handle cancel redemption points
							const usedPoints = order.xlsPointsData?.numberofpointsredeemed || order.cancel_points || 0;

							if (order.cancel_points === usedPoints && order.xlsPointsData?.refId && !isCancelSuccess) {
								// Full refund with points - cancel redemption
								cancelRedeemResponse = await this.callCancelRedeemAPI(
									order,
									order.xlsPointsData.refId,
									fullMerchantInfo
								);

								if (cancelRedeemResponse.success && cancelRedeemResponse.data?.isRedeemCanceled === 'Yes') {
									isCancelSuccess = true;
									// await RefundModel.findOneAndUpdate(
									// 	{ trans_id: order.trans_id },
									// 	{ $set: { cancel_points: order.cancel_points } },
									// 	{ sort: { createdAt: -1 }, new: true }
									// );
									// await XlsPoints.updateOne(
									// 	{ orderId: order._id },
									// 	{
									// 		$set: {
									// 			IsCancel: true,
									// 		},
									// 	}
									// );
									await extraLogger(
										reqId,
										order,
										{ cancelRedeemResponse, specialRefundData },
										'ENBD_Special_Case_Cancel_Redeem_Success'
									);
								} else {
									isCancelSuccess = false;
									// Log failure but don't block refund
									await extraLogger(
										reqId,
										order,
										{
											cancelRedeemResponse,
											error: 'Cancel redemption failed in special case',
											statuscode: cancelRedeemResponse.data?.statuscode,
										},
										'ENBD_Special_Case_Cancel_Redeem_Failed',
										'ERROR'
									);
									try {
										await Order.updateOne(
											{ _id: order._id },
											{
												failure_reason: {
													source: cancelRedeemResponse.failure_source || 'ACQUIRER',
													code:
														cancelRedeemResponse.failure_code ||
														cancelRedeemResponse.data?.statuscode ||
														'CANCEL_REDEEM_FAILED',
													message:
														cancelRedeemResponse.failure_message ||
														cancelRedeemResponse.message ||
														'Cancel redemption failed',
													action: null,
													step: cancelRedeemResponse.failure_step || 'CANCEL_REDEEM',
													raw: {
														statuscode: cancelRedeemResponse.raw_response?.statuscode || null,
														lgstatuscode: cancelRedeemResponse.raw_response?.lgstatuscode || null,
														lgmessage: cancelRedeemResponse.raw_response?.lgmessage || null,
													},
												},
											}
										);
									} catch (_dbErr) {
										console.error('Failed to persist cancel redeem failure_reason to DB:', _dbErr);
									}
								}
							} else {
								isCancelSuccess = true;
								// Partial refund or no refId - just update cancel_points
								// await RefundModel.findOneAndUpdate(
								// 	{ trans_id: order.trans_id },
								// 	{ $set: { cancel_points: order.xlsPointsData?.numberofpointsredeemed || 0 } },
								// 	{ sort: { createdAt: -1 }, new: true }
								// );
								// await XlsPoints.updateOne(
								// 	{ orderId: order._id },
								// 	{
								// 		$set: {
								// 			IsCancel: true,
								// 		},
								// 	}
								// );
								await extraLogger(
									reqId,
									order,
									{
										message: 'Special case partial refund - updated cancel_points in refund record',
										refundAmount: actualRefundAmount,
										orderAmount: order.amount,
										usedPoints,
										pointsToCancel: order.xlsPointsData?.used || 0,
										trans_id: order.trans_id,
									},
									'ENBD_Special_Case_Partial_Refund_Points_Updated',
									'INFO'
								);
							}
						} else {
							// Refund failed or pending
							await extraLogger(
								reqId,
								order,
								{
									message: 'Special refund not successful',
									refundState: specialRefundData?.state,
									refundActionType,
								},
								'ENBD_Special_Refund_Not_Successful',
								'ERROR'
							);
						}
					} catch (specialRefundError) {
						await extraLogger(
							reqId,
							order,
							{
								message: 'Error executing special refund',
								error: specialRefundError.message,
								stack: specialRefundError.stack,
							},
							'ENBD_Special_Refund_Error',
							'ERROR'
						);
					}
				}
			}

			// VALIDATION: Check partial refund link availability before proceeding to Step 2
			if (refundAmount > 0 && refundAmount < order.amount) {
				await extraLogger(
					reqId,
					order,
					{
						message: 'Partial refund detected - validating available refund links',
						refundAmount,
						orderAmount: order.amount,
						availableLinks: Object.keys(paymentLinks),
						hasCancelLink: !!paymentLinks['cnp:cancel'],
						hasRefundLink: !!paymentLinks['cnp:refund'],
						hasCaptureRefundLink: !!payment._embedded?.['cnp:capture']?.[0]?._links?.['cnp:refund'],
						hasPartialRefundLink: !!paymentLinks['cnp:partial-refund'],
					},
					'ENBD_Partial_Refund_Link_Validation',
					'INFO'
				);

				// Check if ONLY cancel link is available (no refund links)
				const hasCancelOnly =
					paymentLinks['cnp:cancel'] &&
					!paymentLinks['cnp:refund'] &&
					!paymentLinks['cnp:partial-refund'] &&
					!payment._embedded?.['cnp:capture']?.[0]?._links?.['cnp:refund'];

				if (hasCancelOnly) {
					// Error: Cannot do partial refund with only cancel link
					await extraLogger(
						reqId,
						order,
						{
							message: 'Partial refund blocked - only cancel link available',
							refundAmount,
							orderAmount: order.amount,
							availableLinks: Object.keys(paymentLinks),
						},
						'ENBD_Partial_Refund_Cancel_Only_Error',
						'ERROR'
					);

					return {
						success: false,
						message: `Partial refund not allowed. Only cancel link is available which requires full amount refund. Requested: ${refundAmount}, Order Amount: ${order.amount}`,
						acquirer_down: false,
						error_code: 'PARTIAL_REFUND_NOT_SUPPORTED',
						status_code: 'REFUND_NOT_ALLOWED',
						raw_response: {
							refundAmount,
							orderAmount: order.amount,
							availableLinks: Object.keys(paymentLinks),
							reason: 'Only cancel link available - partial refund not possible',
						},
					};
				}

				// Validation passed - continue to Step 2 for execution
				await extraLogger(
					reqId,
					order,
					{
						message: 'Partial refund validation passed - proceeding to Step 2 execution',
						refundAmount,
						orderAmount: order.amount,
					},
					'ENBD_Partial_Refund_Validation_Passed',
					'INFO'
				);
			}

			// Step 2: Determine action based on available links
			let actionType = null;
			let actionUrl = null;
			let actionPayload = null;
			let httpMethod = 'POST'; //NOSONAR

			if (paymentLinks['cnp:cancel'] && (refundAmount === 0 ? 100 : refundAmount) === payment.amount.value) {
				// Cancel is available - typically for authorized but not captured payments
				// Use PUT method for cancel as per your Postman example
				actionType = 'cancel';
				actionUrl = paymentLinks['cnp:cancel'].href;
				httpMethod = 'PUT';
				actionPayload = null; //NOSONAR
			} else if (payment._embedded?.['cnp:capture']?.[0]?._links?.['cnp:refund']) {
				// Refund is available through capture - for captured/settled payments
				actionType = 'refund';
				actionUrl = payment._embedded['cnp:capture'][0]._links['cnp:refund'].href;
				httpMethod = 'POST'; //NOSONAR
				actionPayload = {
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Math.round(refundAmount), // Convert to smallest currency unit
					},
				};
			} else if (paymentLinks['cnp:refund']) {
				// Direct refund link available
				actionType = 'refund';
				actionUrl = paymentLinks['cnp:refund'].href;
				httpMethod = 'POST'; //NOSONAR
				actionPayload = {
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Math.round(refundAmount), // Convert to smallest currency unit
					},
				};
			} else if (paymentLinks['cnp:partial-refund']) {
				// Partial refund is available
				actionType = 'partial-refund';
				actionUrl = paymentLinks['cnp:partial-refund'].href;
				httpMethod = 'POST'; //NOSONAR
				actionPayload = {
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Math.round(refundAmount), // Convert to smallest currency unit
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
			if (order.status !== 'REFUNDED') {
				if (actionPayload) {
					if (httpMethod === 'POST') {
						actionResponseResult = await axios.post(actionUrl, actionPayload, actionOptions);
					} else if (httpMethod === 'PUT') {
						actionResponseResult = await axios.put(actionUrl, actionPayload, actionOptions);
					}
				} else {
					if (httpMethod === 'PUT') {
						//NOSONAR
						actionResponseResult = await axios.put(actionUrl, null, actionOptions);
					} else {
						actionResponseResult = await axios.post(actionUrl, null, actionOptions);
					}
				}
			} else {
				// Order is already marked as REFUNDED in our system.
				// In this scenario we should NOT hit acquirer refund/cancel APIs again.
				// However, the service layer will still call this method and may create
				// a new refund record based on the response we return.
				//
				// To avoid losing important details (acq_refund_id, raw_response),
				// try to fetch the latest existing refund record for this trans_id and
				// reuse its raw_response when building actionResult.
				let existingRefund = null;
				try {
					existingRefund = await RefundModel.findOne({ trans_id: order.trans_id }).sort({ createdAt: -1 }).lean();
				} catch (findErr) {
					await extraLogger(
						reqId,
						order,
						{
							message: 'Error fetching existing refund record while order already REFUNDED',
							trans_id: order.trans_id,
							error: findErr.message,
						},
						'ENBD_Refund_Already_Refunded_ExistingRefund_Fetch_Error',
						'ERROR'
					);
				}

				if (existingRefund && existingRefund.raw_response && typeof existingRefund.raw_response === 'object') {
					// Reuse the original acquirer response so that any subsequent
					// service-layer persistence keeps the same acq_refund_id and
					// detailed raw_response instead of a minimal synthetic object.
					const existingRaw = existingRefund.raw_response;
					const existingState = existingRaw.state || 'REVERSED';
					actionResponseResult = {
						data: {
							...existingRaw,
							state: existingState,
						},
					};
				} else {
					// Fallback to previous behaviour if no existing refund is found.
					actionResponseResult = {
						data: { state: 'REVERSED' }, //NOSONAR
					};
				}
				await extraLogger(
					reqId,
					order,
					{
						actionResponseData: actionResponseResult.data,
						message: 'Order already marked as REFUNDED - skipping refund/cancel execution',
					},
					'ENBD_Refund_Already_Refunded',
					'INFO'
				);
			}
			const actionResult = actionResponseResult.data;

			// Step 4: Process the response based on action type and result
			if (actionResult) {
				let status_code;
				let isSuccess = false;
				let message = '';

				// Check if we have a state in the response
				if (actionResult.state) {
					// Fetch XlsPoints data to check if redemption needs to be cancelled
					xlsPointsData = await XlsPoints.findOne({ orderId: order._id }).lean();
					const fullMerchantInfo =
						order.merchantInfo ||
						(await Merchant.findById(order.merchant.id, {
							acquirers: 1,
							credentials: 1,
							mid: 1,
							name: 1,
							password: 1,
							aes_salt: 1,
							cancel_reedem_api: 1,
							cancel_reedem_api_headers: 1,
							cancel_reedem_api_body: 1,
							oauth2_config: 1,
							token_api: 1,
							token_storage: 1,
						}).lean());

					// NEW LOGIC: Check if refund amount equals order amount (full refund)
					const isFullRefundByAmount = refundAmount === order.amount;

					// Handle points cancellation for BOTH:
					// 1. isFullAmount (original calculation based on prev_amount)
					// 2. isFullRefundByAmount (new check: refundAmount === order.amount)
					if (
						['REFUNDED', 'CANCELLED', 'REVERSED', 'VOID'].includes(actionResult.state) &&
						(isFullAmount || isFullRefundByAmount) &&
						xlsPointsData &&
						xlsPointsData?.IsRedeem === true
					) {
						// Log which condition triggered
						await extraLogger(
							reqId,
							order,
							{
								message: 'Full refund detected - processing points cancellation',
								isFullAmount,
								isFullRefundByAmount,
								refundAmount,
								orderAmount: order.amount,
								actionResultState: actionResult.state,
							},
							'ENBD_Full_Refund_Points_Processing',
							'INFO'
						);

						// Get refId from XlsPoints data (should be stored during redemption)
						const refId = order.xlsPointsData?.refId || xlsPointsData.refId || '';

						if (refId && !isCancelSuccess) {
							cancelRedeemResponse = await this.callCancelRedeemAPI(order, refId, fullMerchantInfo);

							// Only update cancel_points if cancellation succeeded
							if (cancelRedeemResponse.success && cancelRedeemResponse.data?.isRedeemCanceled === 'Yes') {
								isCancelSuccess = true;
								// await RefundModel.findOneAndUpdate(
								// 	{ trans_id: order.trans_id },
								// 	{ $set: { cancel_points: xlsPointsData.numberofpointsredeemed || order.cancel_points } },
								// 	{ sort: { createdAt: -1 }, new: true }
								// );
								// await XlsPoints.updateOne(
								// 	{ orderId: order._id },
								// 	{
								// 		$set: {
								// 			IsCancel: true,
								// 		},
								// 	}
								// );
								await extraLogger(
									reqId,
									order,
									{
										cancelRedeemResponse,
										refundType: isFullRefundByAmount ? 'Full by amount' : 'Full by calculation',
									},
									'ENBD_Cancel_Redeem_Success'
								);
							} else {
								isCancelSuccess = false;
								// Log failure but don't block refund
								await extraLogger(
									reqId,
									order,
									{
										cancelRedeemResponse,
										error: 'Cancel redemption failed',
										statuscode: cancelRedeemResponse.data?.statuscode,
									},
									'ENBD_Cancel_Redeem_Failed',
									'ERROR'
								);
								try {
									await Order.updateOne(
										{ _id: order._id },
										{
											failure_reason: {
												source: cancelRedeemResponse.failure_source || 'ACQUIRER',
												code:
													cancelRedeemResponse.failure_code ||
													cancelRedeemResponse.data?.statuscode ||
													'CANCEL_REDEEM_FAILED',
												message:
													cancelRedeemResponse.failure_message ||
													cancelRedeemResponse.message ||
													'Cancel redemption failed',
												action: null,
												step: cancelRedeemResponse.failure_step || 'CANCEL_REDEEM',
												raw: {
													statuscode: cancelRedeemResponse.raw_response?.statuscode || null,
													lgstatuscode: cancelRedeemResponse.raw_response?.lgstatuscode || null,
													lgmessage: cancelRedeemResponse.raw_response?.lgmessage || null,
												},
											},
										}
									);
								} catch (_dbErr) {
									console.error('Failed to persist cancel redeem failure_reason to DB:', _dbErr);
								}
							}
						} else {
							isCancelSuccess = false;
							await extraLogger(
								reqId,
								order,
								{ message: 'Cannot cancel redemption - refId not found in XlsPoints data', xlsPointsData },
								'ENBD_Cancel_Redeem_Warning',
								'ERROR'
							);
						}
					} else if (
						['REFUNDED', 'CANCELLED', 'REVERSED', 'VOID', 'PARTIALLY_REFUNDED'].includes(actionResult.state) &&
						!isFullAmount &&
						!isFullRefundByAmount &&
						xlsPointsData &&
						xlsPointsData?.IsRedeem === true
					) {
						// Partial refund - check if we need to cancel redemption or just update points
						const usedPointsPartial = xlsPointsData.numberofpointsredeemed || 0;

						// Check if we need to cancel redemption (full points used) or just update
						if (order.cancel_points === usedPointsPartial && xlsPointsData.refId && !isCancelSuccess) {
							// Full points cancellation even for partial refund
							cancelRedeemResponse = await this.callCancelRedeemAPI(order, xlsPointsData.refId, fullMerchantInfo);
							if (cancelRedeemResponse.success && cancelRedeemResponse.data?.isRedeemCanceled === 'Yes') {
								isCancelSuccess = true;
								// await RefundModel.findOneAndUpdate(
								// 	{ trans_id: order.trans_id },
								// 	{ $set: { cancel_points: xlsPointsData.numberofpointsredeemed } },
								// 	{ sort: { createdAt: -1 }, new: true }
								// );
								// await XlsPoints.updateOne(
								// 	{ orderId: order._id },
								// 	{
								// 		$set: {
								// 			IsCancel: true,
								// 		},
								// 	}
								// );
								await extraLogger(
									reqId,
									order,
									{ cancelRedeemResponse, actionResult },
									'ENBD_Partial_Refund_Cancel_Redeem_Success'
								);
							} else {
								isCancelSuccess = false;
								// Log failure but don't block refund
								await extraLogger(
									reqId,
									order,
									{
										cancelRedeemResponse,
										error: 'Cancel redemption failed during partial refund',
										statuscode: cancelRedeemResponse.data?.statuscode,
									},
									'ENBD_Partial_Refund_Cancel_Redeem_Failed',
									'ERROR'
								);
								try {
									await Order.updateOne(
										{ _id: order._id },
										{
											failure_reason: {
												source: cancelRedeemResponse.failure_source || 'ACQUIRER',
												code:
													cancelRedeemResponse.failure_code ||
													cancelRedeemResponse.data?.statuscode ||
													'CANCEL_REDEEM_FAILED',
												message:
													cancelRedeemResponse.failure_message ||
													cancelRedeemResponse.message ||
													'Cancel redemption failed',
												action: null,
												step: cancelRedeemResponse.failure_step || 'CANCEL_REDEEM',
												raw: {
													statuscode: cancelRedeemResponse.raw_response?.statuscode || null,
													lgstatuscode: cancelRedeemResponse.raw_response?.lgstatuscode || null,
													lgmessage: cancelRedeemResponse.raw_response?.lgmessage || null,
												},
											},
										}
									);
								} catch (_dbErr) {
									console.error('Failed to persist cancel redeem failure_reason to DB:', _dbErr);
								}
							}
						} else {
							isCancelSuccess = true;
							// Just update cancel_points without API call
							// await RefundModel.findOneAndUpdate(
							// 	{ trans_id: order.trans_id },
							// 	{ $set: { cancel_points: xlsPointsData.numberofpointsredeemed || order.cancel_points } },
							// 	{ sort: { createdAt: -1 }, new: true }
							// );
							// await XlsPoints.updateOne(
							// 	{ orderId: order._id },
							// 	{
							// 		$set: {
							// 			IsCancel: true,
							// 			cancel_points: xlsPointsData.numberofpointsredeemed || order.cancel_points,
							// 		},
							// 	}
							// );
							await extraLogger(
								reqId,
								order,
								{
									message: 'Partial refund - updated cancel_points without API call',
									refundAmount,
									orderAmount: order.amount,
									usedPoints: usedPointsPartial,
									trans_id: order.trans_id,
								},
								'ENBD_Partial_Refund_Points_Updated',
								'INFO'
							);
						}
					}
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
							isSuccess = false; //NOSONAR
							message = 'Refund/Cancel failed';
							break;
						default:
							status_code = 'REFUND_PENDING'; // Default to pending for unknown states
							isSuccess = true;
							message = `${actionType} completed with state: ${actionResult.state}`;
							break;
					}

					// Check if xlsPointsData indicates partial refund based on cancel_points vs used points
					if (xlsPointsData && xlsPointsData.cancel_points < xlsPointsData.used) {
						status_code = 'PARTIAL_REFUNDED';
						isSuccess = true;
						message = 'Partial refund - cancel_points less than used points';
					}
				} else {
					// If no state, check for success indicators
					if (actionResult.reference || actionResult.orderReference) {
						//NOSONAR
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
					cancel_points: order.cancel_points,
					isCancelSuccess,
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
					requestID: cancelRedeemResponse?.data?.requestID || '',
				};
			} else {
				return {
					success: false,
					message: `${actionType} failed - no response data`,
					acquirer_down: false,
					isCancelSuccess,
					error_code: `${actionType.toUpperCase()}_FAILED`,
					status_code: 'REFUND_FAILED',
					raw_response: actionResult || {}, //NOSONAR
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
					statusCode = 'REFUND_FAILED'; //NOSONAR
					message = 'Bad request: ' + message;
				} else if (err.response.status === 401) {
					statusCode = 'REFUND_FAILED'; //NOSONAR
					message = 'Authentication failed during refund';
				} else if (err.response.status === 404) {
					statusCode = 'REFUND_FAILED'; //NOSONAR
					message = 'Transaction not found for refund';
				} else if (err.response.status === 405) {
					statusCode = 'REFUND_FAILED'; //NOSONAR
					message = 'Method not allowed - check HTTP method and endpoint';
				} else if (err.response.status === 409) {
					statusCode = 'REFUND_FAILED'; //NOSONAR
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
		//NOSONAR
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

			// EPP via UL NSL: UrbanLedger's N-Genius outlet sends its webhook here with
			// merchantDefinedData.transactionId = UL's transactionId, which the UL NSL status
			// check stores as temp_order_id. Keep the N-Genius order reference on that order.
			const ulTransactionId = webhookOrder.merchantDefinedData?.transactionId;
			if (typeof ulTransactionId === 'string' && ulTransactionId && orderReference) {
				const eppUpdate = await Order.updateOne(
					{ temp_order_id: ulTransactionId },
					{ ul_acquirer_transaction_id: orderReference }
				);
				// Matched → acknowledge with 200 and stop here: the payment's status is owned by
				// the UL webhook / status check, not this one. isTestWebhook is the flag
				// handleAcquirerWebHook answers 200 for without running webhookCallAndUpdate.
				// No match yet (UL status check hasn't stored temp_order_id) → fall through, so
				// the non-2xx makes N-Genius retry.
				if (eppUpdate.matchedCount > 0) {
					return {
						success: true,
						isTestWebhook: true,
						message: 'EPP flow webhook accepted',
						acqName: acquirerName,
						ul_transaction_id: ulTransactionId,
						ul_acquirer_transaction_id: orderReference,
						webhook_event: event,
					};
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

			// Extract failure details from webhook payload when payment failed
			const webhookPayment = webhookOrder._embedded?.payment?.[0] || {};
			let webhookFailureDetails = {};
			if (statusCode === 'FAIL') {
				const whAuthResponse = webhookPayment.authResponse || {};
				const whErrors = webhookPayment.errors || webhookPayment.error || [];
				const whResponseCode =
					whAuthResponse.responseCode || whAuthResponse.resultCode || whAuthResponse.cvvResponseCode || null;
				const whErrMsg =
					Array.isArray(whErrors) && whErrors.length > 0
						? whErrors.map((e) => e.message || e.reason || JSON.stringify(e)).join('; ')
						: null;
				const whDescribe = ngenius_describe_failure(whResponseCode, webhookPayment.state);
				let whFailMsg =
					whErrMsg || whAuthResponse.resultMessage || whDescribe?.message || `NGenius payment ${statusCode}`;
				// Use specific step name matching statusCheck() logic
				const wh3dsStatus = webhookPayment['3ds']?.status || webhookPayment.threeDSDetails?.status || null;
				const whFailStep =
					wh3dsStatus && wh3dsStatus !== 'SUCCESS' ? '3DS' : whResponseCode ? 'AUTHORIZATION' : 'PAYMENT';

				// Append 3DS2 summaryText if present in the webhook payload (provides issuer context).
				const whSummaryText = webhookPayment['3ds2']?.summaryText;
				if (whSummaryText) {
					whFailMsg = `${whFailMsg} - ${whSummaryText}`;
				}

				webhookFailureDetails = {
					failure_source: 'ACQUIRER',
					failure_code: whResponseCode || webhookPayment.state || statusCode,
					failure_message: whFailMsg,
					failure_action: whDescribe?.action || null,
					failure_step: whFailStep,
				};
			}

			// const updatedOrder = await Order.findOneAndUpdate({ _id: order._id }, updateData, { new: true, lean: true });

			return {
				success: true,
				order: order,
				status_code: statusCode,
				amount: amount?.value || order.amount || '',
				transaction_id: order.trans_id,
				pay_id: transactionId || orderReference || orderId || '',
				req_body: body,
				acqName: acquirerName,
				message: 'NGenius SL webhook processed successfully',
				webhook_event: event,
				event: event,
				transaction_state: transactionState,
				updated_fields: Object.keys(updateData),
				...webhookFailureDetails,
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

	async callThreeDSRedirect(reqId, order, args = {}) {
		try {
			let credential = order.acquirer_info || args.merchantDetails?.acquirer_info || null;
			const baseUrl = credential?.CREATE_URL || credential?.BASE_URL;
			const outletId = credential?.OUTLET_REF || credential?.OUTLET_ID;
			const orderId = order.acquirer_transaction_id; // Should be the order reference
			const paymentId = order.temp_order_id || ''; // You may need to pass this in args

			const orderData = {
				_id: order._id,
				trans_id: order.trans_id,
				curr_code: order.curr_code,
				amount: Number(order.amount), // Convert back to major currency unit
				// card_number: '4093191766216474',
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

			const threeDSUrl = `${baseUrl}/transactions/outlets/${outletId}/orders/${orderId}/payments/${paymentId}/card/3ds2/authentications`;
			let threeDSCompInd = 'Y';

			return await this.handle3DSAuthentication(
				reqId,
				order,
				orderData,
				threeDSUrl,
				credential,
				order.acquirer_transaction_id,
				paymentId,
				threeDSCompInd
			);
		} catch (error) {
			return { success: false };
		}
	}
}

module.exports = { NgeniusSeamlessClient };
