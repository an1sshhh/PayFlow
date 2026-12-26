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

// M-Pesa (Safaricom Daraja) non-seamless client — mobile money (Kenya).
// This single client covers both "M-Pesa Daraja API" and "Direct Safaricom
// Daraja Integration" (they are the same thing).
//
// Flow: OAuth token (Basic base64(CONSUMER_KEY:CONSUMER_SECRET)) → STK Push
// (`/mpesa/stkpush/v1/processrequest`) — the customer approves the prompt on
// their phone. This is NOT a redirect and NOT card: createOrder returns a
// RENDER response (view `mpesa_stk`) telling the frontend the push was sent
// and to poll `${appUrl}/core/payment/response/:orderId`. The final result
// arrives via the Safaricom callback (`Body.stkCallback`) on
// `/core/acquirer_webhook/mpesa`; statusCheck falls back to the STK query API.
// Seamless mode is not applicable (mobile money — no card, no raw PAN).
//
// TODO(go-live): verify against the merchant's Daraja app:
// - Base URLs: sandbox `https://sandbox.safaricom.co.ke`, prod
//   `https://api.safaricom.co.ke` (credential.BASE_URL overrides).
// - Credential names: CONSUMER_KEY, CONSUMER_SECRET, SHORTCODE
//   (BusinessShortCode), PASSKEY. Password = base64(SHORTCODE + PASSKEY +
//   Timestamp), Timestamp = yyyyMMddHHmmss.
// - Amount is an INTEGER in KES (no decimals); phone format 2547XXXXXXXX.
// - ResultCode table: 0 = success, 1032 = cancelled by user, 1037 = timeout
//   (user unreachable / no response); others are acquirer-side declines.
// - Reversal (`/mpesa/reversal/v1/request`) needs separate initiator
//   credentials (INITIATOR_NAME + SECURITY_CREDENTIAL); without them refund
//   is reported as not supported.
// - Callbacks are NOT signed — Safaricom whitelists callback IPs; ensure the
//   webhook endpoint is protected by IP allow-listing at the edge.

const DEFAULT_BASE_URL = 'https://sandbox.safaricom.co.ke';

// Daraja STK ResultCodes that mean the customer cancelled / did not respond.
const MPESA_USER_CANCEL_CODE = '1032';
const MPESA_USER_TIMEOUT_CODES = ['1037', '1031'];

/**
 * Classifies a non-zero Daraja STK ResultCode into the shared failure shape.
 * 0 = success (never passed here), 1032 = USER (cancelled on phone),
 * 1037/1031 = USER (timeout — no response on phone), everything else
 * (1, 1001, 2001, ...) = ACQUIRER with the Daraja ResultDesc as message.
 * @param {string|number|null|undefined} resultCode - Daraja ResultCode
 * @param {string|null|undefined} resultDesc - Daraja ResultDesc
 * @param {string} [step] - Pipeline step for failure_reason.step
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyMpesaFailure(resultCode, resultDesc, step = FAILURE_STEPS.AUTHORIZATION) {
	const code = resultCode != null ? String(resultCode) : null;
	let source;
	let message;
	if (code === MPESA_USER_CANCEL_CODE) {
		source = FAILURE_SOURCES.USER;
		message = resultDesc || 'Request cancelled by user on phone';
	} else if (MPESA_USER_TIMEOUT_CODES.includes(code)) {
		source = FAILURE_SOURCES.USER;
		message = resultDesc || 'Customer did not respond to the STK prompt in time';
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = resultDesc || `M-Pesa payment failed (${code || 'FAILED'})`;
	}
	return { source, code, message, step };
}

/**
 * Formats a Date as the Daraja timestamp `yyyyMMddHHmmss` (local time).
 * @param {Date} [date] - Date to format (defaults to now)
 * @returns {string}
 */
function darajaTimestamp(date = new Date()) {
	const pad = (n) => String(n).padStart(2, '0');
	return (
		String(date.getFullYear()) +
		pad(date.getMonth() + 1) +
		pad(date.getDate()) +
		pad(date.getHours()) +
		pad(date.getMinutes()) +
		pad(date.getSeconds())
	);
}

/**
 * Extracts a named value from a Daraja CallbackMetadata Item array.
 * @param {object} callbackMetadata - `stkCallback.CallbackMetadata`
 * @param {string} name - Item name (e.g. 'MpesaReceiptNumber')
 * @returns {string|number|null}
 */
function metadataItem(callbackMetadata, name) {
	const items = callbackMetadata?.Item;
	if (!Array.isArray(items)) {
		return null;
	}
	const found = items.find((item) => item && item.Name === name);
	return found && found.Value !== undefined ? found.Value : null;
}

class MpesaNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.mpesa, Type.nonseamless);
	}

	/**
	 * Fetches a Daraja OAuth access token (client credentials grant).
	 */
	async generateToken(reqId, order, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const basicAuth = Buffer.from(`${credential.CONSUMER_KEY}:${credential.CONSUMER_SECRET}`).toString('base64');
		const response = await axios.get(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
			headers: { Authorization: `Basic ${basicAuth}` },
			metadata: { reqId, order, name: AcqName.mpesa, type: Type.nonseamless, steps: Steps.generateToken },
		});
		return response.data?.access_token;
	}

	/**
	 * Builds the Daraja STK password pair for a request.
	 * Password = base64(SHORTCODE + PASSKEY + Timestamp).
	 */
	_stkPassword(credential) {
		const timestamp = darajaTimestamp();
		const password = Buffer.from(`${credential.SHORTCODE}${credential.PASSKEY}${timestamp}`).toString('base64');
		return { timestamp, password };
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { CONSUMER_KEY, CONSUMER_SECRET, SHORTCODE, PASSKEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!CONSUMER_KEY || !CONSUMER_SECRET || !SHORTCODE || !PASSKEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required M-Pesa credentials');
			return this._createErrorResponse('M-Pesa configuration error');
		}

		try {
			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'M-Pesa authentication failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._createErrorResponse('Payment processing error');
			}

			const { timestamp, password } = this._stkPassword(credential);
			const payload = {
				BusinessShortCode: SHORTCODE,
				Password: password,
				Timestamp: timestamp,
				TransactionType: 'CustomerPayBillOnline',
				// Daraja requires an integer amount in KES (no decimals).
				Amount: Math.round(Number(order.amount)),
				PartyA: order.customer_mobile,
				PartyB: SHORTCODE,
				PhoneNumber: order.customer_mobile,
				CallBackURL: `${appUrl}/core/acquirer_webhook/mpesa`,
				AccountReference: order.trans_id,
				TransactionDesc: order.desc || order.trans_id,
			};

			const response = await axios.post(`${baseUrl}/mpesa/stkpush/v1/processrequest`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.mpesa, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			if (String(resp.ResponseCode) === '0' && resp.CheckoutRequestID) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.CheckoutRequestID });

				// NOT a redirect — the customer approves the STK prompt on their
				// phone; the frontend shows the mpesa_stk view and polls the
				// payment response endpoint until the callback lands.
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'mpesa_stk',
						action_url: `${appUrl}/core/payment/response/${order._id}`,
						form_fields: {
							CheckoutRequestID: resp.CheckoutRequestID,
							message: 'STK push sent — approve on your phone',
						},
						method: 'GET',
					},
					acquirer_type: `${AcqName.mpesa}_${Type.nonseamless}`,
				};
			}

			const message = resp.ResponseDescription || resp.errorMessage || 'M-Pesa STK push failed';
			await this._persistCreateOrderFailure(order, resp.ResponseCode || resp.errorCode || 'STK_PUSH_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.errorMessage || e.message || 'M-Pesa transaction creation failed';
			console.error('Error in createOrder mpesa_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, errBody?.errorCode || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			// Prefer the Safaricom callback when it has already landed — it is the
			// authoritative result and carries the MpesaReceiptNumber.
			const stkCallback = order.callbackdata?.Body?.stkCallback;
			if (stkCallback && stkCallback.ResultCode !== undefined) {
				const resultCode = String(stkCallback.ResultCode);
				if (resultCode === '0') {
					const receipt = metadataItem(stkCallback.CallbackMetadata, 'MpesaReceiptNumber');
					if (receipt) {
						await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: receipt });
					}
					return {
						success: true,
						data: {
							status_code: resultCode,
							payment_ref: order.trans_id,
							payment_id: receipt || order.acquirer_transaction_id || '',
							raw_response: stkCallback,
						},
					};
				}
				return {
					success: false,
					data: {
						status_code: resultCode,
						payment_ref: order.trans_id,
						payment_id: order.acquirer_transaction_id || '',
						raw_response: stkCallback,
						...toStatusFailureFields(
							classifyMpesaFailure(resultCode, stkCallback.ResultDesc, FAILURE_STEPS.PAYMENT_RESPONSE)
						),
					},
				};
			}

			const checkoutRequestId = order.temp_order_id;
			if (!checkoutRequestId) {
				return this._statusFailure('FAILED', 'No STK push reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No M-Pesa CheckoutRequestID on order',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, order, credential);
			const { timestamp, password } = this._stkPassword(credential);
			const response = await axios.post(
				`${baseUrl}/mpesa/stkpushquery/v1/query`,
				{
					BusinessShortCode: credential.SHORTCODE,
					Password: password,
					Timestamp: timestamp,
					CheckoutRequestID: checkoutRequestId,
				},
				{
					headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.mpesa, type: Type.nonseamless, steps: Steps.statusCheck },
				}
			);

			const result = response.data || {};
			const resultCode = result.ResultCode != null ? String(result.ResultCode) : null;
			const isSuccess = resultCode === '0';
			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(
					classifyMpesaFailure(resultCode, result.ResultDesc, FAILURE_STEPS.PAYMENT_RESPONSE)
				);
			}

			return {
				success: isSuccess,
				data: {
					status_code: resultCode || result.ResponseCode || 'PENDING',
					payment_ref: order.trans_id,
					// The STK query response carries no MpesaReceiptNumber — that only
					// arrives on the callback; fall back to what the webhook stored.
					payment_id: order.acquirer_transaction_id || '',
					raw_response: result,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('M-Pesa statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: error.response?.data?.errorCode || 'STATUS_CHECK_EXCEPTION',
				message: error.response?.data?.errorMessage || error.message || 'M-Pesa status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Best-effort refund via the Daraja Transaction Reversal API. Reversal
	 * requires separate initiator credentials (INITIATOR_NAME +
	 * SECURITY_CREDENTIAL — the encrypted initiator password); without them
	 * this reports refund as not supported. Reversal is asynchronous — Daraja
	 * acknowledges the request and posts the result to the ResultURL.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { INITIATOR_NAME, SECURITY_CREDENTIAL, SHORTCODE } = credential;
			if (!INITIATOR_NAME || !SECURITY_CREDENTIAL) {
				return {
					success: false,
					message:
						'REFUND_NOT_SUPPORTED — M-Pesa reversal requires initiator credentials (INITIATOR_NAME, SECURITY_CREDENTIAL)',
				};
			}
			if (!order.acquirer_transaction_id) {
				return { success: false, message: 'M-Pesa reversal requires the MpesaReceiptNumber (missing on order)' };
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, order, credential);
			const amount = Math.round(Number(convertRefundAmount(refundAmount, AcqName.mpesa, Type.nonseamless)));

			const reversalRequest = {
				Initiator: INITIATOR_NAME,
				SecurityCredential: SECURITY_CREDENTIAL,
				CommandID: 'TransactionReversal',
				TransactionID: order.acquirer_transaction_id,
				Amount: amount,
				ReceiverParty: SHORTCODE,
				// Daraja's documented (misspelled) field name; 11 = organisation shortcode.
				RecieverIdentifierType: '11',
				ResultURL: `${appUrl}/core/acquirer_webhook/mpesa`,
				QueueTimeOutURL: `${appUrl}/core/acquirer_webhook/mpesa`,
				Remarks: `Refund for ${order.trans_id}`,
				Occasion: order.trans_id,
			};

			const response = await axios.post(`${baseUrl}/mpesa/reversal/v1/request`, reversalRequest, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.mpesa, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const result = response.data || {};
			if (String(result.ResponseCode) === '0') {
				return {
					success: true,
					status_code: result.ResponseCode,
					payment_ref: result.ConversationID || order.trans_id,
					payment_id: order.acquirer_transaction_id,
					raw_response: result,
				};
			}
			return { success: false, message: result.ResponseDescription || result.errorMessage || 'M-Pesa reversal failed' };
		} catch (err) {
			console.error('M-Pesa refund error:', err.message);
			return { success: false, message: err.response?.data?.errorMessage || err.message };
		}
	}

	/**
	 * Handles the Safaricom STK callback (`Body.stkCallback`). Daraja callbacks
	 * are NOT signed — Safaricom whitelists callback source IPs, so the
	 * endpoint must be protected by IP allow-listing at the edge. Orders are
	 * matched by `temp_order_id` = CheckoutRequestID saved at createOrder.
	 */
	async webhook(webhookData) {
		try {
			const stkCallback = webhookData?.Body?.stkCallback;
			if (!stkCallback || !stkCallback.CheckoutRequestID) {
				throw new Error('Missing Body.stkCallback.CheckoutRequestID in webhook data');
			}

			const resultCode = String(stkCallback.ResultCode);
			const receipt = metadataItem(stkCallback.CallbackMetadata, 'MpesaReceiptNumber');
			let status_code;
			if (resultCode === '0') {
				status_code = 'CAPTURED';
			} else {
				status_code = 'FAIL';
			}

			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: receipt || '',
				callbackdata: webhookData,
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyMpesaFailure(resultCode, stkCallback.ResultDesc, FAILURE_STEPS.WEBHOOK);
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						ResultCode: resultCode,
						ResultDesc: stkCallback.ResultDesc || null,
						CheckoutRequestID: stkCallback.CheckoutRequestID,
					},
				});
			}

			const order = await Order.findOneAndUpdate({ temp_order_id: stkCallback.CheckoutRequestID }, webhookUpdate, {
				new: true,
			});

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: receipt || '',
				req_body: webhookData,
				acqName: `${AcqName.mpesa}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('M-Pesa webhook error:', err.message);
			return { status: false, message: err.message, raw_response: webhookData };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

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
				acquirer_transaction_id: '',
				...toStatusFailureFields(failureInput),
			},
		};
	}

	async _persistCreateOrderFailure(order, code, message, overrides = {}) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{
					failure_reason: normalizeFailure({
						source: overrides.source || FAILURE_SOURCES.OUR_END,
						code,
						message,
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist M-Pesa createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { MpesaNonSeamlessClient };
