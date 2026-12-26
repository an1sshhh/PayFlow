// src/modules/payment/acquirers/hyperswitch/seamless/index.js

const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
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

// Juspay HyperSwitch server-to-server (seamless) card client.
//
// *** ORCHESTRATOR — DOUBLE-ORCHESTRATION CAVEAT ***
// HyperSwitch is itself a payment ORCHESTRATOR (it routes each payment to
// downstream acquirers/connectors), exactly like PayFlow. Putting HyperSwitch
// behind PayFlow means TWO orchestration layers: routing, retries, surcharge/fee
// math, and reconciliation happen on BOTH sides, and the downstream acquirer
// of record is chosen by HyperSwitch, not PayFlow. Agree routing ownership,
// settlement reporting, and which layer drives retries with the merchant
// BEFORE go-live.
//
// Flow: card data is collected on the PayFlow host page and sent to HyperSwitch
// with a single create-and-confirm `POST /payments` (`confirm: true`,
// `payment_method_data.card`). `succeeded` / `requires_capture` hand control
// back to our own response handler; `requires_customer_action` returns a
// `next_action.redirect_to_url` 3DS redirect that PayFlow drives; `failed` /
// `cancelled` are synchronous declines. statusCheck re-reads the payment;
// refund posts against the payment_id. Built from PUBLIC docs — NOT a live
// merchant spec.
//
// TODO(go-live): verify against the merchant's HyperSwitch account:
//   - BASE_URL: sandbox `https://sandbox.hyperswitch.io`, prod
//     `https://api.hyperswitch.io` (credential.BASE_URL overrides; sandbox default).
//   - Credential names: API_KEY (sent as the `api-key` header), WEBHOOK_SECRET.
//   - `amount` is in MINOR units (paise/cents): Math.round(order.amount * 100).
//   - `card_exp_year` is sent as a 4-digit string — HyperSwitch examples show
//     both 2- and 4-digit; confirm the account's expectation.
//   - Statuses: succeeded / requires_capture / partially_captured = success;
//     requires_customer_action + next_action.redirect_to_url = 3DS redirect;
//     failed / cancelled = terminal decline.
//   - Webhook signature: HMAC-SHA512 hex over the raw body keyed by the
//     webhook secret, header `x-webhook-signature-512` assumed.
//   - Refund: `convertRefundAmount` has NO HYPERSWITCH mapping — it falls
//     through to the raw default. HyperSwitch expects MINOR units; register a
//     minor-unit mapping in shared/utils/common.js at go-live.

const DEFAULT_BASE_URL = 'https://sandbox.hyperswitch.io';

/**
 * Maps a Hyperswitch native refund status to a PayFlow internal status code.
 * Hyperswitch refund statuses (from docs): succeeded, pending, review, failed.
 * @param {string} nativeStatus - Hyperswitch refund status
 * @param {boolean} isPartial - Whether total refunded < order amount
 */
function mapHyperswitchRefundStatus(nativeStatus, isPartial) {
	switch (String(nativeStatus || '').toUpperCase()) {
		case 'SUCCEEDED':
			return isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
		case 'PENDING':
		case 'REVIEW':
			return 'REFUND_PENDING';
		case 'FAILED':
			return 'REFUND_FAILED';
		default:
			return nativeStatus;
	}
}

// HyperSwitch payment statuses (S2S confirm).
const HYPERSWITCH_SUCCESS_STATUSES = ['succeeded', 'requires_capture', 'partially_captured'];
// createOrder hands 'processing' back to our response handler too (like the
// success states) — statusCheck reconciles it; it is NOT a terminal success.
const HYPERSWITCH_HANDBACK_STATUSES = [...HYPERSWITCH_SUCCESS_STATUSES, 'processing'];
const HYPERSWITCH_ACTION_STATUSES = ['requires_customer_action'];
const HYPERSWITCH_FAILURE_STATUSES = ['failed', 'cancelled'];

