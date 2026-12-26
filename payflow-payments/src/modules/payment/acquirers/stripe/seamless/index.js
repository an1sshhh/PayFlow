// src/modules/payment/acquirers/stripe/seamless/index.js

const { appUrl, environment } = require('../../../../../config.js');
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
const {
	SL_EVENTS,
	assertStripeSignature,
	findOrderForLog,
	ignoredEventResponse,
} = require('../stripeWebhook.js');

const PAYMENT_INTENTS_URL = 'https://api.stripe.com/v1/payment_intents';
const REFUNDS_URL = 'https://api.stripe.com/v1/refunds';

// const STRIPE_TEST_CARD_TOKENS = new Map([
// 	['4242424242424242', 'tok_visa'],
// 	['4000002500003155', 'tok_visa_declined'],
// 	['4000002760003184', 'tok_3ds2_required'],
// 	['4000000000003220', 'tok_visa_chargeDeclinedInsufficientFunds'],
// ]);

const STRIPE_TEST_PAYMENT_METHODS = new Map([
	['4242424242424242', 'pm_card_visa'],
	['4000002500003155', 'pm_card_visa'],
	['4000002760003184', 'pm_card_threeDSecure2Required'],
	['4000000000003220', 'pm_card_visa'],
]);

/**
 * Flatten a (possibly nested) object into Stripe's bracketed
 * x-www-form-urlencoded body format, e.g. payment_method_data[card][number].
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

/** Parse "MM/YY" or "MM/YYYY" into { exp_month, exp_year } (4-digit year). */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let exp_year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		exp_year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		exp_year = parseInt(yearStr, 10);
	}
	return { exp_month: parseInt(month, 10), exp_year };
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
 * Builds the partial failure input for a canceled Stripe PaymentIntent.
 * `requested_by_customer` / `abandoned` (or no reason) are customer-side
 * cancellations (USER); `fraudulent` is RISK; anything else (duplicate,
 * automatic, ...) is treated as acquirer-side.
 * @param {object|null|undefined} intent - Stripe PaymentIntent object
 * @param {string} defaultStep - Step to record for the cancellation
 * @returns {{ source: string, code: string, message: string, step: string }}
 */
function classifyStripeCancellation(intent, defaultStep) {
	const reason = intent?.cancellation_reason || null;
	let source = FAILURE_SOURCES.ACQUIRER;
	if (!reason || reason === 'requested_by_customer' || reason === 'abandoned') {
		source = FAILURE_SOURCES.USER;
	} else if (reason === 'fraudulent') {
		source = FAILURE_SOURCES.RISK;
	}
	return {
		source,
		code: reason || 'canceled',
		message: reason
			? `Stripe payment intent canceled (${reason})`
			: 'Stripe payment intent was canceled by the customer',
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

// function getStripeCardToken(cardNumber) {
// 	return STRIPE_TEST_CARD_TOKENS.get(String(cardNumber).replace(/\s+/g, '')) || null;
// }

function getStripePaymentMethod(cardNumber) {
	return STRIPE_TEST_PAYMENT_METHODS.get(String(cardNumber).replace(/\s+/g, '')) || null;
}

class StripeSeamlessClient extends IAcquirerClient {
	/**
	 * Create + confirm a Stripe PaymentIntent server-to-server (direct/seamless).
	 * Card data is collected on the PayFlow host page and sent to Stripe directly;
	 * PayFlow drives the 3DS redirect. Only CARD is supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details.type;
			if (pt !== 'CARD') {
				return {
					success: false,
					render_type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `Stripe seamless supports CARD only, got ${pt}` },
				};
			}

			const cd = order.payment_method_details.card_details;

			// SIT / UAT run on Stripe test keys, which do not accept raw card numbers,
			// so known test PANs are mapped to Stripe's test PaymentMethods. Every
			// other environment sends the real card as payment_method_data.
			const isTestEnv = ['SIT', 'UAT'].includes(String(environment).toUpperCase());
			let paymentMethodFields;
			if (isTestEnv) {
				const paymentMethod = getStripePaymentMethod(cd.card_number);
				if (!paymentMethod) {
					throw new Error('Stripe seamless requires a supported Stripe test card number');
				}
				paymentMethodFields = {
					payment_method: paymentMethod,
					payment_method_options: {
						card: {
							request_three_d_secure: paymentMethod === 'pm_card_threeDSecure2Required' ? 'any' : 'automatic',
						},
					},
				};
			} else {
				const { exp_month, exp_year } = parseExpiry(cd.exp_date);
				paymentMethodFields = {
					payment_method_data: {
						type: 'card',
						card: {
							number: String(cd.card_number || '').replace(/\s+/g, ''),
							exp_month,
							exp_year,
							cvc: cd.card_cvv,
						},
						billing_details: {
							name: cd.card_holder_name || `${order.customer_first_name} ${order.customer_last_name}`.trim(),
							email: order.customer_email,
							phone: order.customer_mobile,
						},
					},
					payment_method_options: { card: { request_three_d_secure: 'automatic' } },
				};
			}

			const paymentIntent = {
				// Stripe takes MINOR units, and the seamless path (createSeamlessPayment)
				// hands the client order.amount already in minor units (4100 = 41.00) —
				// unlike nonseamless, where captureOrder divides by 100 first. So pass it
				// through; multiplying here charged 100x.
				amount: Math.round(Number(order.amount)),
				currency: order.curr_code.toLowerCase(),
				confirm: true,
				description: order.desc || 'Stripe Payment',
				return_url: `${appUrl}/core/payment/response/${order._id}`,
				payment_method_types: ['card'],
				...paymentMethodFields,
				metadata: { trans_id: order.trans_id },
			};
			const resp = await this.createPaymentIntent(paymentIntent, credential, order.trans_id, reqId, order);

			await Order.updateOne({ _id: order._id }, { temp_order_id: resp.id, acquirer_transaction_id: resp.id });

			// 3DS / additional authentication required -> redirect the customer.
			const redirectUrl = resp.next_action?.redirect_to_url?.url;
			if (resp.status === 'requires_action' && redirectUrl) {
				return {
					success: true,
					render_type: viewTypes.REDIRECT,
					render_data: { action_url: redirectUrl },
					action_url: redirectUrl,
					acquirer_transaction_id: resp.id,
				};
			}

			// Terminal-ish states (succeeded / processing / requires_capture):
			// hand control back to our own response handler to reconcile status.
			if (['succeeded', 'processing', 'requires_capture'].includes(resp.status)) {
				return {
					success: true,
					render_type: viewTypes.REDIRECT,
					render_data: { action_url: `${appUrl}/core/payment/response/${order._id}` },
					action_url: `${appUrl}/core/payment/response/${order._id}`,
					acquirer_transaction_id: resp.id,
				};
			}

			// Synchronous failure — the confirm was declined (requires_payment_method
			// with last_payment_error) or the intent was canceled. Persist acquirer-wise
			// failure classification (additive — status flow unchanged).
			const lastPaymentError = resp.last_payment_error;
			const failureInput =
				resp.status === 'canceled'
					? classifyStripeCancellation(resp, FAILURE_STEPS.CREATE_ORDER)
					: classifyStripeError(lastPaymentError, FAILURE_STEPS.CREATE_ORDER);
			if (resp.status !== 'canceled' && !lastPaymentError) {
				failureInput.message = `Stripe payment failed (status: ${resp.status})`;
			}
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								id: resp.id || null,
								status: resp.status || null,
								code: lastPaymentError?.code || null,
								decline_code: lastPaymentError?.decline_code || null,
								message: lastPaymentError?.message || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Stripe createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				render_type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: `Stripe payment failed (status: ${resp.status})` },
			};
		} catch (e) {
			console.error('StripeSeamlessClient createOrder error:', e.response?.data?.error?.message || e.message);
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
									message: e.message || 'Stripe payment failed',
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
				success: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.error?.message || e.message || 'Stripe payment failed',
				},
			};
		}
	}

	/** Query a PaymentIntent's status. */
	async statusCheck(reqId, order, credential) {
		try {
			const url = `${PAYMENT_INTENTS_URL}/${order.temp_order_id}`;

			const resp = await axios.get(url, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.stripe, type: Type.seamless, steps: Steps.statusCheck },
			});

			const s = resp.data;

			// Terminal failure states for a Stripe PaymentIntent: 'canceled', or
			// 'requires_payment_method' after a failed confirm (last_payment_error set).
			// Pending / requires_action / processing / succeeded never produce failure_*
			// fields — the generic layer clears failure_reason on terminal success.
			let failureDetails = {};
			if (s.status === 'canceled') {
				failureDetails = toStatusFailureFields(classifyStripeCancellation(s, FAILURE_STEPS.AUTHORIZATION));
			} else if (s.status === 'requires_payment_method' && s.last_payment_error) {
				failureDetails = toStatusFailureFields(classifyStripeError(s.last_payment_error, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: true,
				data: {
					status_code: s.status,
					payment_ref: s.metadata?.trans_id || order.trans_id,
					payment_id: s.id,
					raw_response: s,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('StripeSeamlessClient statusCheck error:', err.response?.data || err.message);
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

	/** Refund a captured PaymentIntent (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.stripe, Type.seamless);
			const url = credential.REFUND_URL || REFUNDS_URL;
			const payload = {
				payment_intent: order.temp_order_id,
				amount: convertedAmount,
			};

			const resp = await axios.post(url, toFormFields(payload), {
				headers: {
					...this.authHeaders(credential),
					'Idempotency-Key': `refund_${order.trans_id}_${Date.now()}`,
				},
				metadata: { reqId, order, name: AcqName.stripe, type: Type.seamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: mapStripeRefundStatus(resp.data.status),
				refundid: resp.data.id,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('StripeSeamlessClient refund error:', err.response?.data || err.message);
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
		const logContext = { order: await findOrderForLog(event.data?.object), acqName: 'STRIPE_SEAMLESS' };
		if (!SL_EVENTS.has(event.type)) {
			return ignoredEventResponse(event.type, logContext);
		}
		try {
			const object = event.data?.object || {};
			const paymentId = object.payment_intent || object.id;

			// Failure classification, gated on Stripe failure events only (additive —
			// success / pending events never produce failure_* fields).
			let failureDetails = {};
			if (event.type === 'payment_intent.payment_failed') {
				failureDetails = toStatusFailureFields(classifyStripeError(object.last_payment_error, FAILURE_STEPS.WEBHOOK));
			} else if (event.type === 'payment_intent.canceled') {
				failureDetails = toStatusFailureFields(classifyStripeCancellation(object, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: true,
				...logContext,
				data: {
					status_code: object.status,
					payment_id: paymentId,
					payment_ref: object.metadata?.trans_id,
					event_type: event.type,
					raw_response: event,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('StripeSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/**
	 * Create + confirm a PaymentIntent (bearer auth, form-encoded, idempotent).
	 * `reqId` / `order` feed the axios logger, which skips calls without `order`.
	 */
	async createPaymentIntent(data, credential, idempotencyKey, reqId, order) {
		const url = credential.ORDER_URL || PAYMENT_INTENTS_URL;
		const resp = await axios.post(url, toFormFields(data), {
			headers: {
				...this.authHeaders(credential),
				'Idempotency-Key': idempotencyKey,
			},
			metadata: { reqId, order, name: AcqName.stripe, type: Type.seamless, steps: Steps.createOrder },
		});
		return resp.data;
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

module.exports = { StripeSeamlessClient };
