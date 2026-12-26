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

// Alma BNPL (France, "paiement en plusieurs fois") seamless (S2S) client.
//
// Flow (one-step S2S): create a payment (POST /v1/payments) → Alma returns
// `{ id, url }` → PayFlow hands the hosted instalment-page `url` back to the
// merchant through the seamless response envelope (the merchant/host page then
// drives the customer to that url). Alma returns the customer to `return_url`
// on success and `customer_cancel_url` on abandon, and posts an IPN to
// `ipn_callback_url`. statusCheck reads the payment (GET /v1/payments/{id}) to
// confirm the final state. Alma is BNPL — there is NO raw card entry; the
// "seamless" variant differs from non-seamless only in the createOrder response
// contract (it returns the payment url via the seamless envelope instead of a
// server-side REDIRECT render).
//
// TODO(go-live) — built from public Alma docs, verify against the live merchant
// account before enabling:
// - confirm the seamless response envelope against createSeamlessPayment() and
//   processSeamlessPaymentS2S().
// - BASE_URL region: sandbox `https://api.sandbox.getalma.eu`, prod
//   `https://api.getalma.eu` (credential.BASE_URL). DEFAULT_BASE_URL is sandbox.
// - Auth: header `Authorization: Alma-Auth ${API_KEY}` where API_KEY is the
//   live_/test_ secret key. Never log API_KEY.
// - Amounts are MINOR units (cents): `purchase_amount` = round(amount * 100).
//   Confirm currency handling — Alma is EUR-centric.
// - `installments_count` (credential.INSTALLMENTS, default 3) and customer
//   first_name/last_name/email sourcing must be confirmed against the merchant
//   config and the order/billing shape.
// - Success state: `paid` is definitive; `in_progress` counts only once
//   captured (deferred-capture merchants). `not_started` / uncaptured
//   `in_progress` are pending. Confirm the exact success gate for this account.
// - Refunds: POST /v1/payments/{id}/refund with `{ amount }` in minor units.
//   ALMA_SL defaults to raw cents in convertRefundAmount — confirm.
// - Webhooks: Alma posts IPN payment.state updates without an HMAC signature —
//   re-verify via statusCheck before fulfilment (TODO signature scheme).

const DEFAULT_BASE_URL = 'https://api.sandbox.getalma.eu';

// Alma payment states that count as paid (in_progress requires a capture).
const ALMA_SUCCESS_STATES = ['paid'];
// States that mean the payment is still awaiting completion — not a decline.
const ALMA_PENDING_STATES = ['not_started', 'in_progress'];
// States that mean the customer abandoned/cancelled on the Alma page.
const ALMA_USER_CANCEL_STATES = ['cancelled', 'canceled', 'expired'];
// Return-URL marker set on the customer_cancel_url.
const ALMA_CANCEL_RETURN_MARKERS = ['CANCEL'];
// Alma error codes that indicate a bad request from our side.
const ALMA_VALIDATION_ERROR_CODES = [
	'amount_too_low',
	'amount_too_high',
	'installments_count_invalid',
	'invalid_data',
	'invalid_field',
	'missing_field',
];

