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

// SPayLater (ShopeePay / SeaMoney PayLater) BNPL seamless (S2S) client — South
// East Asia (SG/MY/ID/TH/VN/PH) + Gulf ShopeePay markets.
//
// Flow (S2S): createOrder POSTs a signed order to the ShopeePay Open API
// (`/v3/payment/pay`) server-to-server and returns the ShopeePay-hosted
// `redirect_url` (the PayLater consent/authorisation page) to the merchant via
// the seamless envelope — the merchant/host drives the redirect. ShopeePay
// returns the customer to our response URL and independently POSTs an async,
// HMAC-signed payment callback to our `callback_url`. statusCheck polls
// `/v3/payment/query` for the authoritative status. SPayLater is a BNPL wallet
// flow — there is NO raw card entry; the seamless variant differs from the
// non-seamless sibling ONLY in the createOrder return envelope.
//
// ============================================================================
// TODO(go-live) — the ShopeePay Open API / SeaMoney PayLater public docs are
// VERY limited. EVERYTHING below is a reasonable model built from partial
// public material and MUST be verified against the live ShopeePay partner
// integration guide (and the merchant's onboarding pack) BEFORE enabling:
//   1. HMAC scheme — the exact signature base string
//      `${method}|${path}|${timestamp}|${bodyString}`, the header names
//      (`X-Timestamp`, `Authorization: Signature keyVersion=1, nonce=...,
//      signature=<HMAC>`), the key version, the nonce format, whether the body
//      must be canonicalised, and which credential key signs (SECRET_KEY).
//   2. Endpoints — `/v3/payment/pay`, `/v3/payment/query`,
//      `/v3/payment/refund` paths + HTTP verbs.
//   3. CURRENCY UNITS — see the MONEY block on _buildPaymentPayload below.
//      Shopee markets include ZERO-DECIMAL currencies (IDR, VND); the *100
//      minor-unit multiplier is WRONG for those. Confirm the multiplier PER
//      CURRENCY before sending live amounts.
//   4. Status vocab — success set ['SUCCESS','PAID','COMPLETED'] and decline
//      set ['FAILED','EXPIRED','CANCELLED']; confirm the real status field name
//      and value list, and where the ShopeePay transaction id lives.
//   5. Region base URLs — sandbox `https://open.test.shopeepay.com`; the live
//      per-region host(s) come from credential.BASE_URL and MUST be confirmed.
//   6. Webhook — the signed-callback header name, the exact signed base string,
//      and whether SeaMoney sends success-only or success+failure callbacks.
//      Status MUST be re-confirmed via statusCheck before fulfilment.
//   7. Credentials — PARTNER_ID / MERCHANT_ID / SECRET_KEY names and whether
//      partner_id/merchant_ext_id also travel as headers.
//   8. SEAMLESS ENVELOPE — confirm the seamless response envelope against
//      createSeamlessPayment() and processSeamlessPaymentS2S().
// ============================================================================

// TODO(go-live): sandbox host — confirm live per-region hosts (credential.BASE_URL).
const DEFAULT_BASE_URL = 'https://open.test.shopeepay.com';

// TODO(go-live): confirm the ShopeePay signature key version.
const SIGNATURE_KEY_VERSION = 1;

// ShopeePay statuses that count as paid (TODO(go-live): confirm vocab).
const SPAYLATER_SUCCESS_STATUSES = ['SUCCESS', 'PAID', 'COMPLETED'];
// Terminal decline statuses (documentary — TODO(go-live): confirm vocab):
// ['FAILED', 'EXPIRED', 'CANCELLED']. Non-success is treated as a decline.
// Statuses that mean the customer abandoned/cancelled on the ShopeePay page.
const SPAYLATER_USER_CANCEL_STATUSES = ['CANCELLED'];
// Return-URL markers set on our redirect/cancel URLs.
const SPAYLATER_CANCEL_RETURN_MARKERS = ['CANCEL', 'ABANDON'];
// ShopeePay error codes that indicate a bad request / signature error our side.
const SPAYLATER_VALIDATION_ERROR_CODES = [
	'INVALID_REQUEST',
	'INVALID_SIGNATURE',
	'SIGNATURE_MISMATCH',
	'VALIDATION_ERROR',
	'MISSING_PARAMETER',
];

