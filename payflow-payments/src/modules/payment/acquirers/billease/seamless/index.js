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

// BillEase BNPL seamless (S2S) client (Philippines).
//
// Flow (single-step, server-to-server): create a checkout (POST /v1/checkout)
// → BillEase returns a `checkout_url`. In seamless mode PayFlow does NOT redirect
// server-side; it hands the `checkout_url` back to the merchant through the
// seamless response envelope so the merchant drives the customer to BillEase.
// BillEase returns the customer to our response URL and (separately) POSTs a
// payment notification to the callback URL. Status is read back from
// GET /v1/checkout/{id}. BillEase is BNPL — there is NO raw card entry, so the
// only difference from the non-seamless client is the createOrder envelope.
//
// ============================================================================
// TODO(go-live) — public BillEase merchant docs are LIMITED. This client is
// built from a reasonable model and EVERYTHING below MUST be verified against
// the live BillEase merchant integration guide before enabling:
//   1. BASE_URL — sandbox is assumed `https://api.sandbox.billease.ph`
//      (credential.BASE_URL, DEFAULT_BASE_URL fallback). Confirm sandbox vs
//      production hostnames and the `/v1` path prefix.
//   2. AUTH — assumed `Authorization: Bearer <API_TOKEN>` plus a partner header
//      `X-Merchant-Id: <MERCHANT_ID>`. Confirm the exact scheme, header name
//      and whether a signature/HMAC is also required. NEVER log API_TOKEN.
//   3. ENDPOINTS — createOrder POST /v1/checkout, statusCheck GET
//      /v1/checkout/{id}, refund POST /v1/checkout/{id}/refund. Confirm paths,
//      request/response bodies and the id field name (`id`).
//   4. STATUS VOCABULARY — success ∈ ['PAID','APPROVED','COMPLETED'];
//      declines ['DECLINED','CANCELLED','EXPIRED']. Confirm the full status set
//      and which values are terminal.
//   5. AMOUNT UNIT — BillEase uses DECIMAL amounts in PHP (major units, e.g.
//      "499.00"), NOT minor units. createOrder sends `Number(amount).toFixed(2)`
//      (NO *100). Refunds go through convertRefundAmount(...BILLEASE_SL) which
//      is wired to divide the system cents amount by 100. Confirm precision,
//      currency handling and any zero-decimal edge cases.
//   6. WEBHOOK — BillEase POSTs payment notifications; the signature scheme is
//      unknown. The webhook handler is defensive and callers MUST re-verify via
//      statusCheck before fulfilment. Confirm the signature header + payload.
//   7. SEAMLESS ENVELOPE — confirm the seamless response envelope against
//      createSeamlessPayment() and processSeamlessPaymentS2S().
// ============================================================================

const DEFAULT_BASE_URL = 'https://api.sandbox.billease.ph';

// Fixed transaction currency for BillEase (Philippines).
const BILLEASE_CURRENCY = 'PHP';

// Checkout statuses that count as paid.
const BILLEASE_SUCCESS_STATUSES = ['PAID', 'APPROVED', 'COMPLETED'];
// Checkout statuses that mean the customer abandoned/cancelled or the session
// lapsed on the BillEase page (mapped to USER, not an acquirer decline).
const BILLEASE_USER_CANCEL_STATUSES = ['CANCELLED', 'EXPIRED'];
// Return-URL markers set on our response URL when the customer cancels.
const BILLEASE_CANCEL_RETURN_MARKERS = ['CANCEL', 'CANCELLED', 'EXPIRED'];
// BillEase error codes that indicate a bad request from our side.
const BILLEASE_VALIDATION_ERROR_CODES = ['VALIDATION_ERROR', 'BAD_REQUEST', 'INVALID_REQUEST', 'MISSING_FIELD'];

