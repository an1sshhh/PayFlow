// src/modules/payment/acquirers/fiserv/seamless/index.js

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

// Fiserv (Commerce Hub) server-to-server (seamless) card client.
//
// Flow: raw card collected on the PayFlow host page is sent to Commerce Hub as a
// `source.sourceType: 'PaymentCard'` charge (capture on auth). AUTHORIZED /
// CAPTURED hand control back to our own response handler; a 3DS challenge (if
// the account returns one) redirects the customer; declines persist an
// acquirer-wise failure_reason. Every request is HMAC-signed per call. Built
// from PUBLIC Commerce Hub docs, NOT a live merchant spec.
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
//   - Charge path: `/ch/payments/v1/payments` assumed per integration brief —
//     public Commerce Hub docs also show `/ch/payments/v1/charges`; verify.
//   - Amount format: MAJOR units, 2dp — serialised as a `.toFixed(2)` STRING;
//     confirm whether Commerce Hub wants a JSON number instead.
//   - transactionState success ('AUTHORIZED'/'CAPTURED') and decline values,
//     and processorResponseDetails decline-code fields.
//   - 3DS handling: challenge redirect URL path is assumed
//     (`authenticationDetails.redirectUrl` with fallbacks); full Secure3D
//     finalisation after the challenge is NOT wired.
//   - Refund path `/ch/payments/v1/refunds` + reference field; FISERV_SL has NO
//     entry in convertRefundAmount (shared/utils/common.js) so it hits the
//     default branch — verify units and add an entry at go-live.
//   - Webhook signature scheme (header name and signed string).

const DEFAULT_BASE_URL = 'https://cert.api.fiservapps.com';

// Commerce Hub gatewayResponse.transactionState values.
const FISERV_SUCCESS_STATES = ['AUTHORIZED', 'CAPTURED', 'COMPLETED'];
const FISERV_ACTION_STATES = ['AUTHENTICATION_REQUIRED', 'AUTHENTICATION_PENDING'];
const FISERV_FAILURE_STATES = ['DECLINED', 'FAILED', 'CANCELLED', 'VOIDED', 'EXPIRED', 'NOT_AUTHORIZED'];

/** Parse "MM/YY" or "MM/YYYY" into { expirationMonth: 'MM', expirationYear: 'YYYY' }. */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		year = parseInt(yearStr, 10);
	}
	return { expirationMonth: String(parseInt(month, 10)).padStart(2, '0'), expirationYear: String(year) };
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Commerce Hub payload (charge response, inquiry transaction, error body or
 * webhook event) — mirrors the NSL client. Genuine processor declines
 * (processorResponseDetails / gatewayResponse present) are ACQUIRER;
 * validation / API errors from the `error` array with no processor detail are
 * OUR_END unless the error type is host/gateway-side. Fiserv codes are
 * proprietary (not ISO 8583), so an explicit message is always passed.
 * Authentication-related failures map to step '3DS'.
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

class FiservSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.fiserv, Type.seamless);
	}

	/**
	 * Charge a card server-to-server (seamless). Card data is collected on the
	 * PayFlow host page and sent to Commerce Hub directly; PayFlow drives the 3DS
	 * redirect when one is returned. Only CARD is supported.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const pt = order.payment_method_details?.type;
		if (pt !== 'CARD') {
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: `Fiserv seamless supports CARD only, got ${pt}` },
			};
		}

		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const cd = order.payment_method_details.card_details;
			const { expirationMonth, expirationYear } = parseExpiry(cd.exp_date);

			const payload = {
				amount: {
					total: Number(order.amount).toFixed(2),
					currency: (order.curr_code || '').toUpperCase(),
				},
				source: {
					sourceType: 'PaymentCard',
					card: {
						cardData: cd.card_number,
						expirationMonth,
						expirationYear,
						securityCode: cd.card_cvv,
					},
				},
				transactionDetails: {
					captureFlag: true,
					merchantOrderId: order.merchant_order_token || order.trans_id,
					merchantTransactionId: order.trans_id,
				},
				merchantDetails: {
					merchantId: credential.MERCHANT_ID,
					terminalId: credential.TERMINAL_ID,
				},
			};

			const bodyString = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}/ch/payments/v1/payments`, bodyString, {
				headers: this._signedHeaders(bodyString, credential),
				metadata: { reqId, order, name: AcqName.fiserv, type: Type.seamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const gateway = resp.gatewayResponse || {};
			const state = gateway.transactionState || '';
			const transactionId = gateway.transactionProcessingDetails?.transactionId || null;
			if (transactionId) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: transactionId });
			}

			// 3DS / additional authentication required -> redirect the customer.
			const redirectUrl = this._extract3dsRedirect(resp);
			if (FISERV_ACTION_STATES.includes(state) || (redirectUrl && !FISERV_SUCCESS_STATES.includes(state))) {
				if (redirectUrl) {
					return {
						status: true,
						type: viewTypes.POST_FORM,
						form: '',
						method: 'get',
						action_url: redirectUrl,
					};
				}
				// Authentication required but no redirect target — treat as a failure.
				await this._persistFailure(order, {
					source: FAILURE_SOURCES.ACQUIRER,
					code: state,
					message: 'Fiserv requires authentication but returned no redirect URL',
					step: FAILURE_STEPS.THREE_DS,
					raw: { transactionState: state, transactionId },
				});
				return this._renderError('Payment processing error');
			}

			// Success -> hand control back to our own response handler.
			if (FISERV_SUCCESS_STATES.includes(state)) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline / failure — persist acquirer-wise classification
			// (additive; the status flow is unchanged).
			const processor = resp.paymentReceipt?.processorResponseDetails || resp.processorResponseDetails || {};
			const failureInput = classifyFiservFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			await this._persistFailure(order, {
				...failureInput,
				raw: {
					transactionState: state || null,
					transactionId,
					responseCode: processor.responseCode || null,
					responseMessage: processor.responseMessage || null,
					hostResponseCode: processor.hostResponseCode || null,
					hostResponseMessage: processor.hostResponseMessage || null,
				},
			});
			return this._renderError(`Fiserv payment failed (status: ${state || 'UNKNOWN'})`);
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.error?.[0]?.message || e.message || 'Fiserv payment failed';
			console.error('FiservSeamlessClient createOrder error:', apiError);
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
			await this._persistFailure(order, { ...failureInput, raw: null });
			return this._renderError('Payment processing error');
		}
	}

	/** Query a transaction's status via Commerce Hub transaction inquiry. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const inquiryBody = JSON.stringify({
				referenceTransactionDetails: { referenceTransactionId: order.temp_order_id },
				merchantDetails: { merchantId: credential.MERCHANT_ID, terminalId: credential.TERMINAL_ID },
			});

			const response = await axios.post(`${baseUrl}/ch/payments/v1/transaction-inquiry`, inquiryBody, {
				headers: this._signedHeaders(inquiryBody, credential),
				metadata: { reqId, order, name: AcqName.fiserv, type: Type.seamless, steps: Steps.statusCheck },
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
					payment_id: transactionId || order.temp_order_id,
					raw_response: tx,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('FiservSeamlessClient statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: error.message || 'Status check failed',
					payment_ref: order.trans_id,
					raw_response: error.response?.data || { error: error.message },
					...toStatusFailureFields({
						source,
						code: 'STATUS_CHECK_EXCEPTION',
						message: error.message || 'Fiserv status check failed',
						step: FAILURE_STEPS.AUTHORIZATION,
					}),
				},
			};
		}
	}

	/** Refund a captured Commerce Hub transaction (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.fiserv, Type.seamless);
			const payload = {
				referenceTransactionDetails: { referenceTransactionId: order.temp_order_id },
				amount: {
					total: Number(convertedAmount).toFixed(2),
					currency: (order.curr_code || '').toUpperCase(),
				},
				merchantDetails: { merchantId: credential.MERCHANT_ID, terminalId: credential.TERMINAL_ID },
			};

			const bodyString = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}/ch/payments/v1/refunds`, bodyString, {
				headers: this._signedHeaders(bodyString, credential),
				metadata: { reqId, order, name: AcqName.fiserv, type: Type.seamless, steps: Steps.refundOrder },
			});

			const gateway = response.data?.gatewayResponse || {};
			return {
				success: true,
				status_code: gateway.transactionState,
				refundid: gateway.transactionProcessingDetails?.transactionId,
				raw_response: response.data,
			};
		} catch (error) {
			console.error('FiservSeamlessClient refund error:', error.response?.data?.error?.[0]?.message || error.message);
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
	 * configured; the dispatcher passes the acquirer credential on
	 * `webhookData.credential`. TODO(go-live): confirm the webhook signature
	 * scheme (header name and signed string).
	 */
	async webhook(webhookData) {
		try {
			const { headers = {}, rawBody = '', body = {}, credential = {} } = webhookData || {};
			const secret = credential.WEBHOOK_SECRET || credential.API_SECRET;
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
			console.error('FiservSeamlessClient webhook error:', error.message);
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

	/**
	 * Extracts a 3DS challenge redirect URL from a charge response.
	 * TODO(go-live): confirm the field path — assumed candidates only.
	 */
	_extract3dsRedirect(resp) {
		const gateway = resp.gatewayResponse || {};
		return (
			resp.redirectUrl ||
			resp.authenticationDetails?.redirectUrl ||
			resp.authenticationDetails?.stepUpUrl ||
			resp.secure3dResponse?.acsURL ||
			gateway.redirectionUrl ||
			null
		);
	}

	_renderError(message) {
		return {
			status: false,
			type: viewTypes.RENDER,
			render_data: { view_name: 'error', message },
		};
	}

	async _persistFailure(order, failureInput) {
		try {
			await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
		} catch (_dbErr) {
			console.error('Failed to persist Fiserv createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { FiservSeamlessClient };
