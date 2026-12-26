// src/modules/payment/acquirers/stripe/nonseamless/index.js

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');
const {
	NSL_EVENTS,
	assertStripeSignature,
	findOrderForLog,
	ignoredEventResponse,
} = require('../stripeWebhook.js');

const CHECKOUT_SESSIONS_URL = 'https://api.stripe.com/v1/checkout/sessions';
const REFUNDS_URL = 'https://api.stripe.com/v1/refunds';

/**
 * Flatten a (possibly nested) object into Stripe's bracketed
 * x-www-form-urlencoded body format, e.g. line_items[0][price_data][currency].
 */
function toFormBody(obj, prefix, form) {
	form = form || new URLSearchParams();
	for (const [key, value] of Object.entries(obj)) {
		if (value === undefined || value === null) {
			continue;
		}
		const fieldKey = prefix ? `${prefix}[${key}]` : key;
		if (Array.isArray(value)) {
			value.forEach((item, index) => {
				if (item !== null && typeof item === 'object') {
					toFormBody(item, `${fieldKey}[${index}]`, form);
				} else {
					form.append(`${fieldKey}[${index}]`, String(item));
				}
			});
		} else if (typeof value === 'object') {
			toFormBody(value, fieldKey, form);
		} else {
			form.append(fieldKey, String(value));
		}
	}
	return form;
}

/**
 * Stripe body as a flat `{ 'a[b][c]': value }` object. axios form-encodes it
 * byte-for-byte like URLSearchParams, but unlike a URLSearchParams instance (logged
 * as `{}`) or a raw string (CVV not masked), the axios logger's maskSensitiveData
 * can read and mask it — so request logs are useful and PCI-safe.
 */
function toFormFields(obj) {
	return Object.fromEntries(toFormBody(obj));
}

/**
 * Builds the partial failure input (source/code/message/step) for a Stripe
 * error object — a PaymentIntent's `last_payment_error` or the `error` body of
 * a failed API call. Stripe codes are proprietary (not ISO 8583), so an
 * explicit message is always passed. `card_error` is a genuine issuer/acquirer
 * decline (ACQUIRER); anything else (invalid_request_error, api_error, missing
 * error body) is OUR_END. Authentication failures map to step '3DS'.
 * @param {object|null|undefined} error - Stripe error object ({ type, code, decline_code, message })
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyStripeError(error, defaultStep) {
	const err = error || {};
	const code = err.decline_code || err.code || null;
	const is3dsFailure =
		err.code === 'payment_intent_authentication_failure' || /authenticat|3-?ds/i.test(String(code || ''));
	return {
		source: err.type === 'card_error' ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
		code,
		message: err.message || 'Stripe payment failed',
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

/**
 * Builds the partial failure input for an expired Stripe Checkout Session —
 * the customer never completed payment before the session expired, so the
 * failure is customer-side (USER).
 * @param {string} defaultStep - Step to record for the expiry
 * @returns {{ source: string, code: string, message: string, step: string }}
 */
function classifyStripeSessionExpiry(defaultStep) {
	return {
		source: FAILURE_SOURCES.USER,
		code: 'session_expired',
		message: 'Stripe checkout session expired before the customer completed payment',
		step: defaultStep,
	};
}

/**
 * Maps a Stripe Refund `status` onto the generic refund codes the refund
 * service switches on (it matches uppercase codes only; Stripe's lowercase
 * values otherwise fall through to REFUND_PENDING and refunded_amount is never
 * incremented). `pending` / `requires_action` are still in flight.
 * @param {string} status - Stripe refund status
 * @returns {string} REFUND_SUCCESS | REFUND_PENDING | REFUND_FAILED
 */
function mapStripeRefundStatus(status) {
	switch (status) {
		case 'succeeded':
			return 'REFUND_SUCCESS';
		case 'failed':
		case 'canceled':
			return 'REFUND_FAILED';
		default:
			return 'REFUND_PENDING';
	}
}

