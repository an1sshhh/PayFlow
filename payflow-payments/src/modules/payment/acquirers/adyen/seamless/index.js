// src/modules/payment/acquirers/adyen/seamless/index.js
//
// Adyen Checkout API (v71) seamless / server-to-server card integration.
// Card data is collected on the PayFlow host page and posted directly to Adyen's
// `/payments` endpoint; PayFlow drives the 3DS redirect. Only CARD is supported
// in seamless mode.
//
// NB: Built against Adyen's public Checkout API documentation. Endpoints,
// credential field names and the 3DS finalisation flow (`/payments/details`)
// MUST be verified against the live merchant configuration before go-live —
// Adyen has no synchronous "status by pspReference" endpoint, so authoritative
// status arrives via webhook (AUTHORISATION event).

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

const BASE_URL = 'https://checkout-test.adyen.com/v71';
const PAYMENTS_URL = `${BASE_URL}/payments`;

// Adyen resultCodes that mean the payment is in flight / accepted and should be
// reconciled by our own response handler + webhook.
const IN_FLIGHT_RESULTS = ['Authorised', 'Received', 'Pending', 'PresentToShopper'];
// Terminal failure resultCodes.
const FAILURE_RESULTS = ['Refused', 'Error', 'Cancelled'];

/** Parse "MM/YY" or "MM/YYYY" into { expiryMonth, expiryYear } (4-digit year, both zero-padded strings). */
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
	return { expiryMonth: String(parseInt(month, 10)).padStart(2, '0'), expiryYear: String(year) };
}