/**
 * Classifies a non-success BillEase payload (checkout status, error body or
 * webhook event). Customer cancel/expiry maps to USER, a 4xx validation error
 * (our request was malformed) maps to OUR_END, everything else (DECLINED and
 * other statuses) is an ACQUIRER decline. BNPL has no 3DS step, so the step is
 * AUTHORIZATION.
 * @param {object} payload - BillEase response/webhook payload (optionally with `http_status`)
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyBilleaseFailure(payload = {}) {
	const status = String(payload.status || payload.event_type || '').toUpperCase();
	const returnMarker = String(payload.billease_status || '').toUpperCase();
	const httpStatus = Number(payload.http_status || 0);
	const code = payload.error_code || payload.status || payload.event_type || null;
	const apiMessage = payload.message || (Array.isArray(payload.errors) ? payload.errors.join('; ') : null);
	let source;
	let message;
	if (BILLEASE_CANCEL_RETURN_MARKERS.includes(returnMarker) || BILLEASE_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on BillEase page';
	} else if ((httpStatus >= 400 && httpStatus < 500) || BILLEASE_VALIDATION_ERROR_CODES.includes(payload.error_code)) {
		source = FAILURE_SOURCES.OUR_END;
		message = apiMessage || `BillEase request validation failed (${payload.error_code || httpStatus})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = apiMessage || `BillEase payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class BilleaseSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.billease, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_TOKEN, MERCHANT_ID } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_TOKEN || !MERCHANT_ID) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required BillEase credentials');
			return this._createErrorResponse('BillEase configuration error');
		}

		try {
			// Both the customer redirect and the server callback come back to our
			// response URL (TODO(go-live): confirm BillEase supports both).
			const responseUrl = `${appUrl}/core/payment/response/${order._id}?tid=${order.trans_id}`;
			const payload = this._buildCheckoutPayload(order, responseUrl);

			const response = await axios.post(`${baseUrl}/v1/checkout`, payload, {
				headers: this._headers(credential),
				metadata: { reqId, order, name: AcqName.billease, type: Type.seamless, steps: Steps.createOrder },
			});

			const data = response.data || {};
			if (data.checkout_url && data.id) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: data.id });

				// Seamless (S2S): hand the BillEase checkout_url back to the merchant
				// via the seamless response envelope (mirrors the shipped seamless
				// clients) instead of redirecting server-side.
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: data.checkout_url,
				};
			}

			await this._persistCreateOrderFailure(
				order,
				data.status || 'CHECKOUT_FAILED',
				'BillEase checkout creation failed',
				{
					source: FAILURE_SOURCES.ACQUIRER,
				}
			);
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.message || e.message || 'BillEase order creation failed';
			console.error('Error in createOrder billease_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (BILLEASE_VALIDATION_ERROR_CODES.includes(errBody.error_code)) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, errBody.error_code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};

			// 1) Customer abandoned/cancelled on the BillEase page — no acquirer
			// call needed.
			if (BILLEASE_CANCEL_RETURN_MARKERS.includes(String(callback.billease_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on BillEase page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.billease_status).toUpperCase(),
					message: 'Payment cancelled by customer on BillEase page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 2) Read the checkout status from BillEase. The id comes from a prior
			// statusCheck (acquirer_transaction_id) or the return/callback data.
			const checkoutId =
				order.acquirer_transaction_id || callback.id || callback.checkout_id || order.temp_order_id || null;
			if (!checkoutId) {
				return this._statusFailure('FAILED', 'No BillEase checkout reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No BillEase checkout id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/v1/checkout/${checkoutId}`, {
				headers: this._headers(credential),
				metadata: { reqId, order, name: AcqName.billease, type: Type.seamless, steps: Steps.statusCheck },
			});
			const checkout = response.data || {};
			const isSuccess = BILLEASE_SUCCESS_STATUSES.includes(String(checkout.status || '').toUpperCase());

			if (checkout.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: checkout.id });
			}

			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyBilleaseFailure(checkout));
			}
			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: checkout.status,
					payment_ref: checkout.reference_id || order.trans_id,
					payment_id: checkout.id || checkoutId,
					raw_response: checkout,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('BillEase statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'BillEase status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const checkoutId = order.acquirer_transaction_id;
			if (!checkoutId) {
				throw new Error('Unable to resolve BillEase checkout id for refund');
			}

			// BILLEASE_SL is wired to divide the system cents amount by 100 in
			// common.js — BillEase expects a DECIMAL PHP amount (major units).
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.billease, Type.seamless);
			const response = await axios.post(
				`${baseUrl}/v1/checkout/${checkoutId}/refund`,
				{ amount: String(convertedAmount), currency: BILLEASE_CURRENCY },
				{
					headers: this._headers(credential),
					metadata: { reqId, order, name: AcqName.billease, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const data = response.data || {};
			return {
				success: true,
				status_code: data.status || 'REFUNDED',
				payment_ref: data.id || data.refund_id || order.trans_id,
				payment_id: checkoutId,
				raw_response: data,
			};
		} catch (err) {
			console.error('BillEase refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			return {
				success: false,
				message: errBody.message || err.message,
				error_code: errBody.error_code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles BillEase payment notifications. The push carries an unknown
	 * signature scheme (TODO(go-live)) — the caller must confirm via statusCheck
	 * before fulfilment. Non-success events are classified with step WEBHOOK.
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.checkout || body.data || body;
			const paymentId = payload.id || body.id || query.id || '';
			const status = String(payload.status || body.status || query.status || '').toUpperCase();
			const isSuccess = BILLEASE_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && status) {
				const failureInput = classifyBilleaseFailure(payload);
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.reference_id || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('BillEase webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_headers(credential) {
		return {
			Authorization: `Bearer ${credential.API_TOKEN}`,
			'X-Merchant-Id': credential.MERCHANT_ID,
			'Content-Type': 'application/json',
		};
	}

	/**
	 * Builds the BillEase checkout payload. Amounts are DECIMAL PHP (major
	 * units) — `Number(amount).toFixed(2)`, NOT minor units (TODO(go-live)).
	 */
	_buildCheckoutPayload(order, responseUrl) {
		const billing = order.billing_details || {};
		const amount = Number(order.amount).toFixed(2);
		return {
			reference_id: order.trans_id,
			amount,
			currency: BILLEASE_CURRENCY,
			items: [
				{
					name: order.ord_title || order.desc || order.trans_id,
					quantity: 1,
					amount,
				},
			],
			customer: {
				email: billing.email || '',
				mobile: billing.mobile || billing.phone || '',
				first_name: billing.first_name || billing.name || '',
				last_name: billing.last_name || '',
			},
			redirect_url: `${responseUrl}&billease_status=return`,
			callback_url: `${responseUrl}&billease_status=callback`,
		};
	}

	_createErrorResponse(errormsg) {
		return {
			status: false,
			type: viewTypes.RENDER,
			render_data: { view_name: 'error', message: errormsg },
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
			console.error('Failed to persist BillEase createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { BilleaseSeamlessClient };
