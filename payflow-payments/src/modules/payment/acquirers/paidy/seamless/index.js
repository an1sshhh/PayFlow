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

// Paidy BNPL seamless (S2S) client (Japan).
//
// Flow (single-step): create a payment (POST /payments) server-to-server → return
// the Paidy hosted-checkout URL to the merchant via the seamless envelope. The
// customer completes payment on the Paidy page and is returned to our response
// URL; statusCheck reads the payment (GET /payments/{id}) and, when the payment
// is `authorized`, captures it (POST /payments/{id}/captures). Paidy is BNPL —
// there is NO raw card entry, so "seamless" here means the S2S create + hosted
// checkout URL handoff (statusCheck / refund / webhook are identical to the NSL
// sibling).
//
// TODO(go-live) — built from the public Paidy Payments API, verify against the
// live merchant account before enabling:
// - BASE_URL: `https://api.paidy.com` (credential.BASE_URL, default below).
// - Auth: `Authorization: Bearer ${credential.SECRET_KEY}` plus the required
//   `Paidy-Version: 2018-04-10` header. Never log SECRET_KEY.
// - MONEY: Paidy operates in JPY, which is a ZERO-DECIMAL currency. Amounts are
//   WHOLE-NUMBER yen — there is NO minor-unit *100 multiplication (unlike the
//   card/EUR acquirers). We send `Math.round(Number(order.amount))` verbatim.
//   Refunds route through convertRefundAmount(..., PAIDY_SL) which is wired to
//   ÷100 in common.js because the system stores the refund amount in cents;
//   TODO(go-live): confirm the stored refund unit vs JPY on the live spec so we
//   do not double-scale a zero-decimal amount.
// - Hosted checkout: Paidy is frequently WIDGET-based (client-side token). The
//   exact hosted-checkout redirect URL / token flow must be confirmed — we build
//   a best-effort redirect to the created payment below (TODO(go-live)).
// - Capture model: whether this service captures `authorized` payments (vs a
//   merchant-side capture, or auto-capture) is go-live-critical — confirm before
//   enabling (statusCheck path 2).
// - Webhooks: Paidy posts payment events with no verified signature here — status
//   must be re-confirmed via statusCheck before fulfilment (TODO(go-live)).
// - SEAMLESS ENVELOPE: confirm the seamless response envelope against
//   createSeamlessPayment() and processSeamlessPaymentS2S() before enabling —
//   this client mirrors the shipped PayPal seamless envelope verbatim.

const DEFAULT_BASE_URL = 'https://api.paidy.com';
const PAIDY_VERSION = '2018-04-10';

// Payment statuses that count as paid / capturable.
const PAIDY_SUCCESS_STATUSES = ['authorized', 'closed', 'active'];
// The status at which we trigger a capture.
const PAIDY_AUTHORIZED_STATUS = 'authorized';
// Return-URL markers set on the cancel merchant URL.
const PAIDY_CANCEL_RETURN_MARKERS = ['CANCEL', 'BACK'];

