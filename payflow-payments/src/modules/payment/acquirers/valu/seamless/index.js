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

// ValU BNPL seamless (S2S) client (Egypt). Same acquirer API as the non-seamless
// sibling: create a payment (POST /api/v1/payments) → ValU returns a
// `redirectUrl`. The ONLY difference from non-seamless is the createOrder return
// contract: instead of PayFlow driving the hosted redirect view, the S2S seamless
// flow hands the ValU `redirectUrl` back to the merchant via the seamless
// envelope (the merchant redirects the customer). statusCheck / refund / webhook
// / the HMAC helpers / the failure classifier are IDENTICAL to the non-seamless
// sibling. ValU is BNPL — there is NO raw card entry, so no card is collected on
// the PayFlow host page even in this seamless variant.
//
// !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!
// TODO(go-live) — ValU's public developer documentation is VERY limited. EVERY
// item below was modelled from general BNPL/gateway conventions and MUST be
// verified against the live ValU merchant integration guide before this client
// is enabled in any environment:
//
//   1. BASE_URL — the host is merchant-provisioned during ValU onboarding.
//      `credential.BASE_URL` (staging host) is authoritative; DEFAULT_BASE_URL is
//      a placeholder only and is almost certainly wrong for production.
//   2. AUTHENTICATION / SIGNATURE SCHEME — modelled as `Authorization: Bearer
//      <ACCESS_TOKEN>` + `X-Signature` = HMAC-SHA256(bodyString) keyed by
//      SECRET_KEY + `X-Merchant-Id` = MERCHANT_ID. Confirm the exact signature
//      base (raw JSON body? sorted params? timestamp/nonce included?), the digest
//      encoding (hex vs base64), the exact header names, and the token flow
//      (static token vs OAuth client-credentials exchange).
//   3. ENDPOINTS — create `/api/v1/payments`, status `/api/v1/payments/{id}`,
//      refund `/api/v1/payments/{id}/refund`. Paths, versions and HTTP verbs must
//      be confirmed.
//   4. REQUEST/RESPONSE SHAPE — request keys (merchantReference, amount, items,
//      customer, successUrl/failureUrl) and response keys (paymentId, redirectUrl,
//      status) are assumed. Confirm exact field names and nesting.
//   5. STATUS VOCABULARY — success = PAID/APPROVED/COMPLETED; declines =
//      FAILED/CANCELLED/EXPIRED. Confirm ValU's real status strings and which map
//      to success/decline/pending.
//   6. MONEY — ValU amounts are DECIMAL EGP (major units), sent as a 2dp string
//      (e.g. '499.00'), NOT minor units. The system refund amount is in cents, so
//      refunds go through convertRefundAmount(...VALU_SL) which divides by 100.
//      Confirm EGP decimal precision and whether any endpoint expects minor units.
//   7. WEBHOOK — ValU posts signed payment notifications. Signature verification
//      below is a MODEL only (see _verifyWebhookSignature). Confirm the signed
//      payload, header name, and algorithm, and always re-confirm via statusCheck
//      before fulfilment.
//   8. SEAMLESS RESPONSE ENVELOPE — createOrder returns the ValU `redirectUrl` to
//      the merchant via the seamless envelope ({ status, type, form, method,
//      action_url }). Confirm the seamless response envelope against
//      createSeamlessPayment() and processSeamlessPaymentS2S().
// !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!

// TODO(go-live): placeholder — the real host is merchant-provisioned by ValU.
const DEFAULT_BASE_URL = 'https://api.valu.com.eg';

// ValU payment statuses that count as paid.
const VALU_SUCCESS_STATUSES = ['PAID', 'APPROVED', 'COMPLETED'];
// Statuses that mean the payment did not complete (FAILED / CANCELLED / EXPIRED)
// are handled by classifyValuFailure's else/USER branches — no explicit list
// needed here.
// Statuses that mean the customer cancelled/abandoned on the ValU page.
const VALU_USER_CANCEL_STATUSES = ['CANCELLED'];
// Return-URL markers set on the failureUrl for a customer cancel.
const VALU_CANCEL_RETURN_MARKERS = ['CANCEL', 'CANCELLED'];
// ValU error codes that indicate a bad request / signature problem from our side.
const VALU_VALIDATION_ERROR_CODES = [
	'VALIDATION_ERROR',
	'BAD_REQUEST',
	'MISSING_FIELD',
	'INVALID_SIGNATURE',
	'SIGNATURE_ERROR',
	'INVALID_SIGNATURE_ERROR',
];

