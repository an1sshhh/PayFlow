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

// Kredivo BNPL seamless (S2S) client.
//
// Flow (S2S): create a checkout (POST /v2/payment/checkout_url) → Kredivo
// returns a `redirect_url`; we hand that redirect_url back to the MERCHANT via
// the seamless response envelope (the merchant drives the redirect to Kredivo).
// Kredivo keys everything on our `order_id` (we send order.trans_id). The
// customer is returned to our response URL; status is confirmed
// server-to-server via POST /v2/payment/status. Kredivo is BNPL — there is NO
// raw card entry; "seamless" here means the merchant receives the redirect_url
// directly rather than PayFlow hosting the redirect page.
//
// ============================================================================
// TODO(go-live) — Kredivo's PUBLIC API docs are LIMITED. Everything below is a
// reasonable Midtrans-style model built from what is publicly known; a reviewer
// MUST verify each item against the live Kredivo merchant integration guide
// before this client is enabled:
//   - BASE_URL region: sandbox e.g. `https://sandbox.kredivo.com`, production
//     is region-specific (Kredivo also operates in VND/PHP via SEPARATE legal
//     entities with DIFFERENT base URLs). Source from credential.BASE_URL.
//   - Endpoint paths: `/v2/payment/checkout_url`, `/v2/payment/status`,
//     `/v2/payment/refund` are ASSUMED — confirm exact paths + API version.
//   - Auth: server key. We send it BOTH as body `server_key` AND as
//     `Authorization: Bearer <SERVER_KEY>`. Confirm which Kredivo actually
//     requires. NEVER log SERVER_KEY.
//   - Signature: `signature_key = sha512(order_id + status_code + gross_amount +
//     SERVER_KEY)` is ASSUMED (Midtrans-style). Confirm the EXACT concatenation
//     order, the gross_amount string format (integer vs "499.00"), and the
//     status_code value used on outbound status/refund requests.
//   - Status vocab: success ∈ ['settlement','capture','paid']; 'pending' is
//     in-flight; 'deny'/'expire'/'cancel' are declines. Confirm the full set.
//   - Webhook signature verification — confirm the fields Kredivo signs and the
//     header/body carrying the signature.
//   - SEAMLESS: confirm the seamless response envelope against
//     createSeamlessPayment() and processSeamlessPaymentS2S().
// ============================================================================
//
// MONEY / CURRENCY (TODO(go-live) — CRITICAL):
//   Kredivo's primary currency is IDR, which has NO minor unit — amounts are
//   WHOLE-NUMBER integers (Rp 499 is sent as 499, NOT 49900). We therefore use
//   `Math.round(Number(order.amount))` directly with NO *100 scaling. Refund
//   amounts arrive from the system in cents and are normalised by
//   `convertRefundAmount(..., KREDIVO, SL)` (wired in common.js: KREDIVO_SL →
//   cents/100). Kredivo ALSO operates in VND (no minor unit) and PHP (2 minor
//   units) via different entities — the amount handling MUST be re-verified
//   per region/currency before go-live.

const DEFAULT_BASE_URL = 'https://sandbox.kredivo.com'; // TODO(go-live): production base is region-specific (ID/VN/PH differ).

// Kredivo transaction_status values that count as paid.
const KREDIVO_SUCCESS_STATUSES = ['settlement', 'capture', 'paid'];
// In-flight status — not success, not a hard decline (caller should keep polling).
const KREDIVO_PENDING_STATUSES = ['pending'];
// Statuses that mean the customer abandoned/cancelled the Kredivo checkout.
const KREDIVO_USER_CANCEL_STATUSES = ['cancel'];
// Return-URL markers set on our cancel/back response URL.
const KREDIVO_CANCEL_RETURN_MARKERS = ['CANCEL', 'BACK'];
// Kredivo status codes / markers that indicate a bad request from our side
// (validation) or a failed signature check.
const KREDIVO_VALIDATION_ERROR_CODES = ['400', '401', '402', 'VALIDATION_ERROR', 'SIGNATURE_MISMATCH'];
// Placeholder status_code used when signing outbound status/refund requests.
// TODO(go-live): confirm what Kredivo expects here (Midtrans uses '200').
const KREDIVO_OUTBOUND_STATUS_CODE = '200';

/**
 * Classifies a non-success Kredivo payload (status response, refund error,
 * checkout error body, or webhook notification). A customer cancel maps to
 * USER, a validation error or signature mismatch maps to OUR_END, and 'deny' /
 * 'expire' (and anything else) map to an ACQUIRER decline. BNPL has no 3DS
 * step, so the step is AUTHORIZATION.
 * @param {object} payload - Kredivo response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyKredivoFailure(payload = {}) {
	const status = String(payload.transaction_status || payload.status || '').toLowerCase();
	const statusCode = String(payload.status_code || '');
	const apiMessage = payload.status_message || payload.message || null;
	const code = payload.status_code || payload.transaction_status || payload.status || null;
	let source;
	let message;
	if (KREDIVO_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Kredivo checkout';
	} else if (payload.signature_mismatch === true || KREDIVO_VALIDATION_ERROR_CODES.includes(statusCode)) {
		source = FAILURE_SOURCES.OUR_END;
		message = apiMessage || `Kredivo request validation failed (${code || statusCode})`;
	} else if (status === 'deny') {
		source = FAILURE_SOURCES.ACQUIRER;
		message = apiMessage || 'Payment denied by Kredivo';
	} else if (status === 'expire') {
		// TODO(go-live): 'expire' could arguably be a USER timeout — mapped to
		// ACQUIRER here; confirm the desired classification.
		source = FAILURE_SOURCES.ACQUIRER;
		message = apiMessage || 'Kredivo payment expired';
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = apiMessage || `Kredivo payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class KredivoSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.kredivo, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { SERVER_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!SERVER_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Kredivo credentials');
			return this._errorRender('Kredivo configuration error');
		}

		try {
			// Kredivo keys on `order_id`; we send order.trans_id and return the
			// customer to our response URL (which drives statusCheck).
			const responseUrl = `${appUrl}/core/payment/response/${order._id}?order_id=${order.trans_id}`;
			const payload = {
				...this._buildPaymentPayload(order),
				redirect_url: responseUrl,
				callback_url: `${responseUrl}&kredivo_callback=1`,
				server_key: SERVER_KEY,
			};

			const response = await axios.post(`${baseUrl}/v2/payment/checkout_url`, payload, {
				headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.kredivo, type: Type.seamless, steps: Steps.createOrder },
			});

			const data = response.data || {};
			if (data.redirect_url) {
				// Persist our order_id (Kredivo's key) so statusCheck/refund can
				// address the transaction even before any acquirer id is known.
				await Order.updateOne({ _id: order._id }, { temp_order_id: order.trans_id });

				// Seamless: hand Kredivo's redirect_url back to the merchant via the
				// seamless response envelope (mirrors paypal/seamless; method 'get').
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: data.redirect_url,
				};
			}

			await this._persistCreateOrderFailure(order, 'CHECKOUT_FAILED', 'Kredivo checkout creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.status_message || errBody.message || e.message || 'Kredivo order creation failed';
			console.error('Error in createOrder kredivo_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (KREDIVO_VALIDATION_ERROR_CODES.includes(String(errBody.status_code))) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, errBody.status_code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source,
			});
			return this._errorRender('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};

			// Customer abandoned on the Kredivo checkout — no acquirer call needed.
			if (KREDIVO_CANCEL_RETURN_MARKERS.includes(String(callback.kredivo_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Kredivo checkout', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.kredivo_status).toUpperCase(),
					message: 'Payment cancelled by customer on Kredivo checkout',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const orderId = order.trans_id;
			const grossAmount = Math.round(Number(order.amount));
			const response = await axios.post(
				`${baseUrl}/v2/payment/status`,
				{
					order_id: orderId,
					signature_key: this._signatureKey(orderId, KREDIVO_OUTBOUND_STATUS_CODE, grossAmount, credential.SERVER_KEY),
				},
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.kredivo, type: Type.seamless, steps: Steps.statusCheck },
				}
			);

			const data = response.data || {};
			const transactionStatus = String(data.transaction_status || '').toLowerCase();
			const isSuccess = KREDIVO_SUCCESS_STATUSES.includes(transactionStatus);
			const isPending = KREDIVO_PENDING_STATUSES.includes(transactionStatus);

			// Persist the Kredivo transaction id when returned.
			if (data.transaction_id && !order.acquirer_transaction_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: data.transaction_id });
			}

			let failureDetails = {};
			if (!isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(classifyKredivoFailure(data));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: data.transaction_status || 'FAILED',
					payment_ref: order.trans_id,
					payment_id: data.transaction_id || order.acquirer_transaction_id || '',
					raw_response: data,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Kredivo statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Kredivo status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const orderId = order.trans_id;
			if (!orderId) {
				throw new Error('Unable to resolve Kredivo order id for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.kredivo, Type.seamless);
			const response = await axios.post(
				`${baseUrl}/v2/payment/refund`,
				{
					order_id: orderId,
					amount: convertedAmount,
					signature_key: this._signatureKey(
						orderId,
						KREDIVO_OUTBOUND_STATUS_CODE,
						convertedAmount,
						credential.SERVER_KEY
					),
				},
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.kredivo, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const data = response.data || {};
			return {
				success: true,
				status_code: data.transaction_status || 'REFUNDED',
				payment_ref: data.refund_id || order.trans_id,
				payment_id: data.transaction_id || order.acquirer_transaction_id || orderId,
				raw_response: data,
			};
		} catch (err) {
			console.error('Kredivo refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			return {
				success: false,
				message: errBody.status_message || errBody.message || err.message,
				error_code: errBody.status_code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Kredivo push notifications. Kredivo posts a status update carrying
	 * `transaction_status` and a `signature_key`; we re-derive the signature and
	 * classify. On any non-success the caller MUST re-confirm via statusCheck
	 * before fulfilment (TODO(go-live): confirm the exact signed fields).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = { ...body, ...query };
			const orderId = payload.order_id || '';
			const transactionStatus = String(payload.transaction_status || '').toLowerCase();
			const isSuccess = KREDIVO_SUCCESS_STATUSES.includes(transactionStatus);

			// Verify the notification signature when a server key is available.
			// TODO(go-live): confirm the exact signed fields + format.
			let signatureMismatch = false;
			if (credential?.SERVER_KEY && payload.signature_key) {
				const expected = this._signatureKey(
					orderId,
					String(payload.status_code || KREDIVO_OUTBOUND_STATUS_CODE),
					payload.gross_amount != null ? payload.gross_amount : Math.round(Number(payload.amount || 0)),
					credential.SERVER_KEY
				);
				signatureMismatch = expected !== payload.signature_key;
			}

			let failureDetails = {};
			if (!isSuccess) {
				const failureInput = classifyKredivoFailure({ ...payload, signature_mismatch: signatureMismatch });
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess && !signatureMismatch,
				data: {
					status_code: payload.transaction_status || '',
					payment_ref: orderId,
					payment_id: payload.transaction_id || '',
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Kredivo webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeader(credential) {
		return `Bearer ${credential.SERVER_KEY}`;
	}

	/**
	 * Derives Kredivo's Midtrans-style signature:
	 * sha512(order_id + status_code + gross_amount + SERVER_KEY).
	 * TODO(go-live): confirm the EXACT concatenation order + gross_amount format.
	 */
	_signatureKey(orderId, statusCode, grossAmount, serverKey) {
		return crypto.createHash('sha512').update(`${orderId}${statusCode}${grossAmount}${serverKey}`).digest('hex');
	}

	/**
	 * Builds the Kredivo checkout payload. Amounts are WHOLE-NUMBER IDR (no
	 * minor unit) — see the CURRENCY TODO(go-live) block at the top of this file.
	 */
	_buildPaymentPayload(order) {
		const amount = Math.round(Number(order.amount));
		const billing = order.billing_details || {};
		return {
			payment_type: 'kredivo',
			transaction_details: {
				order_id: order.trans_id,
				amount,
			},
			item_details: [
				{
					id: order.trans_id,
					price: amount,
					quantity: 1,
					name: order.ord_title || order.desc || order.trans_id,
				},
			],
			customer_details: {
				first_name: billing.name || '',
				email: billing.email || '',
				phone: billing.phone || billing.mobile || '',
			},
			seller_details: {
				name: order.ord_title || order.desc || order.trans_id,
			},
		};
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
			console.error('Failed to persist Kredivo createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { KredivoSeamlessClient };
