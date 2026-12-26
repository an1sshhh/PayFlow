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

// Grab PayLater BNPL seamless (S2S) client (GrabPay Partner API, One-Time Charge).
//
// Flow (S2S): 1) charge init (POST /grabpay/partner/v2/charge/init) →
// { request, transactionID }; 2) return the Grab checkout / authorize URL to the
// merchant through the seamless response envelope so PayFlow can drive the redirect
// (Grab PayLater is BNPL — there is NO raw card entry; "seamless" here means the
// charge is initiated server-to-server and the redirect URL is handed back to the
// caller rather than rendered from a hosted-page template). Grab returns the
// customer to our response URL and (also) posts a signed webhook. statusCheck
// reads the charge status (GET /grabpay/partner/v2/charge/{partnerTxID}/status).
// Refunds go through POST /grabpay/partner/v2/refund.
//
// The HMAC/_authHeaders/_signature helpers, classifyGrabPaylaterFailure,
// statusCheck / refund / webhook and money handling are IDENTICAL to the Grab
// PayLater non-seamless sibling; the ONLY difference is that createOrder returns
// the Grab checkout redirect URL via the seamless envelope.
//
// ============================================================================
// TODO(go-live) — this client is built from the LIMITED public GrabPay Partner
// API material; the whole integration MUST be verified against the live Grab
// partner integration guide (and the assigned partner/onboarding contact)
// BEFORE enabling in production. Numbered items:
//   1. OAUTH: confirm the exact GrabID OAuth2 flow that mints ACCESS_TOKEN
//      (client-credentials vs authorization-code), the token endpoint, scopes,
//      and refresh handling. This client assumes a pre-provisioned
//      credential.ACCESS_TOKEN.
//   2. HMAC SIGNATURE: confirm the canonical base string and header names.
//      Modelled here as HMAC-SHA256(base64) over
//      `${method}\n${contentType}\n${date}\n${path}\n${bodyHash}\n` keyed by
//      credential.PARTNER_SECRET, sent in `X-GID-AUX-POP`; confirm whether the
//      signature belongs in `X-GID-AUX-POP`, `Authorization`, or both, and the
//      exact `Date` format and bodyHash (sha256 base64) expectation.
//   3. ENDPOINTS: confirm charge/init, charge/{txID}/status, refund paths and
//      API version (v2 assumed) per region.
//   4. CURRENCY MINOR-UNITS: `amount` is sent as `Math.round(amount * 100)`.
//      Several Grab markets use ZERO-DECIMAL currencies (e.g. IDR, VND) where
//      NO *100 applies — the minor-unit multiplier MUST be confirmed per
//      currency before go-live (see _toMinorUnits).
//   5. STATUS VOCAB: success = ['success','settled']; declines 'failed' /
//      'cancelled'. Confirm the full Grab charge-status vocabulary.
//   6. REGION BASE URLs: staging `https://partner-gateway.stg-myteksi.com`,
//      prod `https://partner-gateway.grab.com` (credential.BASE_URL); confirm
//      per-region hosts (SG/MY/ID/VN/TH/PH).
//   7. CHECKOUT REDIRECT: confirm whether the customer is sent to a GrabID
//      OAuth2 authorize URL or to a checkout link returned by charge/init
//      (see _buildCheckoutUrl).
//   8. WEBHOOK: confirm the webhook signature scheme/header and the payload
//      shape; status is always re-confirmed via statusCheck before fulfilment.
//   9. SEAMLESS ENVELOPE: confirm the seamless response envelope against
//      createSeamlessPayment() and processSeamlessPaymentS2S().
// ============================================================================

// Region base URLs — prod default; staging is partner-gateway.stg-myteksi.com.
// TODO(go-live) item 6: confirm per-region hosts (credential.BASE_URL).
const DEFAULT_BASE_URL = 'https://partner-gateway.grab.com';

// Charge statuses that count as paid. TODO(go-live) item 5.
const GRAB_SUCCESS_STATUSES = ['SUCCESS', 'SETTLED'];
// Statuses / return markers that mean the customer abandoned on the Grab page.
const GRAB_USER_CANCEL_STATUSES = ['CANCELLED', 'CANCELED', 'CANCEL', 'BACK', 'USER_CANCELLED'];
// Return-URL markers set on our cancel/back merchant URLs.
const GRAB_CANCEL_RETURN_MARKERS = ['CANCEL', 'BACK'];
// Grab error codes that indicate a bad/invalid request from our side (bad
// argument, bad signature, unauthorised). TODO(go-live) item 2/3.
const GRAB_VALIDATION_ERROR_CODES = [
	'INVALID_ARGUMENT',
	'INVALID_REQUEST',
	'INVALID_SIGNATURE',
	'VALIDATION_ERROR',
	'UNAUTHORIZED',
	'4000',
	'4001',
	'4003',
];