/**
 * Classifies a non-success Alma payload (payment object, error body or IPN
 * event). Customer abandonment/cancellation maps to USER, Alma validation
 * error codes map to OUR_END, and every other decline is an ACQUIRER failure.
 * BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - Alma response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAlmaFailure(payload = {}) {
	const state = String(payload.state || payload.event_type || '').toLowerCase();
	const errorCode =
		payload.error_code || (Array.isArray(payload.errors) && payload.errors[0] && payload.errors[0].error_code) || null;
	const errorMessage =
		payload.message ||
		(Array.isArray(payload.errors) ? payload.errors.map((e) => e.message || e.error_code).join('; ') : null);
	const code = errorCode || payload.state || payload.event_type || null;
	let source;
	let message;
	if (ALMA_USER_CANCEL_STATES.includes(state) || String(payload.alma_status || '').toUpperCase() === 'CANCEL') {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Alma page';
	} else if (errorCode && ALMA_VALIDATION_ERROR_CODES.includes(errorCode)) {
		source = FAILURE_SOURCES.OUR_END;
		message = errorMessage || `Alma request validation failed (${errorCode})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = errorMessage || `Alma payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class AlmaSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.alma, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Alma credentials');
			return this._errorRender('Alma configuration error');
		}

		try {
			// Create the Alma payment (amounts in minor units). Alma returns the
			// hosted-page URL, which we hand back to the merchant via the seamless
			// envelope.
			const response = await axios.post(`${baseUrl}/v1/payments`, this._buildPaymentPayload(order, credential), {
				headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.alma, type: Type.seamless, steps: Steps.createOrder },
			});

			const payment = response.data || {};
			if (payment.id && payment.url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: payment.id });

				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: payment.url,
				};
			}

			await this._persistCreateOrderFailure(order, 'PAYMENT_FAILED', 'Alma payment creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const errorCode =
				errBody.error_code ||
				(Array.isArray(errBody.errors) && errBody.errors[0] && errBody.errors[0].error_code) ||
				null;
			const errorMessages = Array.isArray(errBody.errors)
				? errBody.errors.map((x) => x.message || x.error_code).join('; ')
				: null;
			const apiError = errBody.message || errorMessages || e.message || 'Alma order creation failed';
			console.error('Error in createOrder alma_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (errorCode && ALMA_VALIDATION_ERROR_CODES.includes(errorCode)) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, errorCode || 'CREATE_ORDER_EXCEPTION', apiError, { source });
			return this._errorRender('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const headers = { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' };
			const callback = order.callbackdata || {};

			// Customer abandoned on the Alma page — no acquirer call needed.
			if (ALMA_CANCEL_RETURN_MARKERS.includes(String(callback.alma_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Alma page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.alma_status).toUpperCase(),
					message: 'Payment cancelled by customer on Alma page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const paymentId = order.acquirer_transaction_id || callback.pid || callback.payment_id;
			if (!paymentId) {
				return this._statusFailure('FAILED', 'No Alma payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Alma payment reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/v1/payments/${paymentId}`, {
				headers,
				metadata: { reqId, order, name: AcqName.alma, type: Type.seamless, steps: Steps.statusCheck },
			});
			const payment = response.data || {};
			const resolvedId = payment.id || paymentId;

			// Persist the Alma payment id so later reads/refunds resolve it directly.
			if (resolvedId && order.acquirer_transaction_id !== resolvedId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: resolvedId });
			}

			const state = String(payment.state || '').toLowerCase();
			const isSuccess = state === 'paid' || (state === 'in_progress' && payment.captured === true);

			if (isSuccess) {
				return {
					success: true,
					data: {
						status: true,
						status_code: payment.state,
						payment_ref: payment.custom_data?.order_id || order.trans_id,
						payment_id: resolvedId,
						raw_response: payment,
					},
				};
			}

			// Pending — still awaiting completion, not a decline (no classification).
			if (ALMA_PENDING_STATES.includes(state)) {
				return {
					success: false,
					data: {
						status: true,
						status_code: payment.state,
						payment_ref: order.trans_id,
						payment_id: resolvedId,
						raw_response: payment,
					},
				};
			}

			return {
				success: false,
				data: {
					status: true,
					status_code: payment.state,
					payment_ref: order.trans_id,
					payment_id: resolvedId,
					raw_response: payment,
					...toStatusFailureFields(classifyAlmaFailure(payment)),
				},
			};
		} catch (error) {
			console.error('Alma statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Alma status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const almaPaymentId = order.acquirer_transaction_id;
			if (!almaPaymentId) {
				throw new Error('Unable to resolve Alma payment id for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.alma, Type.seamless);
			const response = await axios.post(
				`${baseUrl}/v1/payments/${almaPaymentId}/refund`,
				{ amount: convertedAmount },
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.alma, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const refund = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: refund.id || order.trans_id,
				payment_id: almaPaymentId,
				raw_response: refund,
			};
		} catch (err) {
			console.error('Alma refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			const errorMessages = Array.isArray(errBody.errors)
				? errBody.errors.map((x) => x.message || x.error_code).join('; ')
				: null;
			return {
				success: false,
				message: errBody.message || errorMessages || err.message,
				error_code: errBody.error_code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Alma IPN notifications (payment.state updates). Alma pushes carry
	 * no HMAC signature — the caller must confirm via statusCheck before
	 * fulfilment (TODO(go-live): signature scheme).
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.payment || body;
			const paymentId = payload.id || body.id || query.id || query.pid || '';
			const state = String(payload.state || body.event_type || '').toLowerCase();
			const isSuccess = ALMA_SUCCESS_STATES.includes(state) || (state === 'in_progress' && payload.captured === true);

			let failureDetails = {};
			if (!isSuccess && state && !ALMA_PENDING_STATES.includes(state)) {
				const failureInput = classifyAlmaFailure(payload);
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: payload.state || state,
					payment_ref: payload.custom_data?.order_id || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Alma webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeader(credential) {
		return `Alma-Auth ${credential.API_KEY}`;
	}

	/**
	 * Builds the Alma create-payment payload. Amounts are minor units
	 * (`purchase_amount` = round(amount * 100)). return_url / cancel / IPN URLs
	 * all point back at our payment response endpoint carrying an `alma_status`
	 * marker.
	 */
	_buildPaymentPayload(order, credential) {
		const purchaseAmount = Math.round(Number(order.amount) * 100);
		const billing = order.billing_details || {};
		const fullName = String(billing.name || '').trim();
		const nameParts = fullName ? fullName.split(/\s+/) : [];
		const firstName = nameParts[0] || order.trans_id;
		const lastName = nameParts.slice(1).join(' ') || firstName;
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		return {
			payment: {
				purchase_amount: purchaseAmount,
				installments_count: Number(credential.INSTALLMENTS) || 3,
				return_url: `${responseUrl}?alma_status=return`,
				ipn_callback_url: `${responseUrl}?alma_status=ipn`,
				customer_cancel_url: `${responseUrl}?alma_status=cancel`,
				custom_data: { order_id: order.trans_id },
			},
			customer: {
				first_name: firstName,
				last_name: lastName,
				email: billing.email || '',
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
			console.error('Failed to persist Alma createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { AlmaSeamlessClient };
