// src/modules/payment/acquirers/worldpay/nonseamless/index.js
//
// Worldpay Access REST API non-seamless / hosted integration via Hosted Payment
// Pages. PayFlow creates a hosted payment page and redirects the shopper to it;
// the result returns via the configured resultURLs and the payment webhook.
//
// NB: Built against Worldpay Access REST public documentation. Endpoints,
// credential field names, and the webhook event signatures MUST be verified
// against the live merchant configuration before go-live — Worldpay outcome
// strings are proprietary (not ISO 8583), so an explicit failure message is
// always supplied.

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

const PAYMENT_PAGES_URL = 'https://try.access.worldpay.com/payment_pages';
const AUTHORIZATIONS_URL = 'https://try.access.worldpay.com/payments/authorizations';
const WORLDPAY_CONTENT_TYPE = 'application/vnd.worldpay.payments-v7+json';

// Terminal failure `lastEvent` / `outcome` values reported by status polling.
const TERMINAL_FAILURE_EVENTS = ['Refused', 'Cancelled', 'Expired', 'Error'];
// Webhook event types that represent a successful / in-flight payment.
const SUCCESS_EVENTS = ['Authorized', 'SentForSettlement', 'Charged', 'Settled', 'SentForRefund', 'Refunded'];

/**
 * Builds the partial failure input (source/code/message/step) from a Worldpay
 * status poll or webhook event. Worldpay outcome strings are proprietary (not
 * ISO 8583), so an explicit message is always passed.
 *   - refused   -> genuine issuer/acquirer decline (ACQUIRER)
 *   - cancelled -> shopper abandoned / cancelled (USER)
 *   - error     -> configuration / technical problem (OUR_END)
 * A 3DS-related outcome or reason maps to step '3DS'.
 * @param {object} data - Worldpay fields ({ outcome|lastEvent|type, description|refusalDescription, refusalCode|errorName })
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyWorldpayFailure(data, defaultStep) {
	const d = data || {};
	const outcome = d.outcome || d.lastEvent || d.type || null;
	const reason = d.description || d.refusalDescription || d.message || null;
	const code = d.refusalCode || d.errorName || null;

	const outcomeStr = String(outcome || '').toLowerCase();
	let source = FAILURE_SOURCES.ACQUIRER;
	if (outcomeStr === 'cancelled' || outcomeStr === 'canceled') {
		source = FAILURE_SOURCES.USER;
	} else if (outcomeStr === 'error') {
		source = FAILURE_SOURCES.OUR_END;
	}

	const is3dsFailure = /3ds|3-?d|authenticat/i.test(`${outcomeStr} ${reason || ''}`);

	return {
		source,
		code: code || outcome || null,
		message: reason || `Worldpay payment ${outcome || 'failed'}`,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class WorldpayNonSeamlessClient extends IAcquirerClient {
	/**
	 * Create a Worldpay Hosted Payment Page and redirect the shopper to it. The
	 * result returns via the resultURLs and the payment webhook.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const pageRequest = {
				transactionReference: order.trans_id,
				merchant: { entity: credential.ENTITY },
				narrative: { line1: order.desc || 'Payment' },
				value: {
					currency: order.curr_code.toUpperCase(),
					amount: Math.round(Number(order.amount) * 100),
				},
				resultURLs: {
					successURL: responseUrl,
					pendingURL: responseUrl,
					failureURL: responseUrl,
					errorURL: responseUrl,
					cancelURL: responseUrl,
				},
			};

			const resp = await this.createPaymentPage(pageRequest, credential);

			if (resp.url) {
				await Order.updateOne(
					{ _id: order._id },
					{ temp_order_id: order.trans_id }
				);

				return {
					success: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						action_url: resp.url,
					},
					action_url: resp.url,
				};
			}

			// Worldpay answered without a hosted url and without throwing — persist
			// failure classification (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: 'CREATE_ORDER_FAILED',
							message: 'Worldpay hosted payment page creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: resp ? { outcome: resp.outcome || null } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Worldpay createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: 'Worldpay hosted payment page creation failed' },
			};
		} catch (e) {
			console.error('WorldpayNonSeamlessClient createOrder error:', e.response?.data || e.message);
			const wpErr = e.response?.data;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: wpErr?.errorName || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: wpErr?.message || e.message || 'Worldpay hosted payment page creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: wpErr ? { errorName: wpErr.errorName, message: wpErr.message } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Worldpay createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.message || e.message || 'Worldpay hosted payment page creation failed',
				},
			};
		}
	}

	/**
	 * Query a payment's status via GET `${STATUS_URL}/${temp_order_id}` (the
	 * hosted page persists the transactionReference as temp_order_id). Terminal
	 * failure events produce failure_* fields; accepted / pending states never do.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}

			const url = /^https?:\/\//i.test(order.temp_order_id)
				? order.temp_order_id
				: `${(credential.STATUS_URL || '').replace(/\/$/, '')}/${order.temp_order_id}`;

			const resp = await axios.get(url, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.worldpay, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const s = resp.data;
			const outcome = s.lastEvent || s.outcome || null;

			let failureDetails = {};
			if (TERMINAL_FAILURE_EVENTS.includes(String(outcome))) {
				failureDetails = toStatusFailureFields(classifyWorldpayFailure(s, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: true,
				data: {
					status_code: outcome,
					payment_ref: s.transactionReference || order.trans_id,
					payment_id: order.temp_order_id,
					raw_response: s,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('WorldpayNonSeamlessClient statusCheck error:', err.response?.data || err.message);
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

	/** Refund a completed payment (full or partial) via the refund action link. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const paymentId = order.acquirer_transaction_id || order.temp_order_id;
			if (!paymentId) {
				throw new Error('Missing payment reference for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.worldpay, Type.nonseamless);
			const url =
				credential.REFUND_URL ||
				`${(credential.ORDER_URL || AUTHORIZATIONS_URL).replace(/\/$/, '')}/${paymentId}/refunds`;
			const payload = {
				value: { currency: order.curr_code.toUpperCase(), amount: convertedAmount },
			};

			const resp = await axios.post(url, payload, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.worldpay, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: resp.data.outcome || resp.data.status, // e.g. "sentForRefund"
				refundid: resp.data.refundId || resp.data.id || null,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('WorldpayNonSeamlessClient refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/** Process an inbound Worldpay webhook event into the normalized shape. */
	async webhook(webhookData) {
		try {
			const body = webhookData?.body || webhookData || {};
			const details = body.eventDetails || {};
			const eventType = details.type || body.lastEvent || body.type || null;
			const transactionReference = details.transactionReference || body.transactionReference || null;
			const success = SUCCESS_EVENTS.includes(String(eventType));

			let failureDetails = {};
			if (!success) {
				failureDetails = toStatusFailureFields(
					classifyWorldpayFailure({ ...details, type: eventType }, FAILURE_STEPS.WEBHOOK)
				);
			}

			return {
				success: true,
				data: {
					status_code: success ? eventType : 'FAILED',
					payment_id: body.eventId || transactionReference,
					payment_ref: transactionReference,
					event_type: eventType,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('WorldpayNonSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/** Create a Hosted Payment Page (HTTP Basic auth, Worldpay JSON media type). */
	async createPaymentPage(data, credential) {
		const url = credential.ORDER_URL || PAYMENT_PAGES_URL;
		const resp = await axios.post(url, data, {
			headers: this.authHeaders(credential),
			metadata: { name: AcqName.worldpay, type: Type.nonseamless, steps: Steps.createOrder },
		});
		return resp.data;
	}

	/** Standard Worldpay Access auth headers (HTTP Basic + versioned media type). */
	authHeaders(credential) {
		return {
			Authorization: 'Basic ' + Buffer.from(`${credential.USERNAME}:${credential.PASSWORD}`).toString('base64'),
			'Content-Type': WORLDPAY_CONTENT_TYPE,
			Accept: WORLDPAY_CONTENT_TYPE,
		};
	}
}

module.exports = { WorldpayNonSeamlessClient };
