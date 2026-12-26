const crypto = require('crypto');

const { appUrl, environment, ngeniusSdkUrl } = require('../../../../../config.js');
const ConfigSettings = require('../../../../../database/models/config_settings.js');
const Merchant = require('../../../../../database/models/merchant.js');
const MrtCardTokenDetails = require('../../../../../database/models/mrt_card_token_details.js');
const Order = require('../../../../../database/models/order.js');
const OrderLogs = require('../../../../../database/models/orderLogs.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { logType } = require('../../../../../shared/loggers/types.js');
const { extraLogger } = require('../../../../../shared/utils/logger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

/**
 * Saved-card journey steps (mrt_card_token_details.card_token_ni).
 *
 * One step per decision point, numbered so a whole payment can be read in order in Kibana:
 * which flow the customer took — redirect (merchant.scenario_1) or direct (merchant.scenario_2) —
 * and what happened at each hop. Filtering on "CARD_JOURNEY_" for one order gives the full story
 * without having to read the acquirer request/response logs around it.
 *
 * WARNING for anyone adding fields to these logs: maskSensitiveData masks a value when the FIELD
 * NAME matches token/name/key/cvv/expiry/pan/iv/month/year, so a flag called e.g. `has_ni_token`
 * is logged as "***". Keep journey field names clear of those words, and never put the card token,
 * PAN or CVV itself in a journey log — only what happened to it.
 */
const CardJourney = Object.freeze({
	FLOW_DECISION: 'CARD_JOURNEY_01_FLOW_DECISION',
	SAVED_CARD_LOOKUP: 'CARD_JOURNEY_02_SAVED_CARD_LOOKUP',
	PATH_DECISION: 'CARD_JOURNEY_03_CHARGE_PATH_DECISION',
	SAVED_CARD_UNUSABLE: 'CARD_JOURNEY_04_SAVED_CARD_UNUSABLE',
	SAVED_CARD_RESULT: 'CARD_JOURNEY_05_SAVED_CARD_CHARGE_RESULT',
	CHARGE_SUBMITTED: 'CARD_JOURNEY_06_CHARGE_SUBMITTED',
	THREE_DS: 'CARD_JOURNEY_07_3DS_CHALLENGE',
	FINAL_STATUS: 'CARD_JOURNEY_08_FINAL_STATUS',
	VAULT_UPDATE: 'CARD_JOURNEY_09_SAVED_CARD_VAULT_UPDATE',
});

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

/**
 * Encrypts the N-Genius-native card token (payment.savedCard.cardToken) before it's persisted to
 * MrtCardTokenDetails.card_token_ni — this token alone can charge the card (no CVV, per N-Genius's
 * recaptureCsc:false), so it's sensitive at rest the same way a raw PAN is.
 * Mirrors the AES-256-GCM pattern used elsewhere in the codebase for MstCardTokenDetails.enc_card_details
 * (see order/service.js), but with its own dedicated key/salt pair (config_settings.card_token_ni_AES256_algo_key
 * / _salt) rather than a per-merchant salt, since this token isn't merchant-specific card data.
 * @param {string} plainToken - The raw cardToken returned by N-Genius
 * @returns {Promise<string|null>} - Hex-encoded ciphertext, or null if the config keys aren't provisioned
 */
async function encryptCardTokenNi(plainToken) {
	const configKeys = await ConfigSettings.find();
	const { card_token_ni_AES256_algo_key: key, card_token_ni_AES256_algo_salt: salt } = configKeys[0] || {};
	if (!key || !salt) {
		console.error(
			'NGenius SL: card_token_ni_AES256_algo_key/salt not configured in config_settings — cannot encrypt card_token_ni'
		);
		return null;
	}
	try {
		const cipher = crypto.createCipheriv('aes-256-gcm', key, salt);
		let encrypted = cipher.update(plainToken, 'utf8', 'hex');
		encrypted += cipher.final('hex');
		return encrypted;
	} catch (err) {
		// Never let an encryption problem fail the status check itself — the caller skips the
		// persist when this returns null, and the payment result is unaffected.
		console.error('NGenius SL: card_token_ni encryption failed:', err.message);
		return null;
	}
}

/**
 * Decrypts a card_token_ni value read back from MrtCardTokenDetails into the real N-Genius cardToken.
 * Rows written before encryption was introduced hold the raw N-Genius token (base64, e.g.
 * "dG9rZW5pemVkUGFuLy92MS8v...") rather than hex ciphertext. Those are detected and returned as-is,
 * otherwise they would decrypt to an empty string and permanently force the raw-card fallback for
 * that saved card.
 * @param {string} storedToken - Hex ciphertext, or a legacy plaintext token, from card_token_ni
 * @returns {Promise<string|null>}
 */
async function decryptCardTokenNi(storedToken) {
	if (!storedToken) return null;

	// Hex ciphertext is always an even number of [0-9a-f] characters; an N-Genius token is base64
	// and so always contains characters outside that set.
	const isHexCiphertext = storedToken.length % 2 === 0 && /^[0-9a-f]+$/i.test(storedToken);
	if (!isHexCiphertext) {
		console.warn('NGenius SL: card_token_ni is stored unencrypted (legacy row) — using it as-is');
		return storedToken;
	}

	const configKeys = await ConfigSettings.find();
	const { card_token_ni_AES256_algo_key: key, card_token_ni_AES256_algo_salt: salt } = configKeys[0] || {};
	if (!key || !salt) {
		console.error(
			'NGenius SL: card_token_ni_AES256_algo_key/salt not configured in config_settings — cannot decrypt card_token_ni'
		);
		return null;
	}
	try {
		const decipher = crypto.createDecipheriv('aes-256-gcm', key, salt);
		return decipher.update(storedToken, 'hex', 'utf8') || null;
	} catch (err) {
		// Never let a bad stored value fail the whole payment — fall back to the raw-card flow.
		console.error('NGenius SL: card_token_ni decryption failed:', err.message);
		return null;
	}
}

class NgeniusstandardSeamlessClient extends IAcquirerClient {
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
		await extraLogger(
			reqId,
			order,
			{ paymentId, amount: amountObj, orderId: order.acquirer_transaction_id },
			`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Capture_Req`
		);
		try {
			const baseUrl = credential?.CREATE_URL || credential?.BASE_URL;
			const outletId = credential?.OUTLET_REF || credential?.OUTLET_ID;
			const orderId = order.acquirer_transaction_id;
			if (!baseUrl || !outletId || !orderId || !paymentId) {
				await extraLogger(
					reqId,
					order,
					{
						message: 'Missing required parameters for capture transaction',
						hasBaseUrl: Boolean(baseUrl),
						hasOutletId: Boolean(outletId),
						hasOrderId: Boolean(orderId),
						hasPaymentId: Boolean(paymentId),
					},
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Capture_Res`
				);
				return {
					success: false,
					message: 'Missing required parameters for capture transaction',
					acquirer_down: false,
				};
			}

			// Generate token
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				await extraLogger(
					reqId,
					order,
					{ message: tokenResult.message || 'Token generation failed for capture transaction.' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Capture_Res`
				);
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
			await extraLogger(
				reqId,
				order,
				{ state: resp.data?.state, reference: resp.data?.reference, orderReference: resp.data?.orderReference },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Capture_Res`
			);
			return {
				success: true,
				data: resp.data,
				message: 'Capture transaction successful',
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('Error in NGenius captureTransaction:', err);
			await extraLogger(
				reqId,
				order,
				{
					message: err.response?.data?.message || err.message || 'Capture transaction failed',
					statusCode: err.response?.status || null,
					errors: err.response?.data?.errors || [],
				},
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Capture_Error`
			);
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
						name: AcqName.ngeniusstandard,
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

			await extraLogger(
				reqId,
				{ trans_id: reqId },
				{ tokenReceived: Boolean(response.data?.access_token), expiresIn: response.data?.expires_in },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_GenerateToken_Res`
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

			await extraLogger(
				reqId,
				{ trans_id: reqId },
				{ message, statusCode: err.response?.status || null },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_GenerateToken_Error`
			);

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
		await extraLogger(
			reqId,
			orderData,
			{
				action: orderData.acq_action_mode || 'PURCHASE',
				amount: Number(orderData.amount),
				currency: orderData.curr_code,
				skip3DS: orderData.skip_3ds || false,
			},
			`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderOneStage_Req`
		);
		try {
			// Generate token first
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				await extraLogger(
					reqId,
					orderData,
					{ message: tokenResult.message || 'Token generation failed for payment creation.' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderOneStage_Res`
				);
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
				await extraLogger(
					reqId,
					orderData,
					{ message: 'Base URL not found in credentials for payment creation' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderOneStage_Res`
				);
				return {
					success: false,
					message: 'Base URL not found in credentials for payment creation',
					acquirer_down: false,
				};
			}

			if (!outletId) {
				await extraLogger(
					reqId,
					orderData,
					{ message: 'Outlet ID not found in credentials for payment creation' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderOneStage_Res`
				);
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
					name: AcqName.ngeniusstandard,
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
				await extraLogger(
					reqId,
					orderData,
					{
						state: payment.state,
						responseCode,
						failureMessage: failureMsg,
						orderReference: payment.orderReference,
						reference: payment.reference,
					},
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderOneStage_Res`
				);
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
			await extraLogger(
				reqId,
				orderData,
				{
					state: response.data?.state,
					reference: response.data?.reference,
					orderReference: response.data?.orderReference,
					threeDSRequired: Boolean(
						response.data?._links?.['cnp:3ds'] || response.data?._links?.['cnp:3ds2-authentication']
					),
				},
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderOneStage_Res`
			);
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
			await extraLogger(
				reqId,
				orderData,
				{ message: errMsg, errorCode: errCode, statusCode: err.response?.status || null, errors: errorsArr },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderOneStage_Error`
			);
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
		await extraLogger(
			reqId,
			order,
			{
				acq_action_stage: order.additional_info?.acq_action_stage || '1',
				acq_action_mode: order.additional_info?.acq_action_mode || 'PURCHASE',
				hasCardTokenDetails: Boolean(order.additional_info?.card_token_details),
				hasCvv: Boolean(order.payment_method_details?.card_details?.card_cvv),
			},
			`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrder_Req`
		);
		try {
			// Check if this is a two-stage payment request
			const actionKey = order.additional_info?.acq_action_stage;
			const isTwoStage = actionKey === '2';
			const cardNumberFrmMrt = order.payment_method_details?.card_details?.card_number;

			const sdkUrl = ngeniusSdkUrl;

			const [expMonth, expYear] = order.payment_method_details.card_details.exp_date
				.split('/')
				.map((part) => part.trim());
			order.payment_method_details.card_details.exp_date = `20${expYear}-${expMonth.padStart(2, '0')}`;

			// Prepare order data in the format expected by our existing functions
			const orderData = {
				_id: order._id,
				trans_id: order.trans_id,
				curr_code: order.curr_code,
				amount: Number(order.amount),
				card_number:
					String(environment).toUpperCase() !== 'PROD'
						? cardNumberFrmMrt
						: order.payment_method_details?.card_details?.card_number,
				expiry_date: order.payment_method_details.card_details.exp_date,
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

			// If this charge references a previously saved PayFlow token (additional_info.card_token_details)
			// and we already hold an N-Genius-native token for that same card (persisted in statusCheck the
			// first time this card was successfully charged through N-Genius), charge via N-Genius's
			// saved-card endpoint instead of resubmitting the raw PAN.
			// https://docs.ngenius-payments.com/docs/tokenization-guide
			const tokenDetails = order.additional_info?.card_token_details;

			// Journey step 01 — which flow brought this charge here, in the merchant's own settings.
			//   DIRECT_SCENARIO_2  : the merchant asked for option "direct" and has scenario_2 on, so the
			//                        charge runs inside /api/payment/intents and the result is returned there.
			//   REDIRECT_SCENARIO_1: the customer was sent to the hosted page (auto-submitted when
			//                        scenario_1 is on), and this charge comes from that page.
			//   NEW_CARD_ENTRY     : no saved card at all — the customer typed the card in.
			// is_step_direct turns a "direct" request back into the redirect flow (the intent hands the
			// merchant a capture link instead of charging), so it decides the label just as much as the
			// requested option does — see chargeScenario2Inline in modules/order/service.js.
			if (tokenDetails?.payflow_id) {
				const requestedOption = tokenDetails.option || 'NOT_SENT';
				const isStepDirect = Boolean(merchantInfo?.is_step_direct);
				const isDirectFlow = requestedOption === 'direct' && Boolean(merchantInfo?.scenario_2) && !isStepDirect;
				let flowReason;
				if (isDirectFlow) {
					flowReason = 'SCENARIO_2_CHARGED_INSIDE_INTENT';
				} else if (requestedOption !== 'direct') {
					flowReason = 'REQUEST_OPTION_NOT_DIRECT';
				} else if (!merchantInfo?.scenario_2) {
					flowReason = 'MERCHANT_SCENARIO_2_DISABLED';
				} else {
					flowReason = 'MERCHANT_IS_STEP_DIRECT_USES_CAPTURE_LINK';
				}
				await extraLogger(
					reqId,
					order,
					{
						flow: isDirectFlow ? 'DIRECT_SCENARIO_2' : 'REDIRECT_SCENARIO_1',
						reason: flowReason,
						requested_option: requestedOption,
						merchant_scenario_1: merchantInfo?.scenario_1 ? 'ON' : 'OFF',
						merchant_scenario_2: merchantInfo?.scenario_2 ? 'ON' : 'OFF',
						merchant_is_step_direct: isStepDirect ? 'ON' : 'OFF',
						amount_minor: Number(order.amount),
						max_amount_limit: Number(merchantInfo?.max_token_limit) || 0,
						security_code_collected: orderData.cvv ? 'YES' : 'NO',
						stage: order.additional_info?.acq_action_stage === '2' ? 'TWO_STAGE_AUTH' : 'ONE_STAGE_PURCHASE',
					},
					CardJourney.FLOW_DECISION
				);
			} else {
				await extraLogger(
					reqId,
					order,
					{
						flow: 'NEW_CARD_ENTRY',
						requested_option: 'NOT_SENT',
						amount_minor: Number(order.amount),
						security_code_collected: orderData.cvv ? 'YES' : 'NO',
						detail: 'Customer entered a card — an acquirer reference is stored if the payment succeeds',
					},
					CardJourney.FLOW_DECISION
				);
			}

			let ngeniusSavedCard = null;
			// Journey bookkeeping: why the saved card was or wasn't usable, in plain words for QA/BA.
			// Declared here because the later path-decision and failure logs quote it too.
			let lookupResult;
			let decryptOutcome = 'NOT_ATTEMPTED';
			if (tokenDetails?.payflow_id && tokenDetails?.card_token) {
				const mrtRecord = await MrtCardTokenDetails.findOne({
					payflow_id: tokenDetails.payflow_id,
					card_token: tokenDetails.card_token,
					is_deleted: false,
				});
				// N-Genius Max Token Amount: above the merchant's limit the stored token (no CVV) isn't
				// used — the charge falls through to the PayFlow token + CVV path instead. 0 = no limit.
				const maxTokenLimit = Number(merchantInfo?.max_token_limit) || 0;
				const withinTokenLimit = !maxTokenLimit || Number(order.amount) <= maxTokenLimit;
				// The stored token is only charged for a merchant on scenario_1 or scenario_2. With both off
				// the hosted page collects the CVV and the card is charged with it (the token is still
				// stored after a successful payment, so turning a scenario on later can use it).
				const tokenScenarioEnabled = Boolean(merchantInfo?.scenario_1 || merchantInfo?.scenario_2);
				if (mrtRecord?.card_token_ni && withinTokenLimit && tokenScenarioEnabled) {
					const decryptedNiToken = await decryptCardTokenNi(mrtRecord.card_token_ni);
					decryptOutcome = decryptedNiToken ? 'READABLE' : 'UNREADABLE';
					// A legacy row still holds the token in plaintext (decrypt returned it unchanged).
					// Re-encrypt it in place so the token doesn't keep sitting unencrypted in the DB.
					if (decryptedNiToken && decryptedNiToken === mrtRecord.card_token_ni) {
						const reEncrypted = await encryptCardTokenNi(decryptedNiToken);
						if (reEncrypted) {
							await MrtCardTokenDetails.updateOne({ _id: mrtRecord._id }, { $set: { card_token_ni: reEncrypted } });
						}
					}
					if (decryptedNiToken) {
						ngeniusSavedCard = {
							cardToken: decryptedNiToken,
							// Always use the expiry already resolved on this charge (from the decrypted card
							// token / vault, see order.payment_method_details.card_details.exp_date) rather
							// than a stored value, so a reissued card's updated expiry is picked up.
							expiry: orderData.expiry_date,
							cardholderName: orderData.cardholder_name || `${orderData.first_name} ${orderData.last_name}`,
						};
					}
				}

				if (!mrtRecord) {
					lookupResult = 'NO_VAULT_ROW';
				} else if (!mrtRecord.card_token_ni) {
					// First charge of this card through N-Genius: there's nothing stored yet, so this payment
					// goes out with the raw PAN + CVV and statusCheck stores the acquirer's card reference.
					lookupResult = 'NO_ACQUIRER_REFERENCE_YET';
				} else if (!withinTokenLimit) {
					lookupResult = 'OVER_MAX_AMOUNT_LIMIT';
				} else if (!tokenScenarioEnabled) {
					lookupResult = 'MERCHANT_SCENARIOS_DISABLED';
				} else if (!ngeniusSavedCard) {
					lookupResult = 'STORED_REFERENCE_UNREADABLE';
				} else {
					lookupResult = 'USABLE';
				}

				await extraLogger(
					reqId,
					order,
					{
						payflow_id: tokenDetails.payflow_id,
						result: lookupResult,
						stored_reference: decryptOutcome,
						amount_minor: Number(order.amount),
						max_amount_limit: maxTokenLimit,
						within_limit: withinTokenLimit ? 'YES' : 'NO',
						token_scenario_enabled: tokenScenarioEnabled ? 'YES' : 'NO',
					},
					CardJourney.SAVED_CARD_LOOKUP,
					lookupResult === 'STORED_REFERENCE_UNREADABLE' ? logType.error : logType.info
				);
			}

			let result;

			// The checkout page hides the CVV field when a saved N-Genius token exists, so a raw-card
			// charge here would go out with an empty CVV and be declined by the issuer with an opaque
			// error. Fail with something the customer can act on instead.
			if (!ngeniusSavedCard && tokenDetails?.payflow_id && !orderData.cvv) {
				const cvvMissingMsg = 'This saved card cannot be charged right now. Please pay with your card details again.';
				console.error(
					`NGenius SL: saved-card token unusable and no CVV collected for order ${order._id} — refusing raw-card charge`
				);
				await extraLogger(
					reqId,
					order,
					{
						result: 'CANNOT_CHARGE',
						reason: lookupResult || 'NO_STORED_REFERENCE',
						// The page skipped the security-code field because a stored reference was expected, so
						// there is nothing left to charge with. Usual causes: the stored reference was never
						// written, it can't be decrypted (keys changed), or another service overwrote it.
						detail: 'Security code was not collected and the stored acquirer reference is unusable',
						customer_sees: 'ERROR_PAGE_ASKING_TO_PAY_WITH_CARD_AGAIN',
					},
					CardJourney.SAVED_CARD_UNUSABLE,
					logType.error
				);
				await Order.updateOne(
					{ _id: order._id },
					{
						status: 'FAIL',
						message: cvvMissingMsg,
						failure_reason: {
							source: 'OUR_END',
							code: 'SAVED_CARD_TOKEN_UNUSABLE',
							message: 'card_token_ni missing/undecryptable and no CVV collected for raw-card fallback',
							step: 'CREATE_ORDER',
							raw: null,
						},
					}
				);
				return {
					success: false,
					message: cvvMissingMsg,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: cvvMissingMsg,
					},
				};
			}

			const chargePath = ngeniusSavedCard
				? 'SAVED_CARD_NO_SECURITY_CODE'
				: isTwoStage
					? 'RAW_CARD_TWO_STAGE'
					: 'RAW_CARD_ONE_STAGE';
			await extraLogger(
				reqId,
				order,
				{
					path: chargePath,
					reason: ngeniusSavedCard ? 'STORED_ACQUIRER_REFERENCE_USED' : lookupResult || 'NO_SAVED_CARD_REQUESTED',
					// SAVED_CARD_NO_SECURITY_CODE = charged against the reference N-Genius gave us, with
					// recaptureCsc:false. RAW_CARD_* = the full card number is sent, so a CVV is required.
					security_code_sent: !ngeniusSavedCard && orderData.cvv ? 'YES' : 'NO',
					three_ds_skipped: ngeniusSavedCard ? 'YES' : 'NO',
				},
				CardJourney.PATH_DECISION
			);

			if (ngeniusSavedCard) {
				result = await this.createOrderWithSavedCard(reqId, orderData, credential, ngeniusSavedCard);
				// The saved-card link can be missing if tokenization was disabled on the outlet after
				// this token was captured, or the token was otherwise rejected pre-charge. Fall back to a
				// normal card payment — but only when we actually have a CVV, since the checkout page
				// skips collecting one for the token flow.
				if (
					!result.success &&
					result.error_code === 'SAVED_CARD_LINK_MISSING' &&
					orderData.card_number &&
					orderData.cvv
				) {
					await extraLogger(
						reqId,
						order,
						{ message: 'Saved-card link unavailable, falling back to raw card', isTwoStage },
						`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_RawCardFallback`
					);
					result = isTwoStage
						? await this.createOrderTwoStage(reqId, orderData, credential)
						: await this.createOrderOneStage(reqId, orderData, credential);
				}
			} else if (isTwoStage) {
				result = await this.createOrderTwoStage(reqId, orderData, credential);
			} else {
				result = await this.createOrderOneStage(reqId, orderData, credential);
			}

			// Journey step 06 — did N-Genius accept the charge at all? A rejection here never reaches 3DS
			// or a status check, so this is the last step QA will see for a failed payment.
			await extraLogger(
				reqId,
				order,
				{
					path: chargePath,
					result: result.success ? 'ACCEPTED' : 'REJECTED',
					acquirer_state: result.data?.state || 'NOT_RETURNED',
					decline_code: result.success ? 'NONE' : result.failure_code || 'NOT_PROVIDED',
					detail: result.success
						? 'N-Genius accepted the charge — next the customer either completes 3DS or the payment settles'
						: result.message || 'Charge rejected',
				},
				CardJourney.CHARGE_SUBMITTED,
				result.success ? logType.info : logType.error
			);
			if (!result.success) {
				await extraLogger(
					reqId,
					order,
					{
						message: result.message || 'Payment creation failed',
						failure_code: result.failure_code || null,
						failure_step: result.failure_step || 'CREATE_ORDER',
						acquirer_down: result.acquirer_down || false,
					},
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrder_Res`
				);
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

			await extraLogger(
				reqId,
				order,
				{
					acquirer_transaction_id: acquirerTransactionId,
					temp_order_id: paymentId,
					state: result.data?.state,
					render_view: 'ngenius_3ds',
				},
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrder_Res`
			);

			return {
				success: true,
				render_type: viewTypes.RENDER,
				type: 'ngenius_3ds',
				acquirer_type: AcqName.ngeniusstandard + '_' + Type.seamless,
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
			await extraLogger(
				reqId,
				order,
				{ message: errMsg, statusCode: err.response?.status || null },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrder_Error`
			);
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
		await extraLogger(
			reqId,
			orderData,
			{
				action: orderData.acq_action_mode || 'PURCHASE',
				amount: Number(orderData.amount),
				currency: orderData.curr_code,
			},
			`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderTwoStage_Req`
		);
		try {
			// Generate token first
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				await extraLogger(
					reqId,
					orderData,
					{ message: tokenResult.message || 'Token generation failed for two-stage payment creation.' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderTwoStage_Res`
				);
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed for two-stage payment creation.',
					acquirer_down: tokenResult.acquirerDown || false,
				};
			}

			const tokenData = tokenResult.data;
			const baseUrl = credential?.BASE_URL || credential?.CREATE_URL;
			const outletId = credential?.OUTLET_ID || credential?.OUTLET_REF;

			if (!baseUrl) {
				await extraLogger(
					reqId,
					orderData,
					{ message: 'Base URL not found in credentials for two-stage payment creation' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderTwoStage_Res`
				);
				return {
					success: false,
					message: 'Base URL not found in credentials for two-stage payment creation',
					acquirer_down: false,
				};
			}

			if (!outletId) {
				await extraLogger(
					reqId,
					orderData,
					{ message: 'Outlet ID not found in credentials for two-stage payment creation' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderTwoStage_Res`
				);
				return {
					success: false,
					message: 'Outlet ID not found in credentials for two-stage payment creation',
					acquirer_down: false,
				};
			}

			// Step 1: Create an order with AUTH action
			const orderPayload = {
				action: orderData.acq_action_mode || 'PURCHASE',
				amount: {
					currencyCode: orderData.curr_code.toUpperCase(),
					value: Number(orderData.amount),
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
					name: AcqName.ngeniusstandard,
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
			await extraLogger(
				reqId,
				orderData,
				{ orderRef, paymentRef },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_TwoStageOrderCreate_Res`
			);

			if (!paymentRef || !orderRef) {
				await extraLogger(
					reqId,
					orderData,
					{ message: 'Order created but missing payment or order reference', orderRef, paymentRef },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderTwoStage_Res`
				);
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
				expiry: orderData.expiry_date,
				cvv: orderData.cvv,
				cardholderName: orderData.cardholder_name || orderData.first_name + ' ' + orderData.last_name,
			};
			await extraLogger(
				reqId,
				orderData,
				{ orderRef, paymentRef, expiry: orderData.expiry_date },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_TwoStageSubmitCard_Req`
			);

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
						name: AcqName.ngeniusstandard,
						type: Type.seamless,
						steps: Steps.submitCard,
						evaluateResponse: (responseData) => {
							const payment = responseData._embedded?.payment?.[0];
							let customStatusCode;

							if (responseData._links?.['cnp:3ds'] || responseData._links?.['cnp:3ds2-authentication']) {
								customStatusCode = StepStatus.PAYMENT_PENDING;
							} else if (payment && ['AUTHORISED', 'AUTHORIZED'].includes(payment.state)) {
								customStatusCode = StepStatus.PAYMENT_SUCCESS;
							} else if (payment && ['FAILED', 'DECLINED', 'EXPIRED'].includes(payment.state)) {
								customStatusCode = StepStatus.PAYMENT_FAIL;
							} else {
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
				const failureMsg =
					errArrayMsg || authResponse.resultMessage || describe?.message || `NGenius payment ${cardPayment.state}`;
				await extraLogger(
					reqId,
					orderData,
					{ state: cardPayment.state, responseCode, failureMessage: failureMsg, orderRef, paymentRef },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderTwoStage_Res`
				);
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

			await extraLogger(
				reqId,
				orderData,
				{
					state: cardPayment?.state,
					orderRef,
					paymentRef,
					threeDSRequired: Boolean(
						cardResponse.data?._links?.['cnp:3ds'] || cardResponse.data?._links?.['cnp:3ds2-authentication']
					),
				},
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderTwoStage_Res`
			);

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
			const errMsg = specificMsg || 'Error from N-Genius';
			const isGenuine = errorsArr.length > 0;
			await extraLogger(
				reqId,
				orderData,
				{ message: errMsg, errorCode: errCode, statusCode: err.response?.status || null, errors: errorsArr },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_CreateOrderTwoStage_Error`
			);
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
	 * Charges a previously tokenized card using N-Genius's own saved-card endpoint
	 * (Direct API tokenization — "2a. New payment via Direct API"), instead of resubmitting
	 * the raw PAN. Creates the order first (same as two-stage step 1) to obtain the
	 * `payment:saved-card` link, then PUTs the token in place of the card payload.
	 * https://docs.ngenius-payments.com/docs/tokenization-guide
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} orderData - Contains payment details
	 * @param {object} credential - Authentication details
	 * @param {object} savedCard - { cardToken, expiry } resolved from MrtCardTokenDetails.card_token_ni
	 * @returns {Promise<object>}
	 */
	async createOrderWithSavedCard(reqId, orderData, credential = null, savedCard) {
		await extraLogger(
			reqId,
			orderData,
			{
				action: orderData.acq_action_mode || 'PURCHASE',
				amount: Number(orderData.amount),
				currency: orderData.curr_code,
				expiry: savedCard?.expiry,
				hasCardToken: Boolean(savedCard?.cardToken),
				skip3DS: 'true',
			},
			`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_SavedCardPayment_Req`
		);
		try {
			// Generate token first
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				await extraLogger(
					reqId,
					orderData,
					{ message: tokenResult.message || 'Token generation failed for saved-card payment creation.' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_SavedCardPayment_Res`
				);
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed for saved-card payment creation.',
					acquirer_down: tokenResult.acquirerDown || false,
				};
			}

			const tokenData = tokenResult.data;
			const baseUrl = credential?.BASE_URL || credential?.CREATE_URL;
			const outletId = credential?.OUTLET_ID || credential?.OUTLET_REF;

			if (!baseUrl) {
				await extraLogger(
					reqId,
					orderData,
					{ message: 'Base URL not found in credentials for saved-card payment creation' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_SavedCardPayment_Res`
				);
				return {
					success: false,
					message: 'Base URL not found in credentials for saved-card payment creation',
					acquirer_down: false,
				};
			}

			if (!outletId) {
				await extraLogger(
					reqId,
					orderData,
					{ message: 'Outlet ID not found in credentials for saved-card payment creation' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_SavedCardPayment_Res`
				);
				return {
					success: false,
					message: 'Outlet ID not found in credentials for saved-card payment creation',
					acquirer_down: false,
				};
			}

			if (!savedCard?.cardToken) {
				await extraLogger(
					reqId,
					orderData,
					{ message: 'Saved card token is missing for saved-card payment creation' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_SavedCardPayment_Res`
				);
				return {
					success: false,
					message: 'Saved card token is missing for saved-card payment creation',
					acquirer_down: false,
					error_code: 'MISSING_CARD_TOKEN',
				};
			}

			// Step 1: Create the order (AUTH or PURCHASE) to obtain the payment:saved-card link
			const orderPayload = {
				action: orderData.acq_action_mode || 'PURCHASE',
				amount: {
					currencyCode: orderData.curr_code.toUpperCase(),
					value: Number(orderData.amount),
				},
				// Per N-Genius: merchant-initiated (MIT) payments on a stored card token must skip 3DS —
				// there is no cardholder present to complete a challenge. Sent as the string "true",
				// exactly as specified in their instructions.
				merchantAttributes: {
					skip3DS: 'true',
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
					name: AcqName.ngeniusstandard,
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
			const payment = orderResult._embedded?.payment?.[0];
			// orderResult._embedded.payment[0] prints collapsed (Node's default console depth), so the
			// payment:saved-card link inside its _links never shows above — log it directly instead.
			const paymentRef = payment?.reference;
			const orderRef = orderResult.reference;
			const savedCardUrl = payment?._links?.['payment:saved-card']?.href;
			await extraLogger(
				reqId,
				orderData,
				{ orderRef, paymentRef, savedCardLinkPresent: Boolean(savedCardUrl) },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_TokenizationOrderCreate_Res`
			);

			if (!paymentRef || !orderRef) {
				await extraLogger(
					reqId,
					orderData,
					{ message: 'Order created but missing payment or order reference', orderRef, paymentRef },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_SavedCardPayment_Res`
				);
				return {
					success: false,
					message: 'Order created but missing payment or order reference',
					acquirer_down: false,
					error_code: 'MISSING_REFERENCES',
					raw_response: orderResult,
				};
			}

			if (!savedCardUrl) {
				// Outlet-side tokenization isn't enabled/returning the saved-card link — the caller
				// should fall back to a normal card payment rather than treat this as a hard failure.
				await extraLogger(
					reqId,
					orderData,
					{ message: 'N-Genius saved-card payment link not available for this outlet', orderRef, paymentRef },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_SavedCardPayment_Res`
				);
				return {
					success: false,
					message: 'N-Genius saved-card payment link not available for this outlet',
					acquirer_down: false,
					error_code: 'SAVED_CARD_LINK_MISSING',
					raw_response: orderResult,
				};
			}

			// Step 2: Submit the saved card token in place of the raw PAN.
			// Per N-Genius: recaptureCsc must be explicitly false to skip CVV recapture — we don't
			// collect CVV for this flow (see seamless_payment_card.ejs / checkout.js), so default to
			// skipping recapture; if a cvv IS present on the order, send it and let N-Genius recapture it.
			const tokenCardPayload = {
				cardToken: savedCard.cardToken,
				expiry: savedCard.expiry,
				cardholderName: savedCard.cardholderName,
				// ...(orderData.cvv ? { cvv: orderData.cvv, recaptureCsc: true } : { recaptureCsc: false }),
				recaptureCsc: false,
			};
			await extraLogger(
				reqId,
				orderData,
				{ savedCardUrl },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_TokenizationSubmitCard_Req`
			);

			const cardResponse = await axios.put(savedCardUrl, tokenCardPayload, {
				headers: {
					'Content-Type': 'application/vnd.ni-payment.v2+json',
					Accept: 'application/vnd.ni-payment.v2+json',
					Authorization: `Bearer ${tokenData.access_token}`,
				},
				metadata: {
					reqId,
					order: orderData,
					name: AcqName.ngeniusstandard,
					type: Type.seamless,
					steps: Steps.submitCard,
					evaluateResponse: (responseData) => {
						// The payment:saved-card PUT returns the payment resource directly (no _embedded
						// wrapper), unlike the two-stage /card PUT.
						const cardPayment = responseData._embedded?.payment?.[0] || responseData;
						let customStatusCode;

						if (responseData._links?.['cnp:3ds'] || responseData._links?.['cnp:3ds2-authentication']) {
							customStatusCode = StepStatus.PAYMENT_PENDING;
						} else if (
							cardPayment &&
							['CAPTURED', 'AUTHORISED', 'AUTHORIZED', 'PURCHASED'].includes(cardPayment.state)
						) {
							customStatusCode = StepStatus.PAYMENT_SUCCESS;
						} else if (cardPayment && ['FAILED', 'DECLINED', 'EXPIRED'].includes(cardPayment.state)) {
							customStatusCode = StepStatus.PAYMENT_FAIL;
						} else {
							customStatusCode = StepStatus.PAYMENT_PENDING;
						}

						return { customStatusCode };
					},
				},
			});

			// Check if the token payment was declined immediately.
			// Unlike the two-stage /card PUT (which wraps the payment in _embedded.payment[0]), N-Genius
			// returns the payment resource directly (no _embedded wrapper) for the payment:saved-card PUT
			// — fall back to the response root so declines here are actually detected instead of silently
			// reporting success with an undefined state.
			const cardPayment = cardResponse.data._embedded?.payment?.[0] || cardResponse.data;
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
				const failureMsg =
					errArrayMsg || authResponse.resultMessage || describe?.message || `NGenius payment ${cardPayment.state}`;
				await extraLogger(
					reqId,
					orderData,
					{ state: cardPayment.state, responseCode, failureMessage: failureMsg, orderRef, paymentRef },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_SavedCardPayment_Res`
				);
				await extraLogger(
					reqId,
					orderData,
					{
						path: 'SAVED_CARD_NO_SECURITY_CODE',
						result: 'DECLINED',
						acquirer_state: cardPayment.state,
						decline_code: responseCode || 'NOT_PROVIDED',
						detail: failureMsg,
					},
					CardJourney.SAVED_CARD_RESULT,
					logType.error
				);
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

			await extraLogger(
				reqId,
				orderData,
				{
					path: 'SAVED_CARD_NO_SECURITY_CODE',
					result: 'ACCEPTED',
					acquirer_state: cardPayment?.state || 'UNKNOWN',
					security_code_recaptured: 'NO',
					three_ds_required:
						cardResponse.data?._links?.['cnp:3ds'] || cardResponse.data?._links?.['cnp:3ds2-authentication']
							? 'YES'
							: 'NO',
					detail: 'Charged against the stored acquirer reference without asking the customer for anything',
				},
				CardJourney.SAVED_CARD_RESULT
			);
			await extraLogger(
				reqId,
				orderData,
				{
					state: cardPayment?.state,
					orderRef,
					paymentRef,
					recaptureCsc: false,
					threeDSRequired: Boolean(
						cardResponse.data?._links?.['cnp:3ds'] || cardResponse.data?._links?.['cnp:3ds2-authentication']
					),
				},
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_SavedCardPayment_Res`
			);
			return {
				success: true,
				data: cardResponse.data,
				raw_response: cardResponse.data,
				order_reference: orderRef,
				payment_reference: paymentRef,
				order_creation_response: orderResult,
			};
		} catch (err) {
			console.error('Error in NGenius SL createOrderWithSavedCard:', err);
			const errorsArr = err.response?.data?.errors || [];
			const specificMsg = errorsArr.length > 0 ? errorsArr.map((e) => e.message).join('; ') : null;
			const errCode = errorsArr[0]?.errorCode || String(err.response?.status || 'CREATE_ORDER_ERROR');
			const errMsg = specificMsg || 'Error from N-Genius';
			const isGenuine = errorsArr.length > 0;
			await extraLogger(
				reqId,
				orderData,
				{ message: errMsg, errorCode: errCode, statusCode: err.response?.status || null, errors: errorsArr },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_SavedCardPayment_Error`
			);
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
		await extraLogger(
			reqId,
			orderData,
			{ threeDsAuthUrl, threeDSCompInd: threeDSCompInd || 'Y' },
			`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Send3DS_Req`
		);
		try {
			// Generate token first
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				await extraLogger(
					reqId,
					orderData,
					{ message: tokenResult.message || 'Token generation failed for 3DS challenge.' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Send3DS_Res`
				);
				return {
					success: false,
					message: tokenResult.message || 'Token generation failed for 3DS challenge.',
					acquirer_down: tokenResult.acquirerDown || false,
				};
			}

			const tokenData = tokenResult.data;

			// Validate required parameter
			if (!threeDsAuthUrl) {
				await extraLogger(
					reqId,
					orderData,
					{ message: '3DS authentication URL is required' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Send3DS_Res`
				);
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
					name: AcqName.ngeniusstandard,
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

			await extraLogger(
				reqId,
				orderData,
				{
					state: response.data?.state,
					challengeRequired: Boolean(response.data?.['3ds2']?.base64EncodedCReq),
					transStatus: response.data?.['3ds2']?.transStatus || null,
				},
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Send3DS_Res`
			);

			// Return the raw response as-is
			return {
				success: true,
				data: response.data,
				raw_response: response.data,
			};
		} catch (err) {
			console.error('Error in NGenius SL send3dsChallenge:', err);
			await extraLogger(
				reqId,
				orderData,
				{
					message: err.response?.data?.message || err.message || '3DS challenge request failed',
					statusCode: err.response?.status || null,
				},
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Send3DS_Error`
			);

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
		await extraLogger(
			reqId,
			orderData,
			{ acsUrl, hasCReq: Boolean(base64EncodedCReq) },
			`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_EMV3DSChallenge_Req`
		);
		try {
			// Validate required parameters
			if (!acsUrl) {
				await extraLogger(
					reqId,
					orderData,
					{ message: 'ACS URL is required for EMV 3DS challenge' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_EMV3DSChallenge_Res`
				);
				return {
					success: false,
					message: 'ACS URL is required for EMV 3DS challenge',
					acquirer_down: false,
				};
			}

			if (!base64EncodedCReq) {
				await extraLogger(
					reqId,
					orderData,
					{ message: 'Base64 encoded challenge request (CReq) is required' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_EMV3DSChallenge_Res`
				);
				return {
					success: false,
					message: 'Base64 encoded challenge request (CReq) is required',
					acquirer_down: false,
				};
			}

			// Prepare the challenge payload
			const challengePayload = new URLSearchParams();
			challengePayload.append('creq', base64EncodedCReq);

			const response = await axios.post(acsUrl, challengePayload, {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				metadata: {
					reqId,
					order: orderData,
					name: AcqName.ngeniusstandard,
					type: Type.seamless,
					steps: Steps.emv3dsChallenge,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData && typeof responseData === 'string';
						return {
							customStatusCode: isSuccess ? StepStatus.THREEDS_CHALLENGE_SUCCESS : StepStatus.THREEDS_CHALLENGE_FAILED,
						};
					},
				},
			});

			const logEntry = new OrderLogs({
				orderid: orderData._id,
				title: 'HTML Response from NGenius EMV 3DS Challenge',
				rawdata: response.data,
			});
			await logEntry.save();

			await extraLogger(
				reqId,
				orderData,
				{ responseType: typeof response.data === 'string' ? 'html' : 'json' },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_EMV3DSChallenge_Res`
			);

			return {
				success: true,
				data: response.data,
				raw_response: response.data,
				response_type: typeof response.data === 'string' ? 'html' : 'json',
			};
		} catch (err) {
			console.error('Error in NGenius SL EMV3dsChallenge:', err);
			await extraLogger(
				reqId,
				orderData,
				{
					message: err.response?.data?.message || err.message || 'EMV 3DS challenge failed',
					statusCode: err.response?.status || null,
				},
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_EMV3DSChallenge_Error`
			);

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
	async handle3DSAuthentication(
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
		await extraLogger(
			reqId,
			order,
			{ threeDsUrl, acquirerTransactionId, paymentId, threeDSCompInd },
			`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Handle3DS_Req`
		);
		// Journey step 07 — the issuer wants the customer to authenticate, so a browser is required from
		// here on. A saved-card charge sends skip3DS, so reaching this step on one means the issuer
		// overrode it: the payment can only finish on the hosted page, never in a direct intent call.
		await extraLogger(
			reqId,
			order,
			{
				result: '3DS_REQUIRED',
				needs_browser: 'YES',
				detail: 'Issuer asked the customer to authenticate — the payment finishes on the hosted page',
			},
			CardJourney.THREE_DS
		);
		try {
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
				await extraLogger(
					reqId,
					order,
					{ outcome: '3DS_REQUEST_FAILED', message: threeDsResult.message || '3DS authentication request failed' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Handle3DS_Res`
				);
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

				await extraLogger(
					reqId,
					order,
					{ outcome: 'TERMINAL_SUCCESS', state: threeDsResult.data?.state, acquirerTransactionId },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Handle3DS_Res`
				);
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
					acquirer_type: AcqName.ngeniusstandard + '_' + Type.seamless,
					acquirer_transaction_id: acquirerTransactionId,
					status: threeDsResult.data?.state,
				};
			}

			if (!base64EncodedCReq || !acsUrl) {
				await extraLogger(
					reqId,
					order,
					{
						outcome: 'INCOMPLETE_3DS_RESPONSE',
						hasCReq: Boolean(base64EncodedCReq),
						hasAcsUrl: Boolean(acsUrl),
						state: threeDsResult.data?.state,
					},
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Handle3DS_Res`
				);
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

				await extraLogger(
					reqId,
					order,
					{ outcome: 'ACS_CHALLENGE_REQUIRED', acsUrl },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Handle3DS_Res`
				);
				return {
					success: true,
					type: 'ACS3DSAuth',
					html: htmlContent,
				};
			}

			await extraLogger(
				reqId,
				order,
				{ outcome: 'UNEXPECTED_3DS_FLOW', state: threeDsResult.data?.state },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Handle3DS_Res`
			);
			return {
				success: false,
				message: 'Unexpected 3DS flow condition',
				acquirer_down: false,
			};
		} catch (err) {
			console.error('Error in handle3DSAuthentication:', err);
			await extraLogger(
				reqId,
				order,
				{ message: err.message || '3DS authentication handler failed' },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Handle3DS_Error`
			);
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
	async statusCheck(reqId, order, credential = null, args = {}) {
		//NOSONAR

		const cardNumberFrmMrt = order.payment_method_details?.card_details?.card_number;

		await extraLogger(
			reqId,
			order,
			{
				acquirer_transaction_id: order.acquirer_transaction_id,
				temp_order_id: order.temp_order_id || '',
				hasThreeDSMethodData: Boolean(args.body?.threeDSMethodData),
				hasCres: Boolean(args.body?.cres || args.body?.PaRes),
			},
			`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_StatusCheck_Req`
		);

		try {
			const baseUrl = credential?.CREATE_URL || credential?.BASE_URL;
			const outletId = credential?.OUTLET_REF || credential?.OUTLET_ID;
			const orderId = order.acquirer_transaction_id;
			const paymentId = order.temp_order_id || '';

			let cres = args.body?.cres || args.body?.PaRes || null;

			if (args.body?.threeDSMethodData) {
				const orderData = {
					_id: order._id,
					trans_id: order.trans_id,
					curr_code: order.curr_code,
					amount: Number(order.amount),
					card_number:
						String(environment).toUpperCase() !== 'PROD'
							? cardNumberFrmMrt
							: order.payment_method_details?.card_details?.card_number,
					expiry_date: order.payment_method_details.card_details.exp_date,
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
				const threeDSCompInd = 'Y';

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
				await extraLogger(
					reqId,
					order,
					{ message: tokenResult.message || 'Token generation failed for 3DS challenge-response.' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_StatusCheck_Res`
				);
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
				await extraLogger(
					reqId,
					order,
					{ orderId, paymentId },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_ChallengeResponse_Req`
				);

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
					await extraLogger(
						reqId,
						order,
						{ state: resp.data?.state, isTwoStage },
						`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_ChallengeResponse_Res`
					);

					if (resp.data?.state === 'AUTHORISED' && isTwoStage) {
						const captureAmount = {
							currencyCode: order.curr_code.toUpperCase(),
							value: Number(order.amount),
						};

						const captureResult = await this.captureTransaction(reqId, order, credential, paymentId, captureAmount);

						if (!captureResult.success) {
							console.error('NGenius SL capture failed:', captureResult.message);
						} else if (captureResult.data) {
							resp.data.capture_result = captureResult.data;
							resp.data.capture_status = 'CAPTURED';
						}
					}
				} catch (err) {
					console.error('Error in NGenius 3DS challenge-response:', err);
					await extraLogger(
						reqId,
						order,
						{
							message: err.response?.data?.message || err.message || '3DS challenge-response failed',
							statusCode: err.response?.status || null,
						},
						`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_ChallengeResponse_Error`
					);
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
					name: AcqName.ngeniusstandard,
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
				await extraLogger(
					reqId,
					order,
					{ message: 'Status check failed: Invalid response structure.', reference: statusResp?.reference },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_StatusCheck_Res`
				);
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

			// N-Genius only returns `savedCard` when tokenization is enabled on the outlet and the
			// payment succeeded — never fabricate one when it's absent (e.g. tokenization not yet
			// enabled on this account). https://docs.ngenius-payments.com/docs/tokenization-guide
			if (payment.savedCard?.cardToken) {
				const encryptedNiToken = await encryptCardTokenNi(payment.savedCard.cardToken);
				if (encryptedNiToken) {
					const tokenDetails = order.additional_info?.card_token_details;
					// If this charge itself used a previously saved PayFlow token, attach the N-Genius token
					// to that same row (identified by payflow_id + card_token) so future charges can reuse it.
					// Otherwise this is a first-time card entry: the auto-vault step in createSeamlessPayment
					// (order/service.js) already created/updated a MrtCardTokenDetails row keyed by this
					// order's trans_id — attach the N-Genius token there.
					const matchQuery =
						tokenDetails?.payflow_id && tokenDetails?.card_token
							? { payflow_id: tokenDetails.payflow_id, card_token: tokenDetails.card_token, is_deleted: false }
							: { reference_id: order.trans_id };
					const persistResult = await MrtCardTokenDetails.updateOne(matchQuery, {
						$set: { card_token_ni: encryptedNiToken },
					});
					// Read back what actually landed, so the log proves whether the stored value is
					// ciphertext at write time (the token itself is never logged — only its format).
					const storedRow = await MrtCardTokenDetails.findOne(matchQuery, { card_token_ni: 1 }).lean();
					const storedValue = storedRow?.card_token_ni || '';
					const storedFormat =
						storedValue.length % 2 === 0 && /^[0-9a-f]+$/i.test(storedValue) ? 'ENCRYPTED' : 'PLAINTEXT';

					await extraLogger(
						reqId,
						order,
						{
							result: persistResult.matchedCount ? 'STORED' : 'NO_MATCHING_VAULT_ROW',
							// Which row was updated: the one this payment charged (saved-card flow), or the row
							// the auto-vault step created for a first-time card entry (matched on trans_id).
							matched_by: tokenDetails?.payflow_id && tokenDetails?.card_token ? 'VAULT_ID' : 'ORDER_REFERENCE',
							rows_matched: persistResult.matchedCount,
							rows_updated: persistResult.modifiedCount,
							stored_format: storedFormat,
							detail:
								storedFormat === 'ENCRYPTED'
									? 'Acquirer reference stored encrypted — future payments for this card can skip the security code'
									: 'Stored value is NOT encrypted — check that the encryption keys are configured on this server',
						},
						CardJourney.VAULT_UPDATE,
						persistResult.matchedCount && storedFormat === 'ENCRYPTED' ? logType.info : logType.error
					);

					await extraLogger(
						reqId,
						order,
						{
							matchQuery,
							rowId: String(storedRow?._id),
							matched: persistResult.matchedCount,
							modified: persistResult.modifiedCount,
							storedFormat,
							maskedPan: payment.savedCard.maskedPan,
							scheme: payment.savedCard.scheme,
						},
						`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_TokenizationPersist_Res`
					);
				}
			}
			const actualPaymentState = payment.state;

			// For failed payment states, extract as much context as NGenius provides.
			// Use an explicit allowlist of terminal failure states so that transient/pending
			// states (AWAIT_3DS, AWAIT_CAPTURE, POST_AUTH_REVIEW, INPROGRESS, etc.) never
			// produce failure_* fields — those states may still resolve to a successful capture.
			const NGENIUS_FAILURE_STATES = ['FAILED', 'DECLINED', 'EXPIRED', 'REJECTED'];
			const isFailedState = NGENIUS_FAILURE_STATES.includes(actualPaymentState);

			let failureDetails = {};
			if (isFailedState) {
				const authResponse = payment.authResponse || {};
				const errors = payment.errors || payment.error || [];

				const responseCode =
					authResponse.responseCode || authResponse.cvvResponseCode || authResponse.resultCode || null;
				const errArrayMsg =
					!authResponse.authorizationCode && Array.isArray(errors) && errors.length > 0
						? errors.map((e) => e.message || e.reason || JSON.stringify(e)).join('; ')
						: null;

				const threeDsStatus =
					payment['3ds']?.status || payment.threeDSDetails?.status || payment['3ds2']?.transStatus || null;
				const is3DSFailure = threeDsStatus && !['SUCCESS', 'Y', 'A'].includes(threeDsStatus);
				const failureStep = is3DSFailure ? '3DS' : responseCode ? 'AUTHORIZATION' : 'PAYMENT';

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
				const failureMsg =
					errArrayMsg ||
					authResponse.resultMessage ||
					threeDsMsg ||
					describe?.message ||
					`NGenius payment ${actualPaymentState}`;
				failureDetails = {
					failure_source: 'ACQUIRER',
					failure_code: responseCode || threeDsStatus || actualPaymentState,
					failure_message: failureMsg,
					failure_action: describe?.action || null,
					failure_step: failureStep,
				};
			}

			// Journey step 08 — the authoritative outcome of this payment, in one line.
			// PURCHASED/CAPTURED = money taken; AWAIT_3DS = still waiting on the customer; anything in
			// NGENIUS_FAILURE_STATES = declined, with the issuer's reason in decline_code/detail.
			await extraLogger(
				reqId,
				order,
				{
					result: ['PURCHASED', 'CAPTURED', 'AUTHORISED', 'AUTHORIZED'].includes(actualPaymentState)
						? 'SUCCESS'
						: isFailedState
							? 'FAILED'
							: 'PENDING',
					acquirer_state: actualPaymentState,
					decline_code: failureDetails.failure_code || 'NONE',
					failed_at: failureDetails.failure_step || 'NONE',
					detail: failureDetails.failure_message || 'Payment reached its state without an acquirer error',
					// YES means N-Genius handed back a reference for this card, so the next payment for the
					// same saved card can skip the security code (journey step 09 stores it).
					acquirer_reference_returned: payment.savedCard?.cardToken ? 'YES' : 'NO',
				},
				CardJourney.FINAL_STATUS,
				isFailedState ? logType.error : logType.info
			);

			await extraLogger(
				reqId,
				order,
				{
					status_code: actualPaymentState,
					payment_id: statusResp.reference,
					payment_type: payment.paymentMethod?.name,
					authorizationCode: payment.authResponse?.authorizationCode || null,
					savedCardReturned: Boolean(payment.savedCard?.cardToken),
					...failureDetails,
				},
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_StatusCheck_Res`
			);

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
					// Only present when Pay-by-Token is enabled and the payment succeeded.
					saved_card: payment.savedCard || null,
					raw_response: statusResp,
					...failureDetails,
				},
			};
		} catch (err) {
			console.dir(err?.response || err, { depth: null });
			const message = err.response?.data?.message || err.message || 'Unknown error during Ngenius SL status check';
			const acquirerDown = err.isAxiosError && !err.response;

			await extraLogger(
				reqId,
				order,
				{ message, statusCode: err.response?.status || null, acquirerDown },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_StatusCheck_Error`
			);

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
		//NOSONAR
		await extraLogger(
			reqId,
			order,
			{ refundAmount: Number(refundAmount), acquirer_transaction_id: order.acquirer_transaction_id },
			`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Refund_Req`
		);
		try {
			// Generate token first
			const tokenResult = await this.generateToken(reqId, credential);
			if (!tokenResult?.success || !tokenResult?.data?.access_token) {
				await extraLogger(
					reqId,
					order,
					{ message: tokenResult.message || 'Token generation failed for refund.' },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Refund_Res`
				);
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

			if (paymentLinks['cnp:cancel'] && Number(refundAmount) === payment.amount.value) {
				actionType = 'cancel';
				actionUrl = paymentLinks['cnp:cancel'].href;
				httpMethod = 'PUT';
				actionPayload = null;
			} else if (payment._embedded?.['cnp:capture']?.[0]?._links?.['cnp:refund']) {
				actionType = 'refund';
				actionUrl = payment._embedded['cnp:capture'][0]._links['cnp:refund'].href;
				httpMethod = 'POST';
				actionPayload = {
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Number(refundAmount),
					},
				};
			} else if (paymentLinks['cnp:refund']) {
				actionType = 'refund';
				actionUrl = paymentLinks['cnp:refund'].href;
				httpMethod = 'POST';
				actionPayload = {
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Number(refundAmount),
					},
				};
			} else if (paymentLinks['cnp:partial-refund']) {
				actionType = 'partial-refund';
				actionUrl = paymentLinks['cnp:partial-refund'].href;
				httpMethod = 'POST';
				actionPayload = {
					amount: {
						currencyCode: order.curr_code.toUpperCase(),
						value: Number(refundAmount),
					},
				};
			} else {
				const availableActions = Object.keys(paymentLinks).join(', ');
				const captureActions = payment._embedded?.['cnp:capture']?.[0]?._links
					? Object.keys(payment._embedded['cnp:capture'][0]._links).join(', ')
					: 'none';

				await extraLogger(
					reqId,
					order,
					{
						message: 'No refund or cancel actions available',
						paymentState: payment.state,
						availableActions,
						captureActions,
					},
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Refund_Res`
				);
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
					name: AcqName.ngeniusstandard,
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

				if (actionResult.state) {
					switch (actionResult.state) {
						case 'REFUNDED':
							status_code = 'REFUNDED';
							isSuccess = true;
							message = 'Refund successful';
							break;
						case 'CANCELLED':
						case 'VOID':
						case 'REVERSED':
							status_code = 'REFUND_SUCCESS';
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
							status_code = 'REFUND_PENDING';
							isSuccess = true;
							message = `${actionType} completed with state: ${actionResult.state}`;
							break;
					}
				} else {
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

				await extraLogger(
					reqId,
					order,
					{
						action_performed: actionType,
						http_method_used: httpMethod,
						status_code,
						state: actionResult.state || 'UNKNOWN',
						refundid: actionResult.reference || actionResult.orderReference || actionResult._id,
						message,
					},
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Refund_Res`
				);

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
				await extraLogger(
					reqId,
					order,
					{ message: `${actionType} failed - no response data`, action_performed: actionType, httpMethod },
					`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Refund_Res`
				);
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

			const acquirerDown = err.isAxiosError && !err.response;
			let message = 'Unknown Ngenius SL refund error';
			let errorCode = 'UNKNOWN_ERROR';
			let statusCode = 'REFUND_FAILED';

			if (err.response?.data) {
				console.error('Ngenius SL API Error Details:', JSON.stringify(err.response.data, null, 2));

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

			await extraLogger(
				reqId,
				order,
				{ message, errorCode, statusCode, acquirerDown, httpStatus: err.response?.status || null },
				`ACQUIRER_${AcqName.ngeniusstandard.toUpperCase()}_${Type.seamless.toUpperCase()}_Refund_Error`
			);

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
}

module.exports = { NgeniusstandardSeamlessClient };