/**
 * Classifies a non-success Paidy payload (payment object, error body, or
 * webhook event). A cancel/back on the hosted page maps to USER, a 4xx
 * validation error maps to OUR_END, a rejection / any other decline is an
 * ACQUIRER failure. BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - Paidy response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPaidyFailure(payload = {}) {
	const status = String(payload.status || payload.event_type || '').toLowerCase();
	const httpStatus = Number(payload.http_status || payload.statusCode || 0);
	const code = payload.code || payload.error_code || payload.status || payload.event_type || null;
	const apiMessage = payload.message || (payload.error && payload.error.message) || null;
	let source;
	let message;
	if (PAIDY_CANCEL_RETURN_MARKERS.includes(String(status).toUpperCase()) || status === 'cancelled') {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Paidy page';
	} else if (httpStatus >= 400 && httpStatus < 500) {
		source = FAILURE_SOURCES.OUR_END;
		message = apiMessage || `Paidy request validation failed (${code || httpStatus})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = apiMessage || `Paidy payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class PaidySeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.paidy, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Paidy credentials');
			return this._createErrorResponse('Paidy configuration error');
		}

		try {
			const response = await axios.post(`${baseUrl}/payments`, this._buildPaymentPayload(order, credential), {
				headers: this._headers(credential),
				metadata: { reqId, order, name: AcqName.paidy, type: Type.seamless, steps: Steps.createOrder },
			});

			const payment = response.data || {};
			const paymentId = payment.id;
			if (!paymentId) {
				await this._persistCreateOrderFailure(order, 'PAYMENT_FAILED', 'Paidy payment creation failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._createErrorResponse('Payment processing error');
			}

			await Order.updateOne({ _id: order._id }, { temp_order_id: paymentId });

			// Seamless (S2S): return the Paidy hosted-checkout URL to the merchant via
			// the seamless envelope; the customer is returned to our response URL after
			// paying. TODO(go-live): confirm the exact hosted-checkout redirect URL /
			// token flow — Paidy is often widget-based (client-side token).
			const responseUrl = `${appUrl}/core/payment/response/${order._id}?pid=${paymentId}`;
			const checkoutUrl = payment.checkout_url || `${baseUrl}/checkout/${paymentId}`;
			const actionUrl = `${checkoutUrl}${checkoutUrl.includes('?') ? '&' : '?'}return_url=${encodeURIComponent(
				responseUrl
			)}`;

			return {
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: actionUrl,
			};
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError =
				errBody.message || (errBody.error && errBody.error.message) || e.message || 'Paidy order creation failed';
			console.error('Error in createOrder paidy_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (e.response.status >= 400 && e.response.status < 500) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(
				order,
				errBody.code || errBody.error_code || 'CREATE_ORDER_EXCEPTION',
				apiError,
				{
					source,
				}
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const headers = this._headers(credential);
			const callback = order.callbackdata || {};

			// Customer abandoned on the Paidy page — no acquirer call needed.
			if (PAIDY_CANCEL_RETURN_MARKERS.includes(String(callback.paidy_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Paidy page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.paidy_status).toUpperCase(),
					message: 'Payment cancelled by customer on Paidy page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const paymentId = order.acquirer_transaction_id || callback.pid || order.temp_order_id;
			if (!paymentId) {
				return this._statusFailure('FAILED', 'No Paidy payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Paidy payment reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/payments/${paymentId}`, {
				headers,
				metadata: { reqId, order, name: AcqName.paidy, type: Type.seamless, steps: Steps.statusCheck },
			});
			let payment = response.data || {};
			const status = String(payment.status || '').toLowerCase();

			// Capture an authorized payment (TODO(go-live): confirm capture model).
			if (status === PAIDY_AUTHORIZED_STATUS) {
				const captureResponse = await axios.post(
					`${baseUrl}/payments/${paymentId}/captures`,
					{},
					{
						headers,
						metadata: { reqId, order, name: AcqName.paidy, type: Type.seamless, steps: Steps.captureOrder },
					}
				);
				payment = captureResponse.data || payment;
			}

			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: paymentId });

			const finalStatus = String(payment.status || status || '').toLowerCase();
			const isSuccess = PAIDY_SUCCESS_STATUSES.includes(finalStatus);
			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyPaidyFailure(payment));
			}
			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: payment.status || status,
					payment_ref: payment.order?.order_ref || order.trans_id,
					payment_id: payment.id || paymentId,
					raw_response: payment,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Paidy statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Paidy status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paidyPaymentId = order.acquirer_transaction_id;
			if (!paidyPaymentId) {
				throw new Error('Unable to resolve Paidy payment id for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.paidy, Type.seamless);
			const response = await axios.post(
				`${baseUrl}/refunds`,
				{ payment_id: paidyPaymentId, amount: convertedAmount },
				{
					headers: this._headers(credential),
					metadata: { reqId, order, name: AcqName.paidy, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const refund = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: refund.id || order.trans_id,
				payment_id: paidyPaymentId,
				raw_response: refund,
			};
		} catch (err) {
			console.error('Paidy refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			return {
				success: false,
				message: errBody.message || (errBody.error && errBody.error.message) || err.message,
				error_code: errBody.code || errBody.error_code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Paidy payment event pushes. Paidy carries no verified signature
	 * here — the caller must re-confirm via statusCheck before fulfilment
	 * (TODO(go-live): confirm signature verification).
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.data || body.payment || body;
			const paymentId = payload.id || body.id || query.id || '';
			const status = String(payload.status || body.event_type || query.event_type || '').toLowerCase();
			const isSuccess = PAIDY_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && status) {
				const failureInput = classifyPaidyFailure(payload);
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.order?.order_ref || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Paidy webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_headers(credential) {
		return {
			Authorization: `Bearer ${credential.SECRET_KEY}`,
			'Paidy-Version': PAIDY_VERSION,
			'Content-Type': 'application/json',
		};
	}

	/**
	 * Builds the Paidy payments payload. MONEY: JPY is ZERO-DECIMAL — the amount
	 * is a WHOLE number of yen with NO *100 minor-unit conversion.
	 */
	_buildPaymentPayload(order, credential) {
		const amount = Math.round(Number(order.amount));
		const billing = order.billing_details || {};
		return {
			amount,
			currency: 'JPY',
			store_name: credential.STORE_NAME,
			buyer: {
				name: billing.name || order.ord_title || order.trans_id,
				email: billing.email || '',
				phone: billing.phone || '',
			},
			order: {
				items: [
					{
						id: order.trans_id,
						title: order.ord_title || order.desc || order.trans_id,
						quantity: 1,
						unit_price: amount,
					},
				],
				order_ref: order.trans_id,
			},
			metadata: { order_id: order.trans_id },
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
			console.error('Failed to persist Paidy createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PaidySeamlessClient };
