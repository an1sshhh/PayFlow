// src/modules/payment/acquirers/magnati/seamless/index.js
//
// Magnati eCommerce Gateway (UAE / Abu Dhabi) seamless / server-to-server card
// integration. Card data is collected on the PayFlow host page and posted
// directly to Magnati's payment endpoint; PayFlow drives the 3DS redirect. Only
// CARD is supported in seamless mode.
//
// NB: Built against Magnati's public eCommerce Gateway API documentation.
// Endpoints, credential field names, the 3DS redirect/finalisation flow and the
// webhook payload shape MUST be verified against the live merchant
// configuration before go-live — Magnati response codes are proprietary (not
// ISO 8583), so an explicit message is always passed to the classifier.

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

const BASE_URL = 'https://api.magnati.com/ecommerce';
const ORDER_URL = `${BASE_URL}/payments`;
const STATUS_URL = `${BASE_URL}/payments`;
const REFUND_URL = `${BASE_URL}/refunds`;

// Terminal states meaning the payment succeeded and control should be handed
// back to our own response handler.
const TERMINAL_SUCCESS_STATES = ['PURCHASED', 'CAPTURED', 'AUTHORISED'];
// Terminal failure states.
const FAILURE_STATES = ['DECLINED', 'FAILED', 'EXPIRED', 'CANCELLED'];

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
 * Builds the partial failure input (source/code/message/step) from a Magnati
 * payment response or webhook item. Magnati response codes are proprietary (not
 * ISO 8583), so an explicit message is always passed.
 *   - DECLINED / FAILED / EXPIRED -> genuine issuer/gateway decline (ACQUIRER)
 *   - CANCELLED                    -> customer abandoned / cancelled (USER)
 *   - ERROR                        -> our request was malformed / technical (OUR_END)
 * A failure referencing 3D Secure ("3D"/"authenticat" in the reason) maps to
 * step '3DS'.
 * @param {object} data - Magnati response/webhook fields ({ state|status, responseCode|errorCode, responseMessage|message|reason })
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyMagnatiFailure(data, defaultStep) {
	const d = data || {};
	const state = String(d.state || d.status || '').toUpperCase();
	const reason = d.responseMessage || d.message || d.reason || null;
	const code = d.responseCode || d.errorCode || null;

	let source = FAILURE_SOURCES.ACQUIRER;
	if (state === 'CANCELLED') {
		source = FAILURE_SOURCES.USER;
	} else if (state === 'ERROR') {
		source = FAILURE_SOURCES.OUR_END;
	}

	const is3dsFailure = /3-?d|authenticat/i.test(String(reason || ''));

	return {
		source,
		code: code || state || null,
		message: reason || `Magnati payment ${d.state || d.status || 'failed'}`,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class MagnatiSeamlessClient extends IAcquirerClient {
	/**
	 * Create + authorise a Magnati payment server-to-server (direct/seamless).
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
					render_data: { view_name: 'error', message: `Magnati seamless supports CARD only, got ${pt}` },
				};
			}

			const cd = order.payment_method_details.card_details;
			const { expiryMonth, expiryYear } = parseExpiry(cd.exp_date);

			const paymentRequest = {
				merchantId: credential.MERCHANT_ID,
				orderReference: order.trans_id,
				amount: {
					value: Math.round(Number(order.amount) * 100),
					currency: order.curr_code.toUpperCase(),
				},
				card: {
					number: cd.card_number,
					expiryMonth,
					expiryYear,
					cvv: cd.card_cvv,
					holderName: cd.card_holder_name || `${order.customer_first_name} ${order.customer_last_name}`,
				},
				returnUrl: `${appUrl}/core/payment/response/${order._id}`,
				customerEmail: order.customer_email,
			};

			const resp = await this.createPayment(paymentRequest, credential, order.trans_id);

			const acquirerId = resp.orderId || resp.transactionId || resp.id;
			if (acquirerId) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: acquirerId });
			}

			// 3DS / additional authentication required -> redirect the shopper to the
			// Magnati-hosted challenge page. The result is finalised on the returnUrl —
			// wire that in the response handler before go-live.
			const redirectUrl = resp.redirectUrl || resp.redirect_url || resp.redirectHtml;
			if (redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			// Terminal success states: hand control back to our response handler.
			const state = String(resp.state || resp.status || '').toUpperCase();
			if (TERMINAL_SUCCESS_STATES.includes(state)) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous failure (DECLINED / FAILED / CANCELLED, or a state with no
			// actionable next step). Persist acquirer-wise failure classification
			// (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...classifyMagnatiFailure(resp, FAILURE_STEPS.CREATE_ORDER),
							raw: {
								orderId: resp.orderId || resp.transactionId || resp.id || null,
								state: resp.state || resp.status || null,
								responseCode: resp.responseCode || resp.errorCode || null,
								responseMessage: resp.responseMessage || resp.message || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Magnati createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: resp.responseMessage || resp.message || `Magnati payment ${resp.state || resp.status || 'failed'}`,
				},
			};
		} catch (e) {
			console.error('MagnatiSeamlessClient createOrder error:', e.response?.data || e.message);
			// A thrown request never reached a genuine issuer decision, so failures
			// here are classified OUR_END.
			const magErr = e.response?.data;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: magErr?.code || magErr?.errorCode || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: magErr?.message || e.message || 'Magnati payment failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: magErr
								? { status: e.response?.status || null, code: magErr.code || magErr.errorCode || null }
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Magnati createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.message || e.message || 'Magnati payment failed',
				},
			};
		}
	}

	/** Query a payment's status via GET {STATUS_URL}/{temp_order_id}. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}

			const base = credential.STATUS_URL || STATUS_URL;
			const url = `${base.replace(/\/$/, '')}/${order.temp_order_id}`;
			const resp = await axios.get(url, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.magnati, type: Type.seamless, steps: Steps.statusCheck },
			});

			const s = resp.data;
			const state = String(s.state || s.status || '').toUpperCase();

			// Terminal failure states produce failure_* fields; accepted / pending
			// states never do — the generic layer clears failure_reason on success.
			let failureDetails = {};
			if (FAILURE_STATES.includes(state)) {
				failureDetails = toStatusFailureFields(classifyMagnatiFailure(s, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: true,
				data: {
					status_code: s.state || s.status,
					payment_ref: s.orderReference || order.trans_id,
					payment_id: s.transactionId || s.orderId || order.temp_order_id,
					raw_response: s,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('MagnatiSeamlessClient statusCheck error:', err.response?.data || err.message);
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

	/** Refund a captured payment (full or partial) via POST {REFUND_URL}. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const transactionRef = order.acquirer_transaction_id || order.temp_order_id;
			if (!transactionRef) {
				throw new Error('Missing transaction reference for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.magnati, Type.seamless);
			const url = credential.REFUND_URL || REFUND_URL;
			const payload = {
				merchantId: credential.MERCHANT_ID,
				orderReference: order.trans_id,
				transactionId: transactionRef,
				amount: { value: convertedAmount, currency: order.curr_code.toUpperCase() },
			};

			const resp = await axios.post(url, payload, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.magnati, type: Type.seamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: resp.data.status || resp.data.state,
				refundid: resp.data.refundId || resp.data.transactionId || resp.data.id,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('MagnatiSeamlessClient refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/** Process an inbound Magnati webhook notification into the normalized shape. */
	async webhook(webhookData) {
		try {
			const body = webhookData?.body || webhookData || {};
			const item = body.payment || body.transaction || body;
			const state = String(item.state || item.status || '').toUpperCase();
			const success = TERMINAL_SUCCESS_STATES.includes(state);

			// Failure classification, gated on unsuccessful notifications only (additive —
			// successful events never produce failure_* fields).
			let failureDetails = {};
			if (!success) {
				failureDetails = toStatusFailureFields(classifyMagnatiFailure(item, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: true,
				data: {
					status_code: success ? state : 'FAILED',
					payment_id: item.transactionId || item.orderId,
					payment_ref: item.orderReference,
					event_type: item.eventType || state,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('MagnatiSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/** Create + authorise a payment (Bearer auth, JSON). */
	async createPayment(data, credential, reqId) {
		const url = credential.ORDER_URL || ORDER_URL;
		const resp = await axios.post(url, data, {
			headers: this.authHeaders(credential),
			metadata: { reqId, name: AcqName.magnati, type: Type.seamless, steps: Steps.createOrder },
		});
		return resp.data;
	}

	/** Standard Magnati auth headers (Bearer API key + JSON). */
	authHeaders(credential) {
		return {
			Authorization: `Bearer ${credential.API_KEY || credential.ACCESS_CODE}`,
			'Content-Type': 'application/json',
		};
	}
}

module.exports = { MagnatiSeamlessClient };
