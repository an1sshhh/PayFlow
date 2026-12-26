// src/modules/payment/acquirers/magnati/nonseamless/index.js
//
// Magnati eCommerce Gateway (UAE / Abu Dhabi) non-seamless / hosted
// integration. PayFlow creates a hosted payment session/order and redirects the
// shopper to Magnati's hosted payment page; the result returns via the
// session's returnUrl and the payment webhook.
//
// NB: Built against Magnati's public eCommerce Gateway API documentation.
// Endpoints, credential field names, the hosted redirect flow and the webhook
// payload shape MUST be verified against the live merchant configuration before
// go-live — Magnati response codes are proprietary (not ISO 8583), so an
// explicit message is always passed to the classifier.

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
const ORDER_URL = `${BASE_URL}/sessions`;
const STATUS_URL = `${BASE_URL}/sessions`;
const REFUND_URL = `${BASE_URL}/refunds`;

// Terminal states meaning the payment succeeded.
const TERMINAL_SUCCESS_STATES = ['PURCHASED', 'CAPTURED', 'AUTHORISED'];
// Terminal failure states.
const FAILURE_STATES = ['DECLINED', 'FAILED', 'EXPIRED', 'CANCELLED'];

/**
 * Builds the partial failure input (source/code/message/step) from a Magnati
 * session/webhook item. Magnati response codes are proprietary (not ISO 8583),
 * so an explicit message is always passed.
 *   - DECLINED / FAILED / EXPIRED -> genuine issuer/gateway decline (ACQUIRER)
 *   - CANCELLED                    -> customer abandoned / cancelled (USER)
 *   - ERROR                        -> our request was malformed / technical (OUR_END)
 * A failure referencing 3D Secure ("3D"/"authenticat" in the reason) maps to
 * step '3DS'.
 * @param {object} data - Magnati session/webhook fields ({ state|status, responseCode|errorCode, responseMessage|message|reason })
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

class MagnatiNonSeamlessClient extends IAcquirerClient {
	/**
	 * Create a Magnati hosted payment session and redirect the shopper to it. The
	 * result returns via the returnUrl and the payment webhook.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const sessionRequest = {
				merchantId: credential.MERCHANT_ID,
				orderReference: order.trans_id,
				amount: {
					value: Math.round(Number(order.amount) * 100),
					currency: order.curr_code.toUpperCase(),
				},
				returnUrl: `${appUrl}/core/payment/response/${order._id}`,
				customerEmail: order.customer_email,
				description: order.desc || `Order ${order.trans_id}`,
			};
			if (order.customer_country) {
				sessionRequest.countryCode = order.customer_country;
			}

			const resp = await this.createSession(sessionRequest, credential, order.trans_id);

			const hostedUrl = resp.paymentUrl || resp.redirectUrl || resp.url;
			if (hostedUrl) {
				await Order.updateOne(
					{ _id: order._id },
					{ temp_order_id: resp.orderId || resp.sessionId || resp.id }
				);

				return {
					success: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						action_url: hostedUrl,
					},
					action_url: hostedUrl,
				};
			}

			// Magnati answered without a hosted url and without throwing — persist
			// failure classification (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: 'CREATE_ORDER_FAILED',
							message: 'Magnati hosted session creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: resp ? { id: resp.orderId || resp.sessionId || resp.id || null, state: resp.state || null } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Magnati createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: 'Magnati hosted session creation failed' },
			};
		} catch (e) {
			console.error('MagnatiNonSeamlessClient createOrder error:', e.response?.data || e.message);
			const magErr = e.response?.data;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: magErr?.code || magErr?.errorCode || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: magErr?.message || e.message || 'Magnati hosted session creation failed',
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
					message: e.response?.data?.message || e.message || 'Magnati hosted session creation failed',
				},
			};
		}
	}

	/** Query a hosted session's status via GET {STATUS_URL}/{temp_order_id}. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}

			const base = credential.STATUS_URL || credential.ORDER_URL || STATUS_URL;
			const url = `${base.replace(/\/$/, '')}/${order.temp_order_id}`;
			const resp = await axios.get(url, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.magnati, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const s = resp.data;
			const state = String(s.state || s.status || '').toUpperCase();

			// Terminal failure states produce failure_* fields; active / completed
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
			console.error('MagnatiNonSeamlessClient statusCheck error:', err.response?.data || err.message);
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

	/** Refund a completed payment (full or partial) via POST {REFUND_URL}. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const transactionRef = order.acquirer_transaction_id || order.temp_order_id;
			if (!transactionRef) {
				throw new Error('Missing transaction reference for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.magnati, Type.nonseamless);
			const url = credential.REFUND_URL || REFUND_URL;
			const payload = {
				merchantId: credential.MERCHANT_ID,
				orderReference: order.trans_id,
				transactionId: transactionRef,
				amount: { value: convertedAmount, currency: order.curr_code.toUpperCase() },
			};

			const resp = await axios.post(url, payload, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.magnati, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: resp.data.status || resp.data.state,
				refundid: resp.data.refundId || resp.data.transactionId || resp.data.id,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('MagnatiNonSeamlessClient refund error:', err.response?.data || err.message);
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
			console.error('MagnatiNonSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/** Create a hosted payment session (Bearer auth, JSON). */
	async createSession(data, credential, reqId) {
		const url = credential.ORDER_URL || ORDER_URL;
		const resp = await axios.post(url, data, {
			headers: this.authHeaders(credential),
			metadata: { reqId, name: AcqName.magnati, type: Type.nonseamless, steps: Steps.createOrder },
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

module.exports = { MagnatiNonSeamlessClient };
