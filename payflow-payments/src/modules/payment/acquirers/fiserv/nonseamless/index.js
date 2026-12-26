// src/modules/payment/acquirers/fiserv/nonseamless/index.js

const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Fiserv (Commerce Hub) hosted-checkout non-seamless client.
//
// Flow: every request is HMAC-signed per call (no session token). createOrder
// posts a hosted Checkout, redirects the customer to the returned checkout URL;
// Fiserv redirects back to our response URL and statusCheck runs a transaction
// inquiry. Built from PUBLIC Commerce Hub docs, NOT a live merchant spec.
//
// TODO(go-live): confirm against the merchant's Commerce Hub account:
//   - BASE_URL: sandbox `https://cert.api.fiservapps.com` (default here), prod
//     `https://prod.api.fiservapps.com` — prod MUST set credential.BASE_URL.
//   - Credential field names: API_KEY, API_SECRET, MERCHANT_ID, TERMINAL_ID,
//     WEBHOOK_SECRET.
//   - HMAC signing string exactness: assumed
//     `${apiKey}${clientRequestId}${timestamp}${rawBody}` keyed with API_SECRET,
//     base64 digest, headers Api-Key / Client-Request-Id / Timestamp (ms) /
//     Auth-Token-Type: HMAC / Message-Signature.
//   - Hosted-checkout path `/ch/payments/v1/checkouts` and the response fields
//     (`checkoutId` + `redirectUrl` assumed, with `checkout.*` fallbacks).
//   - Amount format: MAJOR units, 2dp — serialised as a `.toFixed(2)` STRING;
//     confirm whether Commerce Hub wants a JSON number instead.
//   - Transaction inquiry: `POST /ch/payments/v1/transaction-inquiry` by
//     referenceTransactionId; the hosted checkout may require inquiry by
//     referenceMerchantTransactionId instead (temp_order_id stores checkoutId).
//   - transactionState success/decline values and webhook signature scheme.
//   - NSL refund amount units: `refundAmount` is formatted verbatim to 2dp —
//     verify incoming units and add a FISERV_NSL entry to convertRefundAmount
//     in shared/utils/common.js if conversion is needed.

const DEFAULT_BASE_URL = 'https://cert.api.fiservapps.com';

// Commerce Hub gatewayResponse.transactionState values.
const FISERV_SUCCESS_STATES = ['AUTHORIZED', 'CAPTURED', 'COMPLETED'];
const FISERV_FAILURE_STATES = ['DECLINED', 'FAILED', 'CANCELLED', 'VOIDED', 'EXPIRED', 'NOT_AUTHORIZED'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Commerce Hub payload (payment response, inquiry transaction, error body or
 * webhook event). Genuine processor declines (processorResponseDetails /
 * gatewayResponse present) are ACQUIRER; validation / API errors from the
 * `error` array with no processor detail are OUR_END unless the error type is
 * host/gateway-side. Fiserv codes are proprietary (not ISO 8583), so an
 * explicit message is always passed. Authentication-related failures map to
 * step '3DS'.
 * @param {object} payload - Commerce Hub response / error body
 * @param {string} defaultStep - Step to record when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyFiservFailure(payload = {}, defaultStep) {
	const gateway = payload.gatewayResponse || {};
	const processor = payload.paymentReceipt?.processorResponseDetails || payload.processorResponseDetails || {};
	const errors = Array.isArray(payload.error) ? payload.error : [];
	const firstError = errors[0] || payload.errorInformation || {};
	const code =
		processor.hostResponseCode || processor.responseCode || firstError.code || gateway.transactionState || null;
	const message =
		processor.hostResponseMessage ||
		processor.responseMessage ||
		firstError.message ||
		gateway.transactionState ||
		'Fiserv payment failed';
	const is3ds =
		/3-?d(s|\s?secure)|authenticat|otp/i.test(String(message)) ||
		/AUTHENTICATION/i.test(String(gateway.transactionState || ''));
	const hasProcessorDetail = !!(processor.responseCode || processor.hostResponseCode || gateway.transactionState);
	let source;
	if (hasProcessorDetail || /HOST|GATEWAY|PROCESSOR/i.test(String(firstError.type || ''))) {
		source = FAILURE_SOURCES.ACQUIRER;
	} else {
		source = FAILURE_SOURCES.OUR_END;
	}
	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = defaultStep || FAILURE_STEPS.AUTHORIZATION;
	}
	return { source, code, message: String(message), step };
}

class FiservNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.fiserv, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		if (!credential?.API_KEY || !credential?.API_SECRET) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Fiserv credentials');
			return this._createErrorResponse('Fiserv configuration error');
		}

		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const payload = {
				transactionAmount: {
					total: Number(order.amount).toFixed(2),
					currency: (order.curr_code || '').toUpperCase(),
				},
				checkout: {
					returnUrl: `${appUrl}/core/payment/response/${order._id}`,
					cancelUrl: `${appUrl}/core/payment/response/${order._id}`,
				},
				transactionDetails: {
					merchantOrderId: order.merchant_order_token || order.trans_id,
					merchantTransactionId: order.trans_id,
					captureFlag: true,
				},
				merchantDetails: {
					merchantId: credential.MERCHANT_ID,
					terminalId: credential.TERMINAL_ID,
				},
			};

			const bodyString = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}/ch/payments/v1/checkouts`, bodyString, {
				headers: this._signedHeaders(bodyString, credential),
				metadata: { reqId, order, name: AcqName.fiserv, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const checkoutId = resp.checkoutId || resp.checkout?.checkoutId || null;
			const redirectUrl = resp.redirectUrl || resp.checkout?.redirectUrl || resp.checkoutUrl || null;
			if (redirectUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: checkoutId || redirectUrl });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: redirectUrl,
						form_fields: { checkout_id: checkoutId },
						method: 'GET',
					},
					acquirer_type: `${AcqName.fiserv}_${Type.nonseamless}`,
				};
			}

			const failureInput = classifyFiservFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			await this._persistCreateOrderFailure(
				order,
				failureInput.code || 'CREATE_CHECKOUT_FAILED',
				failureInput.message || 'Fiserv checkout creation failed',
				{ source: failureInput.source }
			);
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.error?.[0]?.message || e.message || 'Fiserv checkout creation failed';
			console.error('Error in createOrder fiserv_nonseamless:', apiError);
			let failureInput;
			if (errBody) {
				failureInput = classifyFiservFailure(errBody, FAILURE_STEPS.CREATE_ORDER);
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: apiError,
					step: FAILURE_STEPS.CREATE_ORDER,
				};
			}
			await this._persistCreateOrderFailure(order, failureInput.code, failureInput.message, {
				source: failureInput.source,
				step: failureInput.step,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const referenceId = order.callbackdata?.transactionId || order.temp_order_id;
			if (!referenceId) {
				return this._statusFailure('FAILED', 'No payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Fiserv transaction reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const inquiryBody = JSON.stringify({
				referenceTransactionDetails: { referenceTransactionId: referenceId },
				merchantDetails: { merchantId: credential.MERCHANT_ID, terminalId: credential.TERMINAL_ID },
			});

			const response = await axios.post(`${baseUrl}/ch/payments/v1/transaction-inquiry`, inquiryBody, {
				headers: this._signedHeaders(inquiryBody, credential),
				metadata: { reqId, order, name: AcqName.fiserv, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			let tx;
			if (Array.isArray(response.data)) {
				tx = response.data[0] || {};
			} else {
				tx = response.data || {};
			}
			const gateway = tx.gatewayResponse || {};
			const state = gateway.transactionState || '';
			const transactionId = gateway.transactionProcessingDetails?.transactionId || '';
			if (transactionId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: transactionId });
			}

			const isSuccess = FISERV_SUCCESS_STATES.includes(state);
			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyFiservFailure(tx, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: state,
					payment_ref: tx.transactionDetails?.merchantTransactionId || order.trans_id,
					payment_id: transactionId,
					raw_response: tx,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Fiserv statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Fiserv status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Refund a captured Commerce Hub transaction (full or partial).
	 * TODO(go-live): verify the refund path (`/ch/payments/v1/refunds`), the
	 * reference field, and the incoming `refundAmount` units (formatted verbatim
	 * to 2dp major units here).
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const payload = {
				referenceTransactionDetails: {
					referenceTransactionId: order.acquirer_transaction_id || order.temp_order_id,
				},
				amount: {
					total: Number(refundAmount).toFixed(2),
					currency: (order.curr_code || '').toUpperCase(),
				},
				merchantDetails: { merchantId: credential.MERCHANT_ID, terminalId: credential.TERMINAL_ID },
			};

			const bodyString = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}/ch/payments/v1/refunds`, bodyString, {
				headers: this._signedHeaders(bodyString, credential),
				metadata: { reqId, order, name: AcqName.fiserv, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const gateway = response.data?.gatewayResponse || {};
			return {
				success: true,
				status_code: gateway.transactionState,
				refundid: gateway.transactionProcessingDetails?.transactionId,
				raw_response: response.data,
			};
		} catch (error) {
			console.error('Fiserv refund error:', error.response?.data?.error?.[0]?.message || error.message);
			return {
				success: false,
				message: error.response?.data?.error?.[0]?.message || error.message,
				error_code: error.response?.status,
				raw_response: error.response?.data || { error: error.message },
			};
		}
	}

	/**
	 * Processes an inbound Commerce Hub webhook event. Verifies the
	 * Message-Signature (HMAC-SHA256 over the raw body, base64) when a secret is
	 * configured. TODO(go-live): confirm the webhook signature scheme (header
	 * name and signed string) against the merchant's Commerce Hub event
	 * subscription.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const secret = credential?.WEBHOOK_SECRET || credential?.API_SECRET;
			const signature = headers['message-signature'] || webhookData.signature || '';

			let verified = false;
			if (secret && signature) {
				const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const event = body.data || body;
			const gateway = event.gatewayResponse || {};
			const state = gateway.transactionState || event.transactionState || '';
			const isSuccess = FISERV_SUCCESS_STATES.includes(state);

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: state,
					payment_ref: event.transactionDetails?.merchantTransactionId,
					payment_id: gateway.transactionProcessingDetails?.transactionId,
					raw_response: body,
					...(verified && !isSuccess && FISERV_FAILURE_STATES.includes(state)
						? toStatusFailureFields(classifyFiservFailure(event, FAILURE_STEPS.WEBHOOK))
						: {}),
				},
			};
		} catch (error) {
			console.error('Fiserv webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Commerce Hub per-request HMAC headers: Message-Signature =
	 * base64(HMAC_SHA256(`${apiKey}${clientRequestId}${timestamp}${rawBody}`,
	 * apiSecret)). Never log the secret or the signature input.
	 */
	_signedHeaders(bodyString, credential) {
		const apiKey = credential.API_KEY;
		const clientRequestId = crypto.randomUUID();
		const timestamp = Date.now();
		const signature = crypto
			.createHmac('sha256', credential.API_SECRET)
			.update(`${apiKey}${clientRequestId}${timestamp}${bodyString}`)
			.digest('base64');
		return {
			'Content-Type': 'application/json',
			'Api-Key': apiKey,
			'Client-Request-Id': clientRequestId,
			Timestamp: String(timestamp),
			'Auth-Token-Type': 'HMAC',
			'Message-Signature': signature,
		};
	}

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
						step: overrides.step || FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Fiserv createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { FiservNonSeamlessClient };