class StripeNonSeamlessClient extends IAcquirerClient {
	/**
	 * Create a Stripe Checkout Session (hosted payment page) and redirect the
	 * customer to it. The result returns via the success/cancel URLs and webhook.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const session = {
				mode: 'payment',
				client_reference_id: order.trans_id,
				customer_email: order.customer_email,
				success_url: `${responseUrl}?session_id={CHECKOUT_SESSION_ID}`,
				cancel_url: responseUrl,
				line_items: [
					{
						quantity: 1,
						price_data: {
							currency: order.curr_code.toLowerCase(),
							unit_amount: Math.round(Number(order.amount) * 100),
							product_data: { name: order.desc || `Order ${order.trans_id}` },
						},
					},
				],
				payment_intent_data: { metadata: { trans_id: order.trans_id } },
				metadata: { trans_id: order.trans_id },
			};
			const resp = await this.createCheckoutSession(session, credential, order.trans_id, reqId, order);
			if (resp.url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.id, acquirer_transaction_id: resp.id });
				return {
					success: true,
					render_type: viewTypes.REDIRECT,
					render_data: { action_url: resp.url },
					action_url: resp.url,
				};
			}

			// Stripe answered without a redirect url and without throwing — persist
			// failure classification (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: 'CREATE_ORDER_FAILED',
							message: 'Stripe checkout session creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: resp ? { id: resp.id || null, status: resp.status || null } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Stripe createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: 'Stripe checkout session creation failed' },
			};
		} catch (e) {
			console.error('StripeNonSeamlessClient createOrder error:', e.response?.data?.error?.message || e.message);
			// Persist failure classification: a Stripe card_error body is a genuine
			// decline (ACQUIRER); anything else (bad request, network, our exception)
			// is OUR_END.
			const stripeErr = e.response?.data?.error;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure(
							stripeErr
								? {
									...classifyStripeError(stripeErr, FAILURE_STEPS.CREATE_ORDER),
									raw: {
										type: stripeErr.type || null,
										code: stripeErr.code || null,
										decline_code: stripeErr.decline_code || null,
										message: stripeErr.message || null,
									},
								}
								: {
									source: FAILURE_SOURCES.OUR_END,
									code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
									message: e.message || 'Stripe checkout failed',
									step: FAILURE_STEPS.CREATE_ORDER,
									raw: null,
								}
						),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Stripe createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.error?.message || e.message || 'Stripe checkout failed',
				},
			};
		}
	}

	/** Query a Checkout Session's status. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const baseUrl = credential.STATUS_URL || credential.CHECKOUT_URL || CHECKOUT_SESSIONS_URL;
			const url = `${baseUrl.replace(/\/$/, '')}/${order.temp_order_id}`;

			const resp = await axios.get(url, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.stripe, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const s = resp.data;

			// Terminal failure state for a Stripe Checkout Session: 'expired' (the
			// customer never completed payment). Open / complete / paid states never
			// produce failure_* fields — the generic layer clears failure_reason on
			// terminal success.
			let failureDetails = {};
			if (s.status === 'expired') {
				failureDetails = toStatusFailureFields(classifyStripeSessionExpiry(FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: true,
				data: {
					// payment_status: 'paid' | 'unpaid' | 'no_payment_required'
					status_code: s.status,
					payment_ref: s.metadata?.trans_id || order.trans_id,
					payment_id: s.payment_intent || s.id,
					raw_response: s,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('StripeNonSeamlessClient statusCheck error:', err.response?.data || err.message);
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

	/**
	 * Refund a completed Checkout Session. The session id (temp_order_id) is
	 * resolved to its PaymentIntent before issuing the refund.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const paymentIntentId = await this.resolpayflowmentIntent(order, credential, reqId);
			if (!paymentIntentId) {
				throw new Error('Unable to resolve PaymentIntent for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.stripe, Type.nonseamless);
			const url = credential.REFUND_URL || REFUNDS_URL;
			const payload = { payment_intent: paymentIntentId, amount: convertedAmount };
			const resp = await axios.post(url, toFormFields(payload), {
				headers: {
					...this.authHeaders(credential),
					'Idempotency-Key': `refund_${order.trans_id}_${Date.now()}`,
				},
				metadata: { reqId, order, name: AcqName.stripe, type: Type.nonseamless, steps: Steps.refundOrder },
			});
			return {
				success: true,
				status_code: mapStripeRefundStatus(resp.data.status),
				refundid: resp.data.id,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('StripeNonSeamlessClient refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.error?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/** Process an inbound Stripe webhook event into the normalized shape. */
	async webhook(webhookData, credential) {
		// Outside the try: a bad signature must reach the dispatcher as an error so
		// the event is rejected (500), not normalised and processed.
		assertStripeSignature(webhookData, credential);
		const event = webhookData?.body || webhookData || {};
		// `order` + `acqName` on the result are what the webhook controller logs, so
		// Kibana gets payflowTxnId / merchant / amount instead of blanks.
		const logContext = { order: await findOrderForLog(event.data?.object), acqName: 'STRIPE_NONSEAMLESS' };
		if (!NSL_EVENTS.has(event.type)) {
			return ignoredEventResponse(event.type, logContext);
		}
		try {
			const object = event.data?.object || {};
			const paymentId = object.payment_intent || object.id;

			// Failure classification, gated on Stripe failure events only (additive —
			// success / pending events never produce failure_* fields).
			let failureDetails = {};
			if (event.type === 'checkout.session.expired') {
				failureDetails = toStatusFailureFields(classifyStripeSessionExpiry(FAILURE_STEPS.WEBHOOK));
			} else if (event.type === 'checkout.session.async_payment_failed') {
				failureDetails = toStatusFailureFields({
					source: FAILURE_SOURCES.ACQUIRER,
					code: 'async_payment_failed',
					message: 'Stripe asynchronous payment failed',
					step: FAILURE_STEPS.WEBHOOK,
				});
			} else if (event.type === 'payment_intent.payment_failed') {
				failureDetails = toStatusFailureFields(classifyStripeError(object.last_payment_error, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: true,
				...logContext,
				data: {
					status_code: object.status,
					payment_id: paymentId,
					payment_ref: object.metadata?.trans_id || object.client_reference_id,
					event_type: event.type,
					raw_response: event,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('StripeNonSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/**
	 * Create a Checkout Session (bearer auth, form-encoded, idempotent).
	 * `reqId` / `order` feed the axios logger, which skips calls without `order`.
	 */
	async createCheckoutSession(data, credential, idempotencyKey, reqId, order) {
		const url = credential.CHECKOUT_URL || CHECKOUT_SESSIONS_URL;
		const resp = await axios.post(url, toFormFields(data), {
			headers: {
				...this.authHeaders(credential),
				'Idempotency-Key': idempotencyKey,
			},
			metadata: { reqId, order, name: AcqName.stripe, type: Type.nonseamless, steps: Steps.createOrder },
		});
		return resp.data;
	}

	/** Resolve a Checkout Session id (temp_order_id) to its PaymentIntent id. */
	async resolpayflowmentIntent(order, credential, reqId) {
		const baseUrl = credential.STATUS_URL || credential.CHECKOUT_URL || CHECKOUT_SESSIONS_URL;
		const url = `${baseUrl.replace(/\/$/, '')}/${order.temp_order_id}`;
		const resp = await axios.get(url, {
			headers: this.authHeaders(credential),
			metadata: { reqId, order, name: AcqName.stripe, type: Type.nonseamless, steps: Steps.statusCheck },
		});
		return resp.data.payment_intent;
	}

	/** Standard Stripe auth headers (secret key as bearer). */
	authHeaders(credential) {
		const headers = {
			Authorization: `Bearer ${credential.SECRET_KEY}`,
			'Content-Type': 'application/x-www-form-urlencoded',
		};
		if (credential.API_VERSION) {
			headers['Stripe-Version'] = credential.API_VERSION;
		}
		return headers;
	}
}

module.exports = { StripeNonSeamlessClient };
