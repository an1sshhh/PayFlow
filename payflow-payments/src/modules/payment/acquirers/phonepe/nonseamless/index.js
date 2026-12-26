const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// PhonePe PG (PhonePe Business — merchant payment gateway, India) V2 non-seamless
// client. This is PhonePe's MERCHANT gateway, NOT the consumer wallet.
//
// V2 Migration: The V1 API (/pg/v1/pay with SALT_KEY-based X-VERIFY signing) is
// DEPRECATED. V2 uses OAuth2 Bearer tokens + the PayPage checkout flow.
//
// Flow: OAuth2 token → POST /checkout/v2/pay with merchantOrderId + amount →
// receive redirectUrl → redirect customer to PhonePe's hosted PayPage → customer
// completes payment → PhonePe redirects back to our redirectUrl + sends webhook.
//
// Status: GET /checkout/v2/order/{merchantOrderId}/status
// Refund: POST /payments/v2/refund
// Refund Status: GET /payments/v2/refund/{merchantRefundId}/status
// Webhook: Raw JSON POST { event, payload } (not base64 encoded; uses HMAC or SHA)
//
// Credentials (V2): CLIENT_ID, CLIENT_VERSION, CLIENT_SECRET (OAuth2).
// MERCHANT_ID is retained for dashboard/reference, not used in V2 API paths.
// BASE_URL overrides the default sandbox URL.
// WEBHOOK_SECRET is used for HMAC webhook verification (x-phonepe-checksum-signature).
//
// Amounts are in MINOR units (paise = INR * 100).
// merchantOrderId = order.trans_id (our internal ID, used in status/refund URLs).

const DEFAULT_BASE_URL = 'https://api-preprod.phonepe.com/apis/pg-sandbox';
const AUTH_PATH = '/v1/oauth/token';
const PAY_PATH = '/checkout/v2/pay';
const STATUS_PATH_PREFIX = '/checkout/v2/order';
const REFUND_PATH = '/payments/v2/refund';
const REFUND_STATUS_PATH_PREFIX = '/payments/v2/refund';

// V2 order states (from Order Status API and webhook payload).
const V2_STATE_SUCCESS = 'COMPLETED';
const V2_STATE_PENDING = 'PENDING';
const V2_STATE_FAILED = 'FAILED';

// PhonePe V2 errorContext source values.
const PHONEPE_USER_DECLINE_SOURCES = ['CUSTOMER', 'USER'];
const PHONEPE_OUR_END_CODES = [
	'BAD_REQUEST',
	'INVALID_REQUEST',
	'AUTHORIZATION_FAILED',
	'INVALID_MERCHANT_ID',
	'INVALID_MERCHANT_ORDER_ID',
	'X_VERIFY_MISMATCH',
	'INTERNAL_SERVER_ERROR',
];

