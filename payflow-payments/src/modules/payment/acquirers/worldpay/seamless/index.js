// src/modules/payment/acquirers/worldpay/seamless/index.js
//
// Worldpay Access REST API seamless / server-to-server card integration.
// Card data is collected on the PayFlow host page and posted directly to
// Worldpay's `/payments/authorizations` endpoint; PayFlow drives the 3DS
// redirect. Only CARD is supported in seamless mode.
//
// NB: Built against Worldpay Access REST public documentation. Endpoints,
// credential field names, the 3DS device-data/challenge flow, and the webhook
// event signatures MUST be verified against the live merchant configuration
// before go-live — Worldpay outcome strings are proprietary (not ISO 8583), so
// an explicit failure message is always supplied.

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

const AUTHORIZATIONS_URL = 'https://try.access.worldpay.com/payments/authorizations';
const WORLDPAY_CONTENT_TYPE = 'application/vnd.worldpay.payments-v7+json';

// Terminal failure `lastEvent` / `outcome` values reported by status polling.
const TERMINAL_FAILURE_EVENTS = ['Refused', 'Cancelled', 'Expired', 'Error'];
// Webhook event types that represent a successful / in-flight payment.
const SUCCESS_EVENTS = ['Authorized', 'SentForSettlement', 'Charged', 'Settled', 'SentForRefund', 'Refunded'];

/** Parse "MM/YY" or "MM/YYYY" into { month, year } (integers, 4-digit year). */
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
	return { month: parseInt(month, 10), year };
}

/** Resolve the payment self / events link (preferred) or resp.id to persist as temp_order_id. */
function extractPaymentId(resp) {
	const links = (resp && resp._links) || {};
	const preferred = links['payments:events'] || links.self;
	if (preferred && preferred.href) {
		return preferred.href;
	}
	const anyKey = Object.keys(links).find((k) => links[k] && links[k].href);
	if (anyKey) {
		return links[anyKey].href;
	}
	return (resp && resp.id) || null;
}

/** Resolve a 3DS device-data / challenge action href from the payment response, if present. */
function find3dsActionHref(resp) {
	const links = (resp && resp._links) || {};
	const key = Object.keys(links).find(
		(k) => /3ds|3-?d|authenticat|challenge|devicedata/i.test(k) && links[k] && links[k].href
	);
	if (key) {
		return links[key].href;
	}
	if (resp) {
		if (resp.deviceDataCollection && resp.deviceDataCollection.url) {
			return resp.deviceDataCollection.url;
		}
		if (resp.challenge && resp.challenge.url) {
			return resp.challenge.url;
		}
	}
	return null;
}

/**
 * Builds the partial failure input (source/code/message/step) from a Worldpay
 * payment response, status poll, or webhook event. Worldpay outcome strings are
 * proprietary (not ISO 8583), so an explicit message is always passed.
 *   - refused            -> genuine issuer/acquirer decline (ACQUIRER)
 *   - cancelled          -> shopper abandoned / cancelled (USER)
 *   - error              -> configuration / technical problem (OUR_END)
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

class WorldpaySeamlessClient extends IAcquirerClient {
	/**
	 * Create + authorise a Worldpay payment server-to-server (direct/seamless).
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
					render_data: { view_name: 'error', message: `Worldpay seamless supports CARD only, got ${pt}` },
				};
			}

			const cd = order.payment_method_details.card_details;
			const { month, year } = parseExpiry(cd.exp_date);

			const paymentRequest = {
				transactionReference: order.trans_id,
				merchant: { entity: credential.ENTITY },
				instruction: {
					narrative: { line1: order.desc || 'Payment' },
					value: {
						currency: order.curr_code.toUpperCase(),
						amount: Math.round(Number(order.amount) * 100),
					},
					paymentInstrument: {
						type: 'card/plain',
						cardHolderName: cd.card_holder_name || `${order.customer_first_name} ${order.customer_last_name}`,
						cardNumber: cd.card_number,
						cardExpiryDate: { month, year },
						cvc: cd.card_cvv,
					},
					method: 'card',
				},
			};

			const resp = await this.createPayment(paymentRequest, credential);

			// Persist the payment self/events link (or id) so status checks and
			// refunds can address the payment later.
			const paymentId = extractPaymentId(resp);
			if (paymentId) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: paymentId });
			}

			// 3DS required -> redirect the shopper to the device-data / challenge
			// action href. The result is finalised on the returnUrl — wire that in the
			// response handler before go-live.
			const threeDsHref = find3dsActionHref(resp);
			if (
				(resp.outcome === '3dsDeviceDataRequired' || resp.outcome === '3dsChallenged' || threeDsHref) &&
				threeDsHref
			) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: threeDsHref,
				};
			}

			// Authorised -> hand control back to our response handler.
			if (resp.outcome === 'authorized') {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous failure (refused, or an outcome with no actionable next
			// step). Persist acquirer-wise failure classification (additive — status
			// flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...classifyWorldpayFailure(resp, FAILURE_STEPS.CREATE_ORDER),
							raw: {
								outcome: resp.outcome || null,
								description: resp.description || null,
								refusalCode: resp.refusalCode || null,
							},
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
					message: resp.description || `Worldpay payment ${resp.outcome || 'failed'}`,
				},
			};
		} catch (e) {
			console.error('WorldpaySeamlessClient createOrder error:', e.response?.data || e.message);
			// A thrown request never reached a genuine issuer decision, so it is
			// classified OUR_END. Worldpay error bodies carry { errorName, message }.
			const wpErr = e.response?.data;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: wpErr?.errorName || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: wpErr?.message || e.message || 'Worldpay payment failed',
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
					message: e.response?.data?.message || e.message || 'Worldpay payment failed',
				},
			};
		}
	}

	/**
	 * Query a payment's status via GET on the stored payment events link (or
	 * `${STATUS_URL}/${temp_order_id}`). Terminal failure events produce
	 * failure_* fields; accepted / pending states never do.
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
				metadata: { reqId, order, name: AcqName.worldpay, type: Type.seamless, steps: Steps.statusCheck },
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
			console.error('WorldpaySeamlessClient statusCheck error:', err.response?.data || err.message);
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

	/** Refund a captured payment (full or partial) via the refund action link. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const paymentId = order.acquirer_transaction_id || order.temp_order_id;
			if (!paymentId) {
				throw new Error('Missing payment reference for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.worldpay, Type.seamless);
			const url =
				credential.REFUND_URL ||
				`${(credential.ORDER_URL || AUTHORIZATIONS_URL).replace(/\/$/, '')}/${paymentId}/refunds`;
			const payload = {
				value: { currency: order.curr_code.toUpperCase(), amount: convertedAmount },
			};

			const resp = await axios.post(url, payload, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.worldpay, type: Type.seamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: resp.data.outcome || resp.data.status, // e.g. "sentForRefund"
				refundid: resp.data.refundId || resp.data.id || null,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('WorldpaySeamlessClient refund error:', err.response?.data || err.message);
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
			console.error('WorldpaySeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/** Create + authorise a payment (HTTP Basic auth, Worldpay JSON media type). */
	async createPayment(data, credential) {
		const url = credential.ORDER_URL || AUTHORIZATIONS_URL;
		const resp = await axios.post(url, data, {
			headers: this.authHeaders(credential),
			metadata: { name: AcqName.worldpay, type: Type.seamless, steps: Steps.createOrder },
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

module.exports = { WorldpaySeamlessClient };