/**
 * Classifies a non-success Grab PayLater payload (charge status, refund
 * response, error body, or webhook event). Customer cancellation/abandon on
 * the Grab page maps to USER, a validation/signature/auth failure maps to
 * OUR_END, everything else is an ACQUIRER decline. BNPL has no 3DS step, so
 * the step is AUTHORIZATION.
 * @param {object} payload - Grab response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyGrabPaylaterFailure(payload = {}) {
	const status = String(payload.status || payload.type || payload.event_type || '').toUpperCase();
	const errorCode = payload.error_code || payload.errorCode || payload.code || null;
	const errorMessage = payload.error_message || payload.errorMessage || payload.message || payload.msg || null;
	const code = errorCode || payload.status || payload.type || payload.event_type || null;
	const signatureInvalid = payload.signature_valid === false;
	let source;
	let message;
	if (GRAB_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Grab page';
	} else if (signatureInvalid || GRAB_VALIDATION_ERROR_CODES.includes(String(errorCode || '').toUpperCase())) {
		source = FAILURE_SOURCES.OUR_END;
		message = errorMessage || `Grab request validation failed (${code || 'INVALID_REQUEST'})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = errorMessage || `Grab PayLater payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class GrabPaylaterSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.grabpaylater, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { PARTNER_SECRET, ACCESS_TOKEN } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!PARTNER_SECRET || !ACCESS_TOKEN) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Grab PayLater credentials');
			return this._errorRender('Grab PayLater configuration error');
		}

		try {
			// One-Time Charge init. Amount is minor units (TODO(go-live) item 4 —
			// zero-decimal currencies MUST NOT be multiplied by 100).
			const path = '/grabpay/partner/v2/charge/init';
			const payload = this._buildChargePayload(order, credential);
			const body = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}${path}`, payload, {
				headers: this._authHeaders(credential, 'POST', path, body),
				metadata: { reqId, order, name: AcqName.grabpaylater, type: Type.seamless, steps: Steps.createOrder },
			});

			const init = response.data || {};
			const transactionId = init.transactionID || init.transactionId || null;
			if (!transactionId) {
				await this._persistCreateOrderFailure(order, 'CHARGE_INIT_FAILED', 'Grab charge init failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._errorRender('Payment processing error');
			}

			// Persist the Grab transaction id and hand the Grab checkout / authorize
			// URL back to the merchant via the seamless envelope (TODO(go-live)
			// items 7 and 9).
			await Order.updateOne({ _id: order._id }, { temp_order_id: transactionId });

			return {
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: this._buildCheckoutUrl(baseUrl, init, order),
			};
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.error_message || errBody.message || e.message || 'Grab order creation failed';
			console.error('Error in createOrder grab_paylater_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (GRAB_VALIDATION_ERROR_CODES.includes(String(errBody.error_code || errBody.code || '').toUpperCase())) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(
				order,
				errBody.error_code || errBody.code || 'CREATE_ORDER_EXCEPTION',
				apiError,
				{
					source,
				}
			);
			return this._errorRender('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};

			// 1) Customer abandoned on the Grab page — no acquirer call needed.
			if (GRAB_CANCEL_RETURN_MARKERS.includes(String(callback.grab_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Grab page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.grab_status).toUpperCase(),
					message: 'Payment cancelled by customer on Grab page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 2) Read the charge status by our partner transaction id.
			const path = `/grabpay/partner/v2/charge/${order.trans_id}/status`;
			const response = await axios.get(`${baseUrl}${path}`, {
				headers: this._authHeaders(credential, 'GET', path, ''),
				metadata: { reqId, order, name: AcqName.grabpaylater, type: Type.seamless, steps: Steps.statusCheck },
			});

			const charge = response.data || {};
			const status = String(charge.status || '').toUpperCase();
			const isSuccess = GRAB_SUCCESS_STATUSES.includes(status);
			const transactionId = charge.txID || charge.transactionID || charge.transactionId || order.temp_order_id || '';

			if (isSuccess && transactionId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: transactionId });
			}

			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyGrabPaylaterFailure(charge));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: charge.status || 'FAILED',
					payment_ref: charge.partnerTxID || order.trans_id,
					payment_id: transactionId,
					raw_response: charge,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Grab PayLater statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Grab PayLater status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const grabTxId = order.acquirer_transaction_id;
			if (!grabTxId) {
				throw new Error('Unable to resolve Grab transaction id for refund');
			}

			// convertRefundAmount defaults to raw cents for GRABPAYLATER_SL (not
			// listed in common.js decimal combos) — TODO(go-live) item 4: confirm
			// per-currency minor-units before enabling refunds.
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.grabpaylater, Type.seamless);
			const path = '/grabpay/partner/v2/refund';
			const payload = {
				partnerTxID: order.trans_id,
				txID: grabTxId,
				amount: convertedAmount,
				currency: (order.curr_code || '').toUpperCase(),
				description: `Refund for ${order.trans_id}`,
			};
			const body = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}${path}`, payload, {
				headers: this._authHeaders(credential, 'POST', path, body),
				metadata: { reqId, order, name: AcqName.grabpaylater, type: Type.seamless, steps: Steps.refundOrder },
			});

			const refundData = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: refundData.refundTxID || refundData.txID || order.trans_id,
				payment_id: grabTxId,
				raw_response: refundData,
			};
		} catch (err) {
			console.error('Grab PayLater refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			return {
				success: false,
				message: errBody.error_message || errBody.message || err.message,
				error_code: errBody.error_code || errBody.code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Grab charge/refund webhook notifications. Grab signs the
	 * notification via HMAC — verify best-effort (TODO(go-live) item 8) and, on
	 * a non-success event, classify with the WEBHOOK step. Status is always
	 * re-confirmed via statusCheck before fulfilment.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.charge || body.data || body;
			const paymentId = payload.txID || payload.transactionID || body.txID || query.txID || '';
			const status = String(payload.status || payload.type || body.type || query.status || '').toUpperCase();

			// Best-effort HMAC verification of the raw notification (TODO(go-live)
			// item 8: confirm the signature scheme/header). A failed verification
			// is surfaced to the classifier as an OUR_END signature error.
			const signatureValid = this._verifyWebhookSignature(webhookData, credential);
			const isSuccess = signatureValid && GRAB_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess) {
				const failureInput = classifyGrabPaylaterFailure({ ...payload, status, signature_valid: signatureValid });
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.partnerTxID || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Grab PayLater webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Computes the Grab HMAC-SHA256 signature (base64) over a canonical base
	 * string, keyed by the partner secret. TODO(go-live) item 2: confirm the
	 * exact base string. Never logs the secret.
	 */
	_signature(secret, baseString) {
		return crypto
			.createHmac('sha256', secret || '')
			.update(baseString, 'utf8')
			.digest('base64');
	}

	/**
	 * Builds the Grab request headers: an OAuth Bearer token plus the HMAC
	 * proof-of-possession signature. Secrets (PARTNER_SECRET, ACCESS_TOKEN) are
	 * never passed to the logger — axios metadata carries only reqId/order/name.
	 * TODO(go-live) item 1/2: confirm OAuth flow and header names.
	 */
	_authHeaders(credential, method, path, bodyString) {
		const contentType = 'application/json';
		const date = new Date().toUTCString();
		const bodyHash = crypto
			.createHash('sha256')
			.update(bodyString || '', 'utf8')
			.digest('base64');
		const baseString = `${method}\n${contentType}\n${date}\n${path}\n${bodyHash}\n`;
		const signature = this._signature(credential.PARTNER_SECRET, baseString);
		return {
			'Content-Type': contentType,
			Date: date,
			Authorization: `Bearer ${credential.ACCESS_TOKEN || ''}`,
			'X-GID-AUX-POP': signature,
		};
	}

	/**
	 * Verifies the HMAC signature on an inbound webhook against PARTNER_SECRET.
	 * Best-effort — returns true when no signature/secret is present (so the
	 * caller still re-confirms via statusCheck). TODO(go-live) item 8: confirm
	 * the exact signed content and header.
	 */
	_verifyWebhookSignature(webhookData = {}, credential = {}) {
		const { headers = {}, rawBody, body = {} } = webhookData;
		const provided = headers['x-gid-aux-pop'] || headers['X-GID-AUX-POP'] || null;
		if (!provided || !credential.PARTNER_SECRET) {
			return true;
		}
		try {
			const payloadString = typeof rawBody === 'string' ? rawBody : JSON.stringify(body);
			const expected = this._signature(credential.PARTNER_SECRET, payloadString);
			const expectedBuf = Buffer.from(expected);
			const providedBuf = Buffer.from(provided);
			return expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);
		} catch (_e) {
			return false;
		}
	}

	/**
	 * Converts an order amount to Grab minor units.
	 * TODO(go-live) item 4: some Grab markets use ZERO-DECIMAL currencies
	 * (IDR, VND) where NO *100 applies — the multiplier MUST be confirmed per
	 * currency against the live spec before enabling.
	 */
	_toMinorUnits(order) {
		return Math.round(Number(order.amount) * 100);
	}

	_buildChargePayload(order, credential) {
		return {
			partnerTxID: order.trans_id,
			partnerGroupTxID: order.group_id || order.trans_id,
			amount: this._toMinorUnits(order),
			currency: (order.curr_code || '').toUpperCase(),
			description: order.ord_title || order.desc || order.trans_id,
			metaInfo: {
				merchantID: credential.MERCHANT_ID || credential.PARTNER_ID || '',
				orderID: String(order._id),
			},
		};
	}

	/**
	 * Builds the checkout/authorize URL handed back to the merchant. Prefers a
	 * link returned by charge/init; otherwise falls back to a request-string
	 * redirect. TODO(go-live) item 7: confirm whether this is a GrabID OAuth2
	 * authorize URL or a returned checkout link.
	 */
	_buildCheckoutUrl(baseUrl, init, order) {
		if (init.checkoutURL || init.redirectURL) {
			return init.checkoutURL || init.redirectURL;
		}
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		const request = encodeURIComponent(init.request || '');
		const redirect = encodeURIComponent(responseUrl);
		return `${baseUrl}/grabpay/partner/v2/charge/redirect?request=${request}&redirect_uri=${redirect}`;
	}

	_errorRender(message) {
		return {
			status: false,
			type: viewTypes.RENDER,
			render_data: { view_name: 'error', message },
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
			console.error('Failed to persist Grab PayLater createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { GrabPaylaterSeamlessClient };