/** Parse "MM/YY" or "MM/YYYY" into { exp_month, exp_year } (both strings, 4-digit year). */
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
	return { exp_month: String(parseInt(month, 10)).padStart(2, '0'), exp_year: String(year) };
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * HyperSwitch payment object (mirrors the NSL client). HyperSwitch surfaces
 * the downstream connector's decline under `error_code` / `error_message`
 * (proprietary — not ISO 8583, so an explicit message is always passed).
 * `failed` is an acquirer-side decline (ACQUIRER — nb: the true decliner is
 * HyperSwitch's downstream connector, see the orchestrator caveat above);
 * `cancelled` is a customer abandon (USER). Step is '3DS' when the failure
 * text is authentication-related.
 * @param {object} payment - HyperSwitch payment object ({ status, error_code, error_message, unified_code, unified_message })
 * @param {string} defaultStep - Step to record when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyHyperswitchFailure(payment = {}, defaultStep) {
	const code = payment.error_code || payment.unified_code || payment.status || null;
	const message = payment.error_message || payment.unified_message || payment.status || 'Payment failed at Hyperswitch';
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(String(message));
	let source;
	let finalMessage;
	if (payment.status === 'cancelled') {
		source = FAILURE_SOURCES.USER;
		finalMessage = 'Payment cancelled by customer';
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		finalMessage = message;
	}
	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = defaultStep || FAILURE_STEPS.AUTHORIZATION;
	}
	return { source, code, message: finalMessage, step };
}