/**
 * Classifies a failed PhonePe PG V2 payload into the shared failure shape.
 * V2 provides `errorContext: { errorCode, detailedErrorCode, source, stage, description }`
 * in status check responses and similar fields in webhook payloads.
 *
 * @param {object} [resp] - PhonePe V2 response body (status check or webhook payload)
 * @param {string} [defaultStep] - Step when the failure is not auth-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPhonepeV2Failure(resp = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const state = resp.state || '';
	const errorCtx = resp.errorContext || {};
	const paymentDetails = Array.isArray(resp.paymentDetails) ? resp.paymentDetails : [];
	const lastDetail = paymentDetails[paymentDetails.length - 1] || {};

	// Error info: prefer errorContext, fall back to root, then payment details.
	const errorCode = errorCtx.errorCode || resp.errorCode || lastDetail.errorCode || null;
	const detailedErrorCode = errorCtx.detailedErrorCode || resp.detailedErrorCode || lastDetail.detailedErrorCode || null;
	const source = errorCtx.source || null;
	const stage = errorCtx.stage || null;
	const description = errorCtx.description || resp.message || lastDetail.errorMessage || null;

	const code = detailedErrorCode || errorCode || state || null;
	const message = description || `PhonePe payment failed (${code || state || 'FAILED'})`;

	// Determine failure source.
	let failureSource;
	if (PHONEPE_USER_DECLINE_SOURCES.includes(String(source || '').toUpperCase())) {
		failureSource = FAILURE_SOURCES.USER;
	} else if (PHONEPE_OUR_END_CODES.includes(String(errorCode || ''))) {
		failureSource = FAILURE_SOURCES.OUR_END;
	} else if (state === V2_STATE_FAILED) {
		failureSource = FAILURE_SOURCES.ACQUIRER;
	} else {
		failureSource = FAILURE_SOURCES.ACQUIRER;
	}

	// Auth-related failures (MPIN, authentication stage).
	const isAuthFailure =
		/invalid.?mpin|authenticat|authori[sz]|incorrect.?pin|3.?ds/i.test(
			`${String(stage || '')} ${String(description || '')} ${String(errorCode || '')}`
		);

	let step;
	if (isAuthFailure) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = defaultStep;
	}

	return {
		source: failureSource,
		code,
		message,
		step,
	};
}

class PhonepeNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.phonepe, Type.nonseamless);
	}

	// -------------------------------------------------------------------------
	// OAuth2 Token Management
	// -------------------------------------------------------------------------

	/**
	 * Obtains an OAuth2 client-credentials Bearer token from PhonePe.
	 * The token should be cached/refreshed using its `expires_at` field.
	 * POST /v1/oauth/token (application/x-www-form-urlencoded).
	 */
	async _generateToken(reqId, order, credential, step) {
		const { CLIENT_ID, CLIENT_VERSION, CLIENT_SECRET } = credential;
		if (!CLIENT_ID || !CLIENT_VERSION || !CLIENT_SECRET) {
			throw new Error('Missing required PhonePe V2 credentials (CLIENT_ID, CLIENT_VERSION, CLIENT_SECRET)');
		}
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const response = await axios.post(
			`${baseUrl}${AUTH_PATH}`,
			new URLSearchParams({
				client_id: CLIENT_ID,
				client_version: CLIENT_VERSION,
				client_secret: CLIENT_SECRET,
				grant_type: 'client_credentials',
			}).toString(),
			{
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.phonepe, type: Type.nonseamless, steps: step || Steps.generateToken },
			}
		);
		const data = response.data || {};
		const token = data.access_token || data.encrypted_access_token || null;
		if (!token) {
			throw new Error(`PhonePe OAuth2 token generation failed: ${data.message || 'No access_token in response'}`);
		}
		return token;
	}

	// -------------------------------------------------------------------------
	// Create Order (non-seamless = PayPage redirect)
	// -------------------------------------------------------------------------

	async createOrder(reqId, order, merchantInfo, credential) {
		const { CLIENT_ID, CLIENT_VERSION, CLIENT_SECRET } = credential;
		if (!CLIENT_ID || !CLIENT_VERSION || !CLIENT_SECRET) {
			const failureInput = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'MISSING_CREDENTIALS',
				message: 'Missing required PhonePe V2 credentials (CLIENT_ID, CLIENT_VERSION, CLIENT_SECRET)',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			await this._persistFailure(order, failureInput);
			return { ...this._createErrorResponse('PhonePe configuration error'), ...toStatusFailureFields(failureInput) };
		}

		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		try {
			// 1. Obtain OAuth2 token.
			const token = await this._generateToken(reqId, order, credential, Steps.createOrder);
			if (!token) {
				const failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'TOKEN_FAILED',
					message: 'PhonePe authentication failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await this._persistFailure(order, failureInput);
				return { ...this._createErrorResponse('Payment processing error'), ...toStatusFailureFields(failureInput) };
			}
			const headers = {
				'Content-Type': 'application/json',
				'Authorization': `O-Bearer ${token}`,
			};

			// 2. Create payment session (amount in paise = INR * 100).
			// PhonePe Standard Checkout is a hosted PayPage — card details are
			// collected on PhonePe's secure page, NOT in this server payload.
			// Use paymentModeConfig to control which payment modes appear on
			// the hosted checkout page.
			const paymentFlow = {
				type: 'PG_CHECKOUT',
				merchantUrls: {
					redirectUrl: `${appUrl}/core/payment/response/${order._id}`,
				},
				disablePaymentRetry: true,
			};

			// Build payment mode configuration for the hosted PayPage.
			// If the merchant has a PAYMENT_MODE_CONFIG credential, use it as-is
			// (pre-configured for their specific needs). Otherwise, enable a
			// broad set of payment modes with V2 schema.
			const merchantPaymentModeConfig = credential.PAYMENT_MODE_CONFIG;
			if (merchantPaymentModeConfig) {
				// Merchant-supplied JSON string or object override.
				try {
					const modeConfig =
						typeof merchantPaymentModeConfig === 'string'
							? JSON.parse(merchantPaymentModeConfig)
							: merchantPaymentModeConfig;
					paymentFlow.paymentModeConfig = modeConfig;
				} catch (_parseErr) {
					console.error('PhonePe V2: invalid PAYMENT_MODE_CONFIG JSON — falling back to defaults');
				}
			}

			// If no merchant-supplied config (or it was invalid JSON), apply defaults.
			if (!paymentFlow.paymentModeConfig) {
				// Default: enable only card payments (all types, networks,
				// geographies). This ensures the customer can only pay by card
				// on PhonePe's hosted PayPage.
				//
				// To enable additional modes (UPI, NB, EMI, Wallet), set the
				// PAYMENT_MODE_CONFIG credential to a valid JSON object, e.g.:
				// {"version":"V2","enabledPaymentModes":[
				//   {"type":"CARD"},
				//   {"type":"UPI","flows":["INTENT","COLLECT","QR"]},
				//   {"type":"NET_BANKING"}
				// ]}
				paymentFlow.paymentModeConfig = {
					version: 'V2',
					enabledPaymentModes: [
						{
							type: 'CARD',
							types: ['CREDIT_CARD', 'DEBIT_CARD'],
							networks: ['VISA', 'MASTER_CARD', 'RUPAY', 'AMEX', 'DINERS_CLUB'],
							geoScopes: ['DOMESTIC', 'INTERNATIONAL'],
						},
					],
				};
			}

			const payloadObj = {
				merchantOrderId: order.trans_id,
				amount: Math.round(Number(order.amount) * 100),
				expireAfter: 1200, // 20 minutes — within 300-3600 range
				paymentFlow,
				metaInfo: {
					udf1: order.customer_email || '',
					udf2: order.customer_mobile || '',
					udf3: order.trans_id || '',
				},
			};
			// Prefill user's phone number if available.
			if (order.customer_mobile) {
				payloadObj.prefillUserLoginDetails = {
					phoneNumber: order.customer_mobile,
				};
			}

			const response = await axios.post(
				`${baseUrl}${PAY_PATH}`,
				payloadObj,
				{
					headers,
					metadata: { reqId, order, name: AcqName.phonepe, type: Type.nonseamless, steps: Steps.createOrder },
				}
			);

			const resp = response.data || {};
			const redirectUrl = resp.redirectUrl;
			const orderId = resp.orderId;
			const state = resp.state || '';

			if (resp.orderId && state === V2_STATE_PENDING && redirectUrl) {
				// Save both the merchant transaction ID and PhonePe's order ID.
				await Order.updateOne({ _id: order._id }, { temp_order_id: order.trans_id });
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: redirectUrl,
						form_fields: { merchantOrderId: order.trans_id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.phonepe}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but without a valid redirect — create-order failure.
			const failureInput = classifyPhonepeV2Failure(
				{ state, errorCode: resp.code, message: resp.message, errorContext: resp.errorContext },
				FAILURE_STEPS.CREATE_ORDER
			);
			await this._persistFailure(order, failureInput, {
				code: resp.code || null,
				message: resp.message || null,
				orderId: orderId || null,
			});
			return { ...this._createErrorResponse('PhonePe order creation failed'), ...toStatusFailureFields(failureInput) };
		} catch (e) {
			const errBody = e.response?.data;
			console.error('PhonePe V2 createOrder error:', errBody?.message || e.message);
			let failureInput;
			if (errBody && (errBody.code || errBody.message)) {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: errBody.code || 'CREATE_ORDER_FAILED',
					message: errBody.message || 'PhonePe order creation failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: e.message || 'PhonePe order creation error',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
			}
			await this._persistFailure(order, failureInput, {
				code: errBody?.code || null,
				message: errBody?.message || null,
			});
			return { ...this._createErrorResponse('PhonePe order creation error'), ...toStatusFailureFields(failureInput) };
		}
	}

	// -------------------------------------------------------------------------
	// Status Check
	// -------------------------------------------------------------------------

	async statusCheck(reqId, order, credential) {
		try {
			const merchantOrderId = order.temp_order_id || order.trans_id;
			if (!merchantOrderId) {
				return this._statusFailure(V2_STATE_FAILED, 'No PhonePe merchantOrderId on order', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No PhonePe merchantOrderId on order',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this._generateToken(reqId, order, credential, Steps.statusCheck);
			const headers = {
				'Content-Type': 'application/json',
				'Authorization': `O-Bearer ${token}`,
			};

			const statusPath = `${STATUS_PATH_PREFIX}/${merchantOrderId}/status?details=false`;
			// Include X-MERCHANT-ID when credential has it (required for partner integrations).
			if (credential.MERCHANT_ID) {
				headers['X-MERCHANT-ID'] = credential.MERCHANT_ID;
			}
			const response = await axios.get(`${baseUrl}${statusPath}`, {
				headers,
				metadata: { reqId, order, name: AcqName.phonepe, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			const state = resp.state || '';
			const isSuccess = state === V2_STATE_SUCCESS;
			const isPending = state === V2_STATE_PENDING;

			// Save PhonePe's transaction ID from payment details on success.
			const paymentDetails = Array.isArray(resp.paymentDetails) ? resp.paymentDetails : [];
			const transactionId = paymentDetails[0]?.transactionId || '';
			if (isSuccess && transactionId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: transactionId });
			}

			// Failure fields only on terminal failures.
			let failureDetails = {};
			if (!isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(classifyPhonepeV2Failure(resp, FAILURE_STEPS.PAYMENT_RESPONSE));
			}

			return {
				success: isSuccess,
				data: {
					status_code: state,
					payment_ref: order.trans_id,
					payment_id: transactionId || resp.orderId || order.acquirer_transaction_id || '',
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			const errBody = error.response?.data;
			console.error('PhonePe V2 statusCheck error:', errBody?.message || error.message);
			let failureInput;
			if (errBody && (errBody.code || errBody.message)) {
				failureInput = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: errBody.code || errBody.state || 'STATUS_CHECK_FAILED',
					message: errBody.message || 'PhonePe status check failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				};
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'STATUS_CHECK_EXCEPTION',
					message: error.message || 'PhonePe status check failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				};
			}
			return this._statusFailure('ERROR', error.message, order, failureInput);
		}
	}

	// -------------------------------------------------------------------------
	// Refund
	// -------------------------------------------------------------------------

	/**
	 * Refund via POST /payments/v2/refund. V2 refunds are acknowledged
	 * synchronously as PENDING; the final result comes via webhook or
	 * refund status API.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this._generateToken(reqId, order, credential, Steps.refundOrder);
			const headers = {
				'Content-Type': 'application/json',
				'Authorization': `O-Bearer ${token}`,
			};

			const merchantRefundId = `RF${Date.now()}${crypto.randomInt(1000, 10000)}`;
			const originalMerchantOrderId = order.temp_order_id || order.trans_id;
			const amount = convertRefundAmount(refundAmount, AcqName.phonepe, Type.nonseamless);

			const payloadObj = {
				merchantRefundId,
				originalMerchantOrderId,
				amount: Math.round(Number(amount)),
			};

			const response = await axios.post(
				`${baseUrl}${REFUND_PATH}`,
				payloadObj,
				{
					headers,
					metadata: { reqId, order, name: AcqName.phonepe, type: Type.nonseamless, steps: Steps.refundOrder },
				}
			);

			const resp = response.data || {};
			const state = resp.state || '';
			if (state === 'PENDING' || state === 'COMPLETED') {
				return {
					success: true,
					status_code: state,
					payment_ref: merchantRefundId,
					payment_id: resp.refundId || '',
					raw_response: resp,
				};
			}
			return {
				success: false,
				message: resp.message || `PhonePe refund failed (${resp.errorCode || 'FAILED'})`,
				raw_response: resp,
			};
		} catch (err) {
			console.error('PhonePe V2 refund error:', err.response?.data?.message || err.message);
			return { success: false, message: err.response?.data?.message || err.message };
		}
	}

	/**
	 * Refund status via GET /payments/v2/refund/{merchantRefundId}/status.
	 * Used for polling refund outcomes when webhook is unreliable.
	 */
	async refundStatus(reqId, order, credential, merchantRefundId) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this._generateToken(reqId, order, credential, Steps.fetchRefunds);
			const headers = {
				'Content-Type': 'application/json',
				'Authorization': `O-Bearer ${token}`,
			};

			const response = await axios.get(`${baseUrl}${REFUND_STATUS_PATH_PREFIX}/${merchantRefundId}/status`, {
				headers,
				metadata: { reqId, order, name: AcqName.phonepe, type: Type.nonseamless, steps: Steps.fetchRefunds },
			});

			const resp = response.data || {};
			return {
				success: resp.state === 'COMPLETED',
				data: {
					status_code: resp.state || '',
					payment_ref: merchantRefundId,
					payment_id: resp.refundId || '',
					raw_response: resp,
				},
			};
		} catch (err) {
			console.error('PhonePe V2 refundStatus error:', err.response?.data?.message || err.message);
			return {
				success: false,
				data: {
					status_code: 'ERROR',
					message: err.message || 'Refund status check failed',
					raw_response: err.response?.data || {},
				},
			};
		}
	}

	// -------------------------------------------------------------------------
	// Webhook
	// -------------------------------------------------------------------------

	/**
	 * Handles the PhonePe V2 server-to-server webhook callback.
	 *
	 * V2 webhooks send raw JSON `{ event, payload }` (NOT base64 encoded like V1).
	 * Authentication is via HMAC (x-phonepe-checksum-key-id + x-phonepe-checksum-signature)
	 * or SHA (Authorization: Basic <hash>) depending on webhook configuration.
	 *
	 * Orders are matched by payload.merchantOrderId == order.trans_id (stored as
	 * temp_order_id during createOrder).
	 */
	async webhook(webhookData, credential) {
		try {
			const body = webhookData?.body || webhookData || {};
			const event = body.event || '';
			const payload = body.payload || body;
			const headers = webhookData?.headers || {};

			// V2 webhook verification (HMAC).
			// PhonePe sends x-phonepe-checksum-key-id and x-phonepe-checksum-signature
			// when HMAC auth is configured.
			const checksumKeyId = headers['x-phonepe-checksum-key-id'] || headers['X-PHONEPE-CHECKSUM-KEY-ID'] || null;
			const checksumSignature =
				headers['x-phonepe-checksum-signature'] || headers['X-PHONEPE-CHECKSUM-SIGNATURE'] || null;
			const webhookSecret = credential?.WEBHOOK_SECRET || null;

			if (checksumSignature && webhookSecret) {
				const rawBody = typeof webhookData?.rawBody === 'string' ? webhookData.rawBody : JSON.stringify(body);
				const expectedSig = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
				const receivedSig = String(checksumSignature);
				if (
					expectedSig.length !== receivedSig.length ||
					!crypto.timingSafeEqual(Buffer.from(expectedSig), Buffer.from(receivedSig))
				) {
					return { status: false, message: 'PhonePe V2 webhook HMAC signature mismatch', raw_response: webhookData };
				}
			}

			// Extract the order reference.
			const merchantOrderId = payload.merchantOrderId || payload.merchantTransactionId;
			if (!merchantOrderId) {
				throw new Error('Missing merchantOrderId in PhonePe V2 webhook payload');
			}

			const state = payload.state || '';
			let status_code;
			if (state === V2_STATE_SUCCESS) {
				status_code = 'CAPTURED';
			} else if (state === V2_STATE_PENDING) {
				status_code = 'PENDING';
			} else {
				status_code = 'FAIL';
			}

			// Extract transaction ID from payment details.
			const paymentDetails = Array.isArray(payload.paymentDetails) ? payload.paymentDetails : [];
			const transactionId = paymentDetails[0]?.transactionId || payload.transactionId || '';

			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: transactionId,
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyPhonepeV2Failure(payload, FAILURE_STEPS.WEBHOOK);
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						event,
						state,
						errorCode: payload.errorCode || null,
						detailedErrorCode: payload.detailedErrorCode || null,
						errorContext: payload.errorContext || null,
						message: payload.message || null,
					},
				});
			}

			const order = await Order.findOneAndUpdate(
				{ temp_order_id: merchantOrderId },
				webhookUpdate,
				{ new: true }
			);

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: transactionId || '',
				req_body: webhookData,
				acqName: `${AcqName.phonepe}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('PhonePe V2 webhook error:', err.message);
			return { status: false, message: err.message, raw_response: webhookData };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers
	//------------------------------------------------------------------------------

	_createErrorResponse(errormsg) {
		return {
			success: false,
			message: errormsg,
			render_type: viewTypes.RENDER,
			render_data: { view_name: 'error', action_url: '', form_fields: {}, errormsg },
		};
	}

	_statusFailure(statusCode, message, order, failureInput) {
		return {
			success: false,
			data: {
				status_code: statusCode,
				message,
				payment_ref: order.trans_id,
				payment_id: order.acquirer_transaction_id || '',
				...toStatusFailureFields(failureInput),
			},
		};
	}

	/**
	 * Persists failure_reason directly — some createOrder callers do not
	 * persist the flat failure_* fields from the return object.
	 */
	async _persistFailure(order, failureInput, raw = null) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{ failure_reason: normalizeFailure({ step: FAILURE_STEPS.CREATE_ORDER, ...failureInput, raw }) }
			);
		} catch (_dbErr) {
			console.error('Failed to persist PhonePe V2 createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PhonepeNonSeamlessClient };