/**
 * Classifies a non-success ValU payload (payment status body, error body, or
 * webhook event). A customer cancellation on the hosted page maps to USER,
 * validation/signature errors map to OUR_END, everything else is an ACQUIRER
 * decline. BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - ValU response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyValuFailure(payload = {}) {
	const status = String(payload.status || payload.event_type || '').toUpperCase();
	const errorCode = payload.error_code || payload.errorCode || null;
	const errorMessage = payload.error_message || payload.errorMessage || payload.message || null;
	const code = errorCode || payload.status || payload.event_type || null;
	let source;
	let message;
	if (VALU_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on ValU page';
	} else if (errorCode && VALU_VALIDATION_ERROR_CODES.includes(String(errorCode).toUpperCase())) {
		source = FAILURE_SOURCES.OUR_END;
		message = errorMessage || `ValU request validation failed (${errorCode})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = errorMessage || `ValU payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class ValuSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.valu, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { ACCESS_TOKEN, SECRET_KEY, MERCHANT_ID } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!ACCESS_TOKEN || !SECRET_KEY || !MERCHANT_ID) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required ValU credentials');
			return this._errorRender('ValU configuration error');
		}

		try {
			// ValU amounts are DECIMAL EGP (major units), sent as a 2dp string.
			// TODO(go-live): confirm EGP decimal precision per live merchant spec.
			const amount = Number(order.amount).toFixed(2);
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const payload = {
				merchantReference: order.trans_id,
				amount,
				currency: 'EGP',
				items: this._buildItems(order, amount),
				customer: {
					email: order.billing_details?.email || '',
					phone: order.billing_details?.phone || order.billing_details?.mobile || '',
				},
				successUrl: `${responseUrl}?valu_status=success`,
				failureUrl: `${responseUrl}?valu_status=cancel`,
			};

			const bodyString = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}/api/v1/payments`, payload, {
				headers: this._authHeaders(credential, bodyString),
				metadata: { reqId, order, name: AcqName.valu, type: Type.seamless, steps: Steps.createOrder },
			});

			const data = response.data || {};
			const paymentId = data.paymentId || data.payment_id || '';
			if (data.redirectUrl && paymentId) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: paymentId });

				// Seamless (S2S): hand the ValU redirect URL back to the merchant.
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: data.redirectUrl,
				};
			}

			await this._persistCreateOrderFailure(order, data.status || 'PAYMENT_FAILED', 'ValU payment creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.error_message || errBody.message || e.message || 'ValU order creation failed';
			console.error('Error in createOrder valu_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (VALU_VALIDATION_ERROR_CODES.includes(String(errBody.error_code || '').toUpperCase())) {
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

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};

			// 1) Customer abandoned on the ValU page — no acquirer call needed.
			if (VALU_CANCEL_RETURN_MARKERS.includes(String(callback.valu_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on ValU page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.valu_status).toUpperCase(),
					message: 'Payment cancelled by customer on ValU page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 2) Read the payment back from ValU. The id comes from a persisted
			// acquirer_transaction_id, else from the return/webhook callback.
			const paymentId =
				order.acquirer_transaction_id || callback.paymentId || callback.payment_id || order.temp_order_id;
			if (!paymentId) {
				return this._statusFailure('FAILED', 'No ValU payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No ValU payment id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// GET has no body — sign an empty string.
			const response = await axios.get(`${baseUrl}/api/v1/payments/${paymentId}`, {
				headers: this._authHeaders(credential, ''),
				metadata: { reqId, order, name: AcqName.valu, type: Type.seamless, steps: Steps.statusCheck },
			});

			const payment = response.data || {};
			const status = String(payment.status || '').toUpperCase();
			const isSuccess = VALU_SUCCESS_STATUSES.includes(status);

			if (isSuccess && !order.acquirer_transaction_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: paymentId });
			}

			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyValuFailure(payment));
			}
			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: payment.status || (isSuccess ? 'PAID' : 'FAILED'),
					payment_ref: payment.merchantReference || order.trans_id,
					payment_id: paymentId,
					raw_response: payment,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('ValU statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'ValU status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.acquirer_transaction_id;
			if (!paymentId) {
				throw new Error('Unable to resolve ValU payment id for refund');
			}

			// VALU_SL is wired to divide by 100 in common.js → decimal EGP.
			// TODO(go-live): confirm EGP decimal handling on the refund endpoint.
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.valu, Type.seamless);
			const payload = { amount: String(convertedAmount), currency: 'EGP' };
			const bodyString = JSON.stringify(payload);

			const response = await axios.post(`${baseUrl}/api/v1/payments/${paymentId}/refund`, payload, {
				headers: this._authHeaders(credential, bodyString),
				metadata: { reqId, order, name: AcqName.valu, type: Type.seamless, steps: Steps.refundOrder },
			});

			const data = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: data.refundId || data.refund_id || order.trans_id,
				payment_id: paymentId,
				raw_response: data,
			};
		} catch (err) {
			console.error('ValU refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			return {
				success: false,
				message: errBody.error_message || errBody.message || err.message,
				error_code: errBody.error_code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles ValU payment notifications. ValU signs the webhook with HMAC — the
	 * signature is verified (see _verifyWebhookSignature) and, on a non-verified
	 * or failing event, the status must be re-confirmed via statusCheck before
	 * fulfilment (TODO(go-live): confirm signed payload + header name + algo).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.payment || body;
			const paymentId = payload.paymentId || payload.payment_id || body.paymentId || query.paymentId || '';
			const status = String(payload.status || body.status || query.status || '').toUpperCase();

			// TODO(go-live): confirm ValU's webhook signature header + signed base.
			const signatureValid = this._verifyWebhookSignature(webhookData, credential);
			const isSuccess = signatureValid && VALU_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess) {
				let failureInput;
				if (signatureValid) {
					failureInput = classifyValuFailure(payload);
				} else {
					failureInput = {
						source: FAILURE_SOURCES.OUR_END,
						code: 'INVALID_SIGNATURE',
						message: 'ValU webhook signature verification failed',
					};
				}
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.merchantReference || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('ValU webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Signs a request body with HMAC-SHA256 keyed by the ValU SECRET_KEY.
	 * TODO(go-live): confirm the exact signature base and digest encoding.
	 * @param {string} bodyString - Canonical request body string
	 * @param {string} secretKey - ValU shared secret (never logged)
	 * @returns {string} hex-encoded signature
	 */
	_sign(bodyString, secretKey) {
		return crypto
			.createHmac('sha256', secretKey || '')
			.update(bodyString || '')
			.digest('hex');
	}

	/**
	 * Builds the ValU auth headers: bearer token + HMAC request signature +
	 * merchant id. SECRET_KEY / ACCESS_TOKEN are never logged.
	 * TODO(go-live): confirm exact header names + token flow.
	 */
	_authHeaders(credential, bodyString) {
		return {
			Authorization: `Bearer ${credential.ACCESS_TOKEN}`,
			'X-Signature': this._sign(bodyString, credential.SECRET_KEY),
			'X-Merchant-Id': credential.MERCHANT_ID,
			'Content-Type': 'application/json',
		};
	}

	/**
	 * Verifies the HMAC signature on an inbound ValU webhook. This is a MODEL —
	 * TODO(go-live): confirm ValU's signed payload, header name, and algorithm.
	 * @returns {boolean} true when the computed signature matches the header
	 */
	_verifyWebhookSignature(webhookData, credential) {
		try {
			const { body = {}, headers = {} } = webhookData || {};
			const provided = headers['x-signature'] || headers['X-Signature'];
			if (!provided) {
				return false;
			}
			const expected = this._sign(JSON.stringify(body), credential.SECRET_KEY);
			const a = Buffer.from(String(provided));
			const b = Buffer.from(expected);
			return a.length === b.length && crypto.timingSafeEqual(a, b);
		} catch (_e) {
			return false;
		}
	}

	/**
	 * Builds the ValU line items. Amounts are DECIMAL EGP strings (major units).
	 * TODO(go-live): confirm the required item shape and whether totals must sum
	 * to the order amount.
	 */
	_buildItems(order, amount) {
		return [
			{
				name: order.ord_title || order.desc || order.trans_id,
				quantity: 1,
				amount,
			},
		];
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
			console.error('Failed to persist ValU createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { ValuSeamlessClient };