/**
 * Builds the partial failure input for a HyperSwitch API error envelope
 * (`{ error: { type, code, message } }`). Validation / API-auth errors
 * (invalid_request, authentication — e.g. a bad api-key) are configuration
 * problems on our side (OUR_END); connector/processing errors are ACQUIRER.
 * @param {object} error - HyperSwitch error object ({ type, code, message })
 * @param {string} defaultStep - Step to record for the failure
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyHyperswitchApiError(error, defaultStep) {
	const err = error || {};
	const type = String(err.type || '').toLowerCase();
	let source;
	if (type.includes('invalid_request') || type.includes('authentication') || type.includes('validation')) {
		source = FAILURE_SOURCES.OUR_END;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
	}
	return {
		source,
		code: err.code || null,
		message: err.message || 'Hyperswitch request failed',
		step: defaultStep || FAILURE_STEPS.CREATE_ORDER,
	};
}

class HyperswitchSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.hyperswitch, Type.seamless);
	}

	/**
	 * Create + confirm a HyperSwitch payment server-to-server (seamless).
	 * Card data is collected on the PayFlow host page and sent to HyperSwitch
	 * directly; PayFlow drives the 3DS redirect. Only CARD is supported.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const pt = order.payment_method_details?.type;
		const profile_id = credential.PROFILE_ID;
		if (pt !== 'CARD') {
			const message = `Hyperswitch seamless supports CARD only, got ${pt}`;
			return {
				success: false,
				render_type: viewTypes.RENDER,
				render_data: { view_name: 'error', message },
				message,
			};
		}

		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const cd = order.payment_method_details.card_details;
			const { exp_month, exp_year } = parseExpiry(cd.exp_date);

			const payload = {
				amount: Math.round(Number(order.amount) * 100),
				currency: (order.curr_code || '').toUpperCase(),
				confirm: true,
				profile_id: profile_id,
				capture_method: 'automatic',
				customer_id: `cust_${order.trans_id}`,
				email: order.customer_email || undefined,
				description: order.desc || order.ord_title || order.trans_id,
				return_url: `${appUrl}/core/payment/response/${order._id}`,
				payment_method: 'card',
				payment_method_data: {
					card: {
						card_number: cd.card_number,
						card_exp_month: exp_month,
						card_exp_year: exp_year,
						card_cvc: cd.card_cvv,
						card_holder_name:
							cd.card_holder_name || `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim(),
					},
				},
			};
			const response = await axios.post(`${baseUrl}/payments`, payload, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.hyperswitch, type: Type.seamless, steps: Steps.createOrder },
			});
			const payment = response.data || {};
			if (payment.payment_id) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: payment.payment_id });
			}

			// 3DS / additional authentication required -> redirect the customer.
			if (HYPERSWITCH_ACTION_STATUSES.includes(payment.status)) {
				const nextAction = payment.next_action || {};
				let redirectUrl;
				if (typeof nextAction.redirect_to_url === 'string' && nextAction.redirect_to_url) {
					redirectUrl = nextAction.redirect_to_url;
				} else {
					redirectUrl = nextAction.redirect_to_url?.url;
				}
				if (redirectUrl) {
					return {
						success: true,
						type: viewTypes.REDIRECT,
						acquirer_type: `${AcqName.hyperswitch}_${Type.seamless}`,
						action_url: redirectUrl,
					};
				}
				// Action required but no redirect target — treat as a failure.
				await this._persistCreateOrderFailure(
					order,
					payment.status,
					'Hyperswitch requires customer action but returned no redirect URL',
					{ source: FAILURE_SOURCES.ACQUIRER, step: FAILURE_STEPS.THREE_DS }
				);
				return this._renderError('Payment processing error');
			}

			// Success / processing -> hand control back to our own response handler.
			if (HYPERSWITCH_HANDBACK_STATUSES.includes(payment.status)) {
				return {
					success: true,
					type: viewTypes.POST_FORM,
					acquirer_type: `${AcqName.hyperswitch}_${Type.seamless}`,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline / failure — persist acquirer-wise classification
			// (additive; the status flow is unchanged).
			const failureInput = classifyHyperswitchFailure(payment, FAILURE_STEPS.CREATE_ORDER);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								payment_id: payment.payment_id || null,
								status: payment.status || null,
								error_code: payment.error_code || null,
								error_message: payment.error_message || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Hyperswitch createOrder failure_reason to DB:', _dbErr.message);
			}
			return this._renderError(`Hyperswitch payment failed (status: ${payment.status})`);
		} catch (e) {
			const hsError = e.response?.data?.error;
			const apiError = hsError?.message || e.message || 'Hyperswitch transaction creation failed';
			console.error('HyperswitchSeamlessClient createOrder error:', apiError);
			let failureInput;
			if (hsError) {
				failureInput = classifyHyperswitchApiError(hsError, FAILURE_STEPS.CREATE_ORDER);
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: apiError,
					step: FAILURE_STEPS.CREATE_ORDER,
				};
			}
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: hsError
								? { type: hsError.type || null, code: hsError.code || null, message: hsError.message || null }
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Hyperswitch createOrder failure_reason to DB:', _dbErr.message);
			}
			return this._renderError('Payment processing error');
		}
	}

	/** Re-read a HyperSwitch payment's status (GET /payments/{payment_id}). */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			const response = await axios.get(`${baseUrl}/payments/${order.temp_order_id}`, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.hyperswitch, type: Type.seamless, steps: Steps.statusCheck },
			});

			const payment = response.data || {};
			if (payment.connector_transaction_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: payment.connector_transaction_id });
			}

			const isSuccess = HYPERSWITCH_SUCCESS_STATUSES.includes(payment.status);
			let failureDetails = {};
			if (!isSuccess && HYPERSWITCH_FAILURE_STATUSES.includes(payment.status)) {
				failureDetails = toStatusFailureFields(classifyHyperswitchFailure(payment, FAILURE_STEPS.AUTHORIZATION));
			}

			// 2) Always fetch the refund status too (optional — present only when
			//    Hyperswitch has refunds for the payment).
			const refundStatus = await this.fetchRefundStatus(reqId, order, credential);

			// 3) Build the payment_status object (always returned).
			const paymentStatusData = {
				status_code: payment.status,
				payment_ref: order.trans_id,
				payment_id: payment.connector_transaction_id || payment.payment_id || '',
				raw_response: payment,
				...failureDetails,
			};

			// 4) Compose the response — refund status wins when a refund exists.
			const data = {
				...paymentStatusData,
				payment_status: paymentStatusData,
			};
			if (refundStatus) {
				data.refund_status = refundStatus;
				data.status_code = refundStatus.status_code;
				data.payment_type = 'refund';
				data.message = refundStatus.message;
			}

			return {
				success: isSuccess,
				data,
			};
		} catch (error) {
			console.error('HyperswitchSeamlessClient statusCheck error:', error.response?.data || error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: error.message || 'Status check failed',
					payment_ref: order.trans_id,
					raw_response: error.response?.data || { error: error.message },
					...toStatusFailureFields({
						source,
						code: 'STATUS_CHECK_EXCEPTION',
						message: error.message || 'Hyperswitch status check failed',
						step: FAILURE_STEPS.AUTHORIZATION,
					}),
				},
			};
		}
	}

	/**
	 * Fetch the refund status for a Hyperswitch payment by listing refunds
	 * (POST /refunds/list filtered by payment_id). Returns a normalized refund
	 * status object — or null when Hyperswitch has no refunds for the payment or
	 * the API errors (so statusCheck falls back to the payment status).
	 * status_code is the mapped PayFlow internal code via mapHyperswitchRefundStatus().
	 */
	async fetchRefundStatus(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.temp_order_id;
			if (!paymentId) {
				return null;
			}

			// The List refunds API requires start_time — default to the order's
			// creation time, or a year back when unavailable.
			const startTime = order.createdAt
				? new Date(order.createdAt).toISOString()
				: new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();

			const response = await axios.post(
				`${baseUrl}/refunds/list`,
				{
					payment_id: paymentId,
					start_time: startTime,
					limit: 50,
				},
				{
					headers: this._authHeaders(credential),
					metadata: {
						reqId,
						order,
						name: AcqName.hyperswitch,
						type: Type.seamless,
						steps: Steps.fetchRefunds,
					},
				}
			);

			const hsRefunds = Array.isArray(response.data?.data) ? response.data.data : [];
			if (hsRefunds.length === 0) {
				return null;
			}

			// Prefer the refund matching our persisted acq_refund_id, falling back
			// to the most recent one.
			const refundRecord = await Refund.findOne({ trans_id: order.trans_id }).lean();
			const matched =
				hsRefunds.find((r) => String(r.id) === String(refundRecord?.acq_refund_id || '')) ||
				hsRefunds[hsRefunds.length - 1];
			const nativeStatus = String(matched.status || '').toUpperCase();

			// Both the refund amounts and order.amount are in MINOR units.
			const totalRefunded = hsRefunds.reduce((sum, r) => sum + Number(r.amount || 0), 0);
			const isPartial = totalRefunded < Number(order.amount);
			const mappedStatus = mapHyperswitchRefundStatus(nativeStatus, isPartial);

			return {
				status_code: mappedStatus,
				payment_ref: String(matched.id || ''),
				payment_id: String(matched.id || ''),
				refund_id: String(matched.id || ''),
				payment_type: 'refund',
				message: matched.reason || `Hyperswitch refund ${mappedStatus}`,
				// Complete Hyperswitch refund data for the payment, surfaced as
				// refund data in raw_response.
				raw_response: hsRefunds,
			};
		} catch (error) {
			console.error('Error in Hyperswitch refund status check:', error.message);
			return null;
		}
	}

	/** Refund a captured HyperSwitch payment (POST /refunds, full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.hyperswitch, Type.seamless);

			const payload = {
				payment_id: order.temp_order_id,
				amount: convertedAmount,
			};

			const response = await axios.post(`${baseUrl}/refunds`, payload, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.hyperswitch, type: Type.seamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: response.data?.status,
				refundid: response.data?.refund_id,
				raw_response: response.data,
			};
		} catch (error) {
			console.error('HyperswitchSeamlessClient refund error:', error.response?.data?.error?.message || error.message);
			return {
				success: false,
				message: error.response?.data?.error?.message || error.message,
				error_code: error.response?.status,
				raw_response: error.response?.data || { error: error.message },
			};
		}
	}

	/**
	 * Verifies a HyperSwitch webhook: HMAC-SHA512 hex over the raw body keyed
	 * by the webhook secret, compared against the `x-webhook-signature-512`
	 * header (FLAG — header name and algorithm assumed, verify at go-live).
	 * The dispatcher passes the acquirer credential on `webhookData.credential`.
	 */
	async webhook(webhookData) {
		try {
			const { headers = {}, rawBody = '', body = {}, credential = {} } = webhookData || {};
			const { WEBHOOK_SECRET } = credential;
			const signature =
				headers['x-webhook-signature-512'] || headers['x-webhook-signature'] || webhookData.signature || '';

			let verified = false;
			if (WEBHOOK_SECRET && signature) {
				const expected = crypto.createHmac('sha512', WEBHOOK_SECRET).update(rawBody).digest('hex');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const payment = body.content?.object || body.data?.object || body;
			const isSuccess = HYPERSWITCH_SUCCESS_STATUSES.includes(payment.status);
			let failureDetails = {};
			if (verified && !isSuccess && HYPERSWITCH_FAILURE_STATUSES.includes(payment.status)) {
				failureDetails = toStatusFailureFields(classifyHyperswitchFailure(payment, FAILURE_STEPS.WEBHOOK));
			}
			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: payment.status,
					payment_ref: payment.payment_id,
					payment_id: payment.connector_transaction_id || payment.payment_id,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('HyperswitchSeamlessClient webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/** Standard HyperSwitch auth headers (secret API key in `api-key`). */
	_authHeaders(credential) {
		return {
			'api-key': credential.API_KEY,
			'Content-Type': 'application/json',
		};
	}

	_renderError(message) {
		return {
			success: false,
			render_type: viewTypes.RENDER,
			render_data: { view_name: 'error', message },
			message,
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
						step: overrides.step || FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Hyperswitch createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { HyperswitchSeamlessClient };
