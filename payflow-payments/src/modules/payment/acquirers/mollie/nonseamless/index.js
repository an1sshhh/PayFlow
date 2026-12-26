const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Mollie hosted-checkout non-seamless client.
//
// Flow: create a Payment (POST /v2/payments) → redirect the customer to the
// Mollie-hosted checkout page (`_links.checkout.href`). Mollie redirects back to
// our response URL and independently POSTs a webhook carrying only the payment
// `id`; statusCheck / webhook both re-fetch the authoritative payment from the
// Mollie API to determine the outcome.
//
// TODO(go-live) — verify against the merchant's Mollie account:
//   * BASE_URL — production `https://api.mollie.com` (there is no separate
//     sandbox host; test vs live mode is selected purely by the API key).
//   * API_KEY — the Organisation/Profile access key. `test_...` keys run in test
//     mode, `live_...` keys move real money. Same host for both.
//   * amount.value — MAJOR units as a STRING with exactly two decimals (e.g.
//     '10.00'); amount.currency — UPPERCASE ISO 4217 (e.g. 'EUR', 'USD'). Mollie
//     rejects mismatched decimal precision, so always send `.toFixed(2)`.
//   * statuses — 'paid' = success; 'failed'/'canceled'/'expired' = terminal
//     failure ('canceled' is customer-initiated → USER); 'open'/'pending'/
//     'authorized' = still in progress (treated as pending, no failure fields).
//   * webhook — Mollie sends a form-encoded body with a single `id` field and
//     NO signature/HMAC header. Verification is done by re-fetching the payment
//     by id (a spoofed id simply fails to resolve). Confirm the merchant's
//     webhook endpoint is reachable and the `webhookUrl` below is whitelisted.

const DEFAULT_BASE_URL = 'https://api.mollie.com';

// Mollie payment statuses.
const MOLLIE_SUCCESS_STATUSES = ['paid'];
const MOLLIE_FAILURE_STATUSES = ['failed', 'canceled', 'expired'];

/**
 * Classifies a non-success Mollie payment. Mollie surfaces decline detail under
 * `details.failureReason` / `details.failureMessage`; we default to an acquirer
 * decline, treat 'canceled' as a customer action (USER) and mark 3DS when the
 * message is authentication-related.
 * @param {object} payment - Mollie payment resource
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyMollieFailure(payment = {}) {
	const details = payment.details || {};
	const status = payment.status || null;
	const code = details.failureReason || status || null;
	const message = details.failureMessage || status || null;
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(message || '');
	const isUser = status === 'canceled';
	return {
		source: isUser ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class MollieNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.mollie, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const redirectUrl = `${appUrl}/core/payment/response/${order._id}`;
		const webhookUrl = `${appUrl}/core/acquirer_webhook/mollie`;

		if (!API_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Mollie credentials');
			return this._createErrorResponse('Mollie configuration error');
		}

		try {
			const payload = {
				amount: {
					currency: (order.curr_code || '').toUpperCase(),
					value: Number(order.amount).toFixed(2),
				},
				description: order.ord_title || order.desc || order.trans_id,
				redirectUrl,
				webhookUrl,
				metadata: {
					order_id: order.trans_id,
					merchant_order_token: order.merchant_order_token,
				},
			};

			const response = await axios.post(`${baseUrl}/v2/payments`, payload, {
				headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.mollie, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const payment = response.data || {};
			const checkoutUrl = payment._links?.checkout?.href;
			if (payment.id && checkoutUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: payment.id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: checkoutUrl,
						form_fields: { id: payment.id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.mollie}_${Type.nonseamless}`,
				};
			}

			// Mollie responded but without a checkout link — acquirer-side failure.
			const message = payment.detail || 'Mollie payment creation failed';
			await this._persistCreateOrderFailure(order, payment.status || 'CREATE_PAYMENT_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			// Mollie responded with an error body → ACQUIRER (using response.data.detail);
			// a network/exception with no response → OUR_END.
			const apiError = e.response?.data?.detail || e.message || 'Mollie transaction creation failed';
			console.error('Error in createOrder mollie_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, e.response?.data?.status || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const paymentId = order.callbackdata?.id || order.temp_order_id;
			if (!paymentId) {
				return this._statusFailure('FAILED', 'No Mollie payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Mollie payment id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const payment = await this._fetchPayment(reqId, order, credential, paymentId);
			if (payment.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: payment.id });
			}

			const isSuccess = MOLLIE_SUCCESS_STATUSES.includes(payment.status);
			const isFailure = MOLLIE_FAILURE_STATUSES.includes(payment.status);
			// Success clears failure fields; terminal failure emits them; anything
			// else ('open'/'pending'/'authorized') is still in progress — success
			// false, no failure fields, status_code passed through.
			const failureDetails = isFailure ? toStatusFailureFields(classifyMollieFailure(payment)) : {};

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: payment.status,
					payment_ref: payment.metadata?.order_id || order.trans_id,
					payment_id: payment.id || '',
					raw_response: payment,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Mollie statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Mollie status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Handles a Mollie webhook. Mollie POSTs a form-encoded body carrying only the
	 * payment `id` and NO signature — verification is done by re-fetching the
	 * authoritative payment from the Mollie API (a spoofed id fails to resolve).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const paymentId = webhookData?.body?.id || webhookData?.id;
			if (!paymentId) {
				return { success: false, verified: false, message: 'Missing payment id in Mollie webhook' };
			}

			const payment = await this._fetchPayment(reqId, { trans_id: paymentId }, credential, paymentId);
			const isSuccess = MOLLIE_SUCCESS_STATUSES.includes(payment.status);
			const isFailure = MOLLIE_FAILURE_STATUSES.includes(payment.status);

			return {
				success: isSuccess,
				verified: !!payment.id,
				data: {
					status_code: payment.status,
					payment_ref: payment.metadata?.order_id || '',
					payment_id: payment.id || '',
					raw_response: payment,
					...(isFailure ? toStatusFailureFields(classifyMollieFailure(payment)) : {}),
				},
			};
		} catch (error) {
			console.error('Mollie webhook error:', error.message);
			return { success: false, verified: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Fetches a Mollie payment resource by id.
	 */
	async _fetchPayment(reqId, order, credential, paymentId) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const response = await axios.get(`${baseUrl}/v2/payments/${paymentId}`, {
			headers: { Authorization: `Bearer ${credential.API_KEY}` },
			metadata: { reqId, order, name: AcqName.mollie, type: Type.nonseamless, steps: Steps.statusCheck },
		});
		return response.data || {};
	}

	_createErrorResponse(errormsg) {
		return {
			success: false,
			message: errormsg,
			render_type: viewTypes.RENDER,
			render_data: { view_name: 'error', action_url: '', form_fields: {}, errormsg },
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
			console.error('Failed to persist Mollie createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { MollieNonSeamlessClient };