/**
 * Builds the partial failure input (source/code/message/step) from an Adyen
 * payment response or webhook item. Adyen refusalReasonCodes are proprietary
 * (not ISO 8583), so an explicit message is always passed.
 *   - Refused   -> genuine issuer/acquirer decline (ACQUIRER)
 *   - Cancelled -> shopper abandoned / cancelled (USER)
 *   - Error     -> configuration / technical problem on the request (OUR_END)
 * A refusal referencing 3D Secure (refusalReasonCode '11', or "3D"/"authenticat"
 * in the reason) maps to step '3DS'.
 * @param {object} data - Adyen response ({ resultCode, refusalReason, refusalReasonCode }) or webhook fields ({ eventCode, reason })
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAdyenFailure(data, defaultStep) {
	const d = data || {};
	const resultCode = d.resultCode || null;
	const reason = d.refusalReason || d.reason || null;
	const reasonCode = d.refusalReasonCode || null;

	let source = FAILURE_SOURCES.ACQUIRER;
	if (resultCode === 'Error') {
		source = FAILURE_SOURCES.OUR_END;
	} else if (resultCode === 'Cancelled') {
		source = FAILURE_SOURCES.USER;
	}

	const is3dsFailure = reasonCode === '11' || /3-?d|authenticat/i.test(String(reason || ''));

	return {
		source,
		code: reasonCode || resultCode || null,
		message: reason || `Adyen payment ${resultCode || 'failed'}`,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class AdyenSeamlessClient extends IAcquirerClient {
	/**
	 * Create + authorise an Adyen payment server-to-server (direct/seamless).
	 * Returns a 3DS redirect when the issuer requires authentication, otherwise
	 * hands control to our own response handler to reconcile the result.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `Adyen seamless supports CARD only, got ${pt}` },
				};
			}

			const cd = order.payment_method_details.card_details;
			const { expiryMonth, expiryYear } = parseExpiry(cd.exp_date);

			const paymentRequest = {
				merchantAccount: credential.MERCHANT_ACCOUNT,
				amount: {
					currency: order.curr_code.toUpperCase(),
					value: Math.round(Number(order.amount) * 100),
				},
				reference: order.trans_id,
				returnUrl: `${appUrl}/core/payment/response/${order._id}`,
				channel: 'Web',
				paymentMethod: {
					type: 'scheme',
					number: cd.card_number,
					expiryMonth,
					expiryYear,
					cvc: cd.card_cvv,
					holderName: cd.card_holder_name || `${order.customer_first_name} ${order.customer_last_name}`,
				},
				shopperEmail: order.customer_email,
				shopperReference: order.customer_email,
				additionalData: { allow3DS2: 'true' },
				metadata: { trans_id: order.trans_id },
			};

			const resp = await this.createPayment(paymentRequest, credential, order.trans_id);

			if (resp.pspReference) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.pspReference });
			}

			// 3DS / additional authentication required -> redirect the shopper. Adyen
			// returns an `action` object; for a redirect action the shopper is sent to
			// `action.url` (GET/POST). The result is finalised via `/payments/details`
			// on the returnUrl — wire that in the response handler before go-live.
			const action = resp.action;
			if (action && action.url) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: (action.method || 'get').toLowerCase(),
					action_url: action.url,
				};
			}

			// Accepted / in-flight states: hand control back to our response handler.
			if (IN_FLIGHT_RESULTS.includes(resp.resultCode)) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous failure (Refused / Error / Cancelled, or a resultCode with no
			// actionable next step). Persist acquirer-wise failure classification
			// (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...classifyAdyenFailure(resp, FAILURE_STEPS.CREATE_ORDER),
							raw: {
								pspReference: resp.pspReference || null,
								resultCode: resp.resultCode || null,
								refusalReason: resp.refusalReason || null,
								refusalReasonCode: resp.refusalReasonCode || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Adyen createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: resp.refusalReason || `Adyen payment ${resp.resultCode || 'failed'}`,
				},
			};
		} catch (e) {
			console.error('AdyenSeamlessClient createOrder error:', e.response?.data || e.message);
			// An Adyen error body carries { status, errorCode, message, errorType }.
			// A `validation`/`configuration` errorType is our request being wrong
			// (OUR_END); anything else falls back to OUR_END too, since a thrown
			// request never reached a genuine issuer decision.
			const adyenErr = e.response?.data;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: adyenErr?.errorCode || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: adyenErr?.message || e.message || 'Adyen payment failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: adyenErr
								? { status: adyenErr.status, errorCode: adyenErr.errorCode, errorType: adyenErr.errorType }
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Adyen createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.message || e.message || 'Adyen payment failed',
				},
			};
		}
	}

	/**
	 * Query a payment's status. Adyen's Checkout API has no synchronous
	 * "status by pspReference" endpoint — authoritative status arrives via the
	 * AUTHORISATION webhook. When `credential.STATUS_URL` is configured (a
	 * merchant-side proxy / reporting endpoint) it is queried; otherwise the
	 * payment is reported as still in flight (PENDING).
	 */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}

			if (!credential.STATUS_URL) {
				// No pollable endpoint — webhook is the source of truth.
				return {
					success: true,
					data: {
						status_code: 'PENDING',
						payment_ref: order.trans_id,
						payment_id: order.temp_order_id,
						raw_response: { note: 'Adyen status is webhook-driven; no STATUS_URL configured' },
					},
				};
			}

			const url = `${credential.STATUS_URL.replace(/\/$/, '')}/${order.temp_order_id}`;
			const resp = await axios.get(url, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.adyen, type: Type.seamless, steps: Steps.statusCheck },
			});

			const s = resp.data;

			// Terminal failure resultCodes produce failure_* fields; accepted / pending
			// states never do — the generic layer clears failure_reason on success.
			let failureDetails = {};
			if (FAILURE_RESULTS.includes(s.resultCode)) {
				failureDetails = toStatusFailureFields(classifyAdyenFailure(s, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: true,
				data: {
					status_code: s.resultCode || s.status,
					payment_ref: s.merchantReference || order.trans_id,
					payment_id: s.pspReference || order.temp_order_id,
					raw_response: s,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('AdyenSeamlessClient statusCheck error:', err.response?.data || err.message);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: err.message || 'Status check failed',
					raw_response: err.response?.data || { error: err.message },
				},
			};
		}
	}

	/** Refund a captured payment (full or partial) via POST /payments/{pspReference}/refunds. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const pspReference = order.acquirer_transaction_id || order.temp_order_id;
			if (!pspReference) {
				throw new Error('Missing pspReference for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.adyen, Type.seamless);
			const base = credential.REFUND_BASE_URL || BASE_URL;
			const url = `${base.replace(/\/$/, '')}/payments/${pspReference}/refunds`;
			const payload = {
				merchantAccount: credential.MERCHANT_ACCOUNT,
				amount: { currency: order.curr_code.toUpperCase(), value: convertedAmount },
				reference: `refund_${order.trans_id}`,
			};

			const resp = await axios.post(url, payload, {
				headers: {
					...this.authHeaders(credential),
					'Idempotency-Key': `refund_${order.trans_id}_${Date.now()}`,
				},
				metadata: { reqId, order, name: AcqName.adyen, type: Type.seamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: resp.data.status, // e.g. "received"
				refundid: resp.data.pspReference,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('AdyenSeamlessClient refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/** Process an inbound Adyen webhook notification into the normalized shape. */
	async webhook(webhookData) {
		try {
			const body = webhookData?.body || webhookData || {};
			// Adyen batches items under notificationItems[].NotificationRequestItem.
			const item = body.notificationItems?.[0]?.NotificationRequestItem || body.NotificationRequestItem || body;
			const success = String(item.success) === 'true';

			// Failure classification, gated on unsuccessful notifications only (additive —
			// successful events never produce failure_* fields).
			let failureDetails = {};
			if (!success) {
				failureDetails = toStatusFailureFields(classifyAdyenFailure(item, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: true,
				data: {
					status_code: success ? item.eventCode : 'FAILED',
					payment_id: item.pspReference,
					payment_ref: item.merchantReference,
					event_type: item.eventCode,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('AdyenSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/** Create + authorise a payment (X-API-Key auth, JSON, idempotent). */
	async createPayment(data, credential, idempotencyKey) {
		const url = credential.ORDER_URL || PAYMENTS_URL;
		const resp = await axios.post(url, data, {
			headers: {
				...this.authHeaders(credential),
				'Idempotency-Key': idempotencyKey,
			},
			metadata: { name: AcqName.adyen, type: Type.seamless, steps: Steps.createOrder },
		});
		return resp.data;
	}

	/** Standard Adyen auth headers (API key + JSON). */
	authHeaders(credential) {
		return {
			'X-API-Key': credential.API_KEY,
			'Content-Type': 'application/json',
		};
	}
}

module.exports = { AdyenSeamlessClient };