/**
 * Classifies a non-success SPayLater payload (query response, error body, or
 * webhook callback). Customer cancellation/abandonment maps to USER, a request
 * validation or signature error maps to OUR_END, everything else is an ACQUIRER
 * decline. BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - ShopeePay response/callback payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifySpaylaterFailure(payload = {}) {
	const status = String(payload.status || payload.event || '').toUpperCase();
	const errorCode = payload.error_code || payload.error || payload.errcode || null;
	const errorCodeUpper = String(errorCode || '').toUpperCase();
	const errorMessage = payload.error_message || payload.debug_message || payload.message || null;
	const code = errorCode || payload.status || payload.event || null;
	let source;
	let message;
	if (SPAYLATER_USER_CANCEL_STATUSES.includes(status) || /cancel|abandon/i.test(errorMessage || '')) {
		source = FAILURE_SOURCES.USER;
		message = errorMessage || 'Payment cancelled by customer on ShopeePay page';
	} else if (
		SPAYLATER_VALIDATION_ERROR_CODES.includes(errorCodeUpper) ||
		/signature|invalid.?request/i.test(errorMessage || '')
	) {
		source = FAILURE_SOURCES.OUR_END;
		message = errorMessage || `SPayLater request validation failed (${errorCode || 'INVALID_REQUEST'})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = errorMessage || `SPayLater payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code: code != null ? String(code) : null,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class SpaylaterSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.spaylater, Type.seamless);
	}

	/**
	 * Creates a SPayLater payment server-to-server and returns the ShopeePay
	 * hosted PayLater consent page (`redirect_url`) to the merchant via the
	 * seamless envelope.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { PARTNER_ID, SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!PARTNER_ID || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required SPayLater credentials');
			return this._errorRender('SPayLater configuration error');
		}

		try {
			// TODO(go-live): confirm path `/v3/payment/pay`.
			const path = '/v3/payment/pay';
			const payload = this._buildPaymentPayload(order, credential);
			const bodyString = JSON.stringify(payload);

			const response = await axios.post(`${baseUrl}${path}`, payload, {
				headers: this._authHeaders(credential, 'POST', path, bodyString),
				metadata: { reqId, order, name: AcqName.spaylater, type: Type.seamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			// ShopeePay may nest the payload under `data`.
			const redirectUrl = resp.redirect_url || resp.data?.redirect_url;
			if (redirectUrl) {
				// Persist our own reference; the ShopeePay transaction id is bound
				// later (statusCheck / webhook) to acquirer_transaction_id.
				await Order.updateOne({ _id: order._id }, { temp_order_id: order.trans_id });

				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			// Acquirer responded but did not return a redirect URL.
			const failureInput = classifySpaylaterFailure(resp);
			await this._persistCreateOrderFailure(order, failureInput.code || 'CREATE_ORDER_FAILED', failureInput.message, {
				source: failureInput.source === FAILURE_SOURCES.USER ? FAILURE_SOURCES.ACQUIRER : failureInput.source,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.error_message || errBody.message || e.message || 'SPayLater order creation failed';
			console.error('Error in createOrder spaylater_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (SPAYLATER_VALIDATION_ERROR_CODES.includes(String(errBody.error_code || '').toUpperCase())) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, errBody.error_code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source,
			});
			return this._errorRender('Payment processing error');
		}
	}

	/**
	 * Confirms the final SPayLater status. A cancel marker on the return URL
	 * maps straight to USER; otherwise polls `/v3/payment/query` and maps the
	 * status field against the success/decline vocab.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};

			// Customer abandoned/cancelled on the ShopeePay page — no acquirer call.
			if (SPAYLATER_CANCEL_RETURN_MARKERS.includes(String(callback.spaylater_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on ShopeePay page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.spaylater_status).toUpperCase(),
					message: 'Payment cancelled by customer on ShopeePay page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const referenceId = order.temp_order_id || order.trans_id;
			// TODO(go-live): confirm path `/v3/payment/query`.
			const path = '/v3/payment/query';
			const payload = { partner_id: credential.PARTNER_ID, reference_id: referenceId };
			const bodyString = JSON.stringify(payload);

			const response = await axios.post(`${baseUrl}${path}`, payload, {
				headers: this._authHeaders(credential, 'POST', path, bodyString),
				metadata: { reqId, order, name: AcqName.spaylater, type: Type.seamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			// ShopeePay may nest the payload under `data`.
			const data = resp.data || resp;
			const status = String(data.status || '').toUpperCase();
			// TODO(go-live): confirm the ShopeePay transaction id field name.
			const transactionId = data.transaction_id || data.payment_id || data.trans_id || '';

			if (transactionId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: String(transactionId) });
			}

			const isSuccess = SPAYLATER_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifySpaylaterFailure(data));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: status || 'PENDING',
					payment_ref: data.reference_id || referenceId,
					payment_id: transactionId ? String(transactionId) : '',
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('SPayLater statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'SPayLater status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Refunds a captured SPayLater payment via `/v3/payment/refund`, keyed by
	 * our original `reference_id` with a unique `refund_reference_id`.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const referenceId = order.temp_order_id || order.trans_id;

			if (!referenceId) {
				return {
					success: false,
					status_code: 'REFUND_NO_PAYMENT_ID',
					message: 'Missing SPayLater reference id for refund',
				};
			}

			// TODO(go-live): convertRefundAmount defaults to raw cents for
			// SPayLater (see common.js) — this MUST be revisited for zero-decimal
			// Shopee currencies (IDR/VND) alongside the createOrder money block.
			const amount = convertRefundAmount(refundAmount, AcqName.spaylater, Type.seamless);
			const refundReferenceId = `${referenceId}-R${Date.now()}`;
			// TODO(go-live): confirm path `/v3/payment/refund`.
			const path = '/v3/payment/refund';
			const payload = {
				partner_id: credential.PARTNER_ID,
				reference_id: referenceId,
				refund_reference_id: refundReferenceId,
				amount,
				currency: (order.curr_code || '').toUpperCase(),
			};
			const bodyString = JSON.stringify(payload);

			const response = await axios.post(`${baseUrl}${path}`, payload, {
				headers: this._authHeaders(credential, 'POST', path, bodyString),
				metadata: { reqId, order, name: AcqName.spaylater, type: Type.seamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const data = resp.data || resp;
			const status = String(data.status || '').toUpperCase();
			const accepted =
				SPAYLATER_SUCCESS_STATUSES.includes(status) || Boolean(data.refund_id || data.refund_reference_id);

			return {
				success: accepted,
				status_code: accepted ? 'REFUND_INITIATED' : 'REFUND_FAILED',
				message: data.error_message || data.message || (accepted ? 'Refund initiated' : 'Refund failed'),
				payment_ref: data.refund_id ? String(data.refund_id) : refundReferenceId,
				payment_id: order.acquirer_transaction_id || referenceId,
				raw_response: resp,
			};
		} catch (error) {
			console.error('SPayLater refund error:', error.response?.data || error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	/**
	 * Handles ShopeePay async payment callbacks. The callback is HMAC-signed
	 * (TODO(go-live): confirm the signed base string + header name); the status
	 * MUST still be re-confirmed via statusCheck before fulfilment. On a failure
	 * status the failure is classified with a WEBHOOK step.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { body = {}, headers = {} } = webhookData || {};
			const verified = this._verifyWebhookSignature(credential, body, headers);

			// ShopeePay may nest the payload under `data`.
			const payload = body.data || body;
			const status = String(payload.status || payload.event || '').toUpperCase();
			const paymentId = payload.transaction_id || payload.payment_id || body.transaction_id || '';
			const isSuccess = verified && SPAYLATER_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && (status || !verified)) {
				const failureInput = verified ? classifySpaylaterFailure(payload) : this._signatureFailure();
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				verified,
				data: {
					status_code: status || (verified ? '' : 'SIGNATURE_MISMATCH'),
					payment_ref: payload.reference_id || '',
					payment_id: paymentId ? String(paymentId) : '',
					raw_response: body,
					...failureDetails,
				},
				acqName: `${AcqName.spaylater}_${Type.seamless}`,
			};
		} catch (error) {
			console.error('SPayLater webhook error:', error.message);
			return { success: false, verified: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Builds the ShopeePay `/v3/payment/pay` request body.
	 *
	 * ============================ MONEY (go-live) ============================
	 * Amount is sent in MINOR units via `Math.round(Number(order.amount) * 100)`.
	 * WARNING: Shopee markets include ZERO-DECIMAL currencies — IDR (Indonesia)
	 * and VND (Vietnam) have NO minor unit, so the *100 multiplier is WRONG for
	 * them and would overcharge 100x. The multiplier MUST be confirmed PER
	 * CURRENCY against the live ShopeePay spec before enabling any market.
	 * ========================================================================
	 */
	_buildPaymentPayload(order, credential) {
		// TODO(go-live): per-currency minor-unit multiplier — see MONEY block above.
		const amountMinor = Math.round(Number(order.amount) * 100);
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		return {
			partner_id: credential.PARTNER_ID,
			merchant_ext_id: credential.MERCHANT_ID || credential.PARTNER_ID,
			reference_id: order.trans_id,
			amount: amountMinor,
			currency: (order.curr_code || '').toUpperCase(),
			payment_method: 'spaylater',
			redirect_url: `${responseUrl}?spaylater_status=return`,
			callback_url: `${responseUrl}?spaylater_status=callback`,
		};
	}

	/**
	 * Builds the ShopeePay signed request headers. The HMAC-SHA256 base is
	 * `${method}|${path}|${timestamp}|${bodyString}` keyed by SECRET_KEY. The
	 * SECRET_KEY is NEVER placed in a header or logged — only the derived
	 * signature travels.
	 * TODO(go-live): confirm the exact base string, header names, and key version.
	 * @param {object} credential - Acquirer credentials
	 * @param {string} method - HTTP method (upper-cased)
	 * @param {string} path - Request path (no host)
	 * @param {string} bodyString - Serialised request body
	 * @returns {object} Request headers
	 */
	_authHeaders(credential, method, path, bodyString) {
		const timestamp = Math.floor(Date.now() / 1000).toString();
		const nonce = crypto.randomBytes(16).toString('hex');
		const baseString = `${method}|${path}|${timestamp}|${bodyString}`;
		const signature = this._hmac(baseString, credential.SECRET_KEY);
		return {
			'Content-Type': 'application/json',
			'X-Timestamp': timestamp,
			Authorization: `Signature keyVersion=${SIGNATURE_KEY_VERSION}, nonce=${nonce}, signature=${signature}`,
		};
	}

	/**
	 * Verifies a ShopeePay webhook signature. The signature header carries the
	 * HMAC-SHA256 of the raw body keyed by SECRET_KEY.
	 * TODO(go-live): confirm the exact header name and signed base string.
	 * @param {object} credential - Acquirer credentials
	 * @param {object|string} body - Webhook body
	 * @param {object} headers - Webhook headers
	 * @returns {boolean} Whether the signature verified
	 */
	_verifyWebhookSignature(credential, body, headers = {}) {
		const secret = credential?.SECRET_KEY;
		const rawSignature = String(headers['x-signature'] || headers['authorization'] || (body && body.signature) || '');
		if (!secret || !rawSignature) {
			return false;
		}
		// The Authorization form wraps the hmac as `... signature=<HMAC>`.
		const receivedHex = rawSignature.includes('signature=')
			? rawSignature.split('signature=').pop().trim()
			: rawSignature;
		const bodyString = typeof body === 'string' ? body : JSON.stringify(body || {});
		const computed = this._hmac(bodyString, secret);
		// timingSafeEqual throws on length mismatch, so length-check first.
		return (
			receivedHex.length === computed.length && crypto.timingSafeEqual(Buffer.from(receivedHex), Buffer.from(computed))
		);
	}

	_hmac(input, key) {
		return crypto.createHmac('sha256', key).update(input).digest('hex');
	}

	_signatureFailure() {
		return {
			source: FAILURE_SOURCES.OUR_END,
			code: 'SIGNATURE_MISMATCH',
			message: 'SPayLater webhook signature verification failed',
		};
	}

	_errorRender(errormsg) {
		return {
			status: false,
			type: viewTypes.RENDER,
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
			console.error('Failed to persist SPayLater createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { SpaylaterSeamlessClient };
