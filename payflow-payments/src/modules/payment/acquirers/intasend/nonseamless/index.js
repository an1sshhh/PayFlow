const crypto = require('crypto');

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

// IntaSend hosted-checkout non-seamless client (Kenya).
//
// Flow: create a hosted checkout (`POST /checkout/`) → redirect the customer
// to the returned `url` (card / M-Pesa collected on IntaSend's hosted page) →
// IntaSend redirects back to our response URL; statusCheck reads the checkout
// / invoice state. An M-Pesa STK push endpoint
// (`POST /payment/mpesa-stk-push/`) also exists as an alternative direct
// collection flow — not wired here (hosted checkout covers M-Pesa too).
// Seamless is NOT applicable: IntaSend is hosted-page only (no raw-card S2S).
//
// TODO(go-live) — built from PUBLIC docs, verify against the live merchant
// account before enabling:
// - Base URLs: sandbox `https://sandbox.intasend.com/api/v1`, prod
//   `https://payment.intasend.com/api/v1` (credential.BASE_URL overrides).
// - Credential field names: PUBLISHABLE_KEY (ISPubKey...), SECRET_KEY
//   (ISSecretKey...); auth is `Authorization: Bearer <SECRET_KEY>` plus
//   `X-IntaSend-Public-API-Key: <PUBLISHABLE_KEY>` on some endpoints.
// - Checkout endpoint/fields (`/checkout/` → { id, url }) vs the M-Pesa STK
//   endpoint (`/payment/mpesa-stk-push/`).
// - State vocabulary: COMPLETE (success) / FAILED / PENDING / RETRY /
//   PROCESSING — confirm terminal states.
// - Amounts are MAJOR units (KES default); refund via `/chargebacks/`
//   (invoice + amount) — confirm endpoint name and whether partial refunds
//   are supported. INTASEND_NSL relies on convertRefundAmount's default
//   (pass-through / major units) branch.
// - Webhook: IntaSend includes the configured `challenge` token in the
//   payload — verify it matches credential.WEBHOOK_CHALLENGE. No HMAC
//   signature scheme is documented.
// NEVER log SECRET_KEY.

const DEFAULT_BASE_URL = 'https://payment.intasend.com/api/v1';
const DEFAULT_CURRENCY = 'KES';

// IntaSend invoice/checkout states.
const INTASEND_SUCCESS_STATES = ['COMPLETE'];
const INTASEND_FAILURE_STATES = ['FAILED'];

/**
 * Classifies a non-success IntaSend invoice/checkout payload. IntaSend
 * surfaces decline detail as `failed_reason` (text) / `failed_code` on the
 * invoice; codes are proprietary (not ISO 8583) so an explicit message is
 * always passed. Customer cancellation maps to USER.
 * @param {object} payload - IntaSend invoice / webhook payload ({ state, failed_reason, failed_code })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyIntasendFailure(payload = {}) {
	const state = String(payload.state || '').toUpperCase();
	const reason = payload.failed_reason || payload.detail || payload.message || null;
	const isUser = state === 'CANCELLED' || /cancel/i.test(reason || '');
	let source;
	let message;
	if (isUser) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on IntaSend page';
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = reason || `IntaSend payment failed (${state || 'FAILED'})`;
	}
	return {
		source,
		code: payload.failed_code || state || null,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class IntasendNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.intasend, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { PUBLISHABLE_KEY, SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!PUBLISHABLE_KEY || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required IntaSend credentials');
			return this._createErrorResponse('IntaSend configuration error');
		}

		try {
			const payload = {
				public_key: PUBLISHABLE_KEY,
				amount: Number(order.amount),
				currency: (order.curr_code || DEFAULT_CURRENCY).toUpperCase(),
				email: order.customer_email,
				first_name: order.customer_first_name || '',
				last_name: order.customer_last_name || '',
				redirect_url: `${appUrl}/core/payment/response/${order._id}`,
				api_ref: order.trans_id,
			};

			const response = await axios.post(`${baseUrl}/checkout/`, payload, {
				headers: {
					Authorization: `Bearer ${SECRET_KEY}`,
					'X-IntaSend-Public-API-Key': PUBLISHABLE_KEY,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.intasend, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const checkout = response.data || {};
			if (checkout.id && checkout.url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: checkout.id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: checkout.url,
						form_fields: { checkout_id: checkout.id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.intasend}_${Type.nonseamless}`,
				};
			}

			const message = checkout.detail || checkout.message || 'IntaSend checkout creation failed';
			await this._persistCreateOrderFailure(order, checkout.failed_code || 'CREATE_CHECKOUT_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.detail || errBody?.message || e.message || 'IntaSend checkout creation failed';
			console.error('Error in createOrder intasend_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, errBody?.failed_code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const checkoutId =
				order.callbackdata?.checkout_id || order.callbackdata?.invoice_id || order.temp_order_id || null;
			if (!checkoutId) {
				return this._statusFailure('FAILED', 'No IntaSend checkout reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No IntaSend checkout/invoice id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.post(
				`${baseUrl}/checkout/details/`,
				{ checkout_id: checkoutId },
				{
					headers: {
						Authorization: `Bearer ${credential.SECRET_KEY}`,
						'X-IntaSend-Public-API-Key': credential.PUBLISHABLE_KEY,
						'Content-Type': 'application/json',
					},
					metadata: { reqId, order, name: AcqName.intasend, type: Type.nonseamless, steps: Steps.statusCheck },
				}
			);

			const body = response.data || {};
			const invoice = body.invoice || body;
			let state = String(invoice.state || '').toUpperCase();
			if (!state && body.paid === true) {
				state = 'COMPLETE';
			}

			if (invoice.invoice_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: invoice.invoice_id });
			}

			const isSuccess = INTASEND_SUCCESS_STATES.includes(state);
			// PENDING / RETRY / PROCESSING are non-terminal: not success, but no
			// failure_* fields either (the generic layer treats those as terminal).
			let failureDetails = {};
			if (!isSuccess && INTASEND_FAILURE_STATES.includes(state)) {
				failureDetails = toStatusFailureFields(classifyIntasendFailure(invoice));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: state || 'PENDING',
					payment_ref: invoice.api_ref || order.trans_id,
					payment_id: invoice.invoice_id || checkoutId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('IntaSend statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'IntaSend status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const invoiceId = order.acquirer_transaction_id || order.temp_order_id;
			const payload = {
				invoice: invoiceId,
				amount: convertRefundAmount(refundAmount, AcqName.intasend, Type.nonseamless),
				reason: 'Requested by customer',
			};

			const response = await axios.post(`${baseUrl}/chargebacks/`, payload, {
				headers: {
					Authorization: `Bearer ${credential.SECRET_KEY}`,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.intasend, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const refundResult = response.data || {};
			if (refundResult.id || refundResult.chargeback_id) {
				return {
					success: true,
					status_code: refundResult.status || refundResult.state || 'PENDING',
					payment_ref: refundResult.id || refundResult.chargeback_id,
					payment_id: invoiceId,
					raw_response: refundResult,
				};
			}
			return { success: false, message: refundResult.detail || refundResult.message || 'IntaSend refund failed' };
		} catch (err) {
			console.error('IntaSend refund error:', err.response?.data || err.message);
			return { success: false, message: err.response?.data?.detail || err.message };
		}
	}

	/**
	 * Handles an IntaSend webhook. IntaSend does not HMAC-sign webhooks;
	 * instead the payload carries the merchant-configured `challenge` token —
	 * verified here (timing-safe) when credential.WEBHOOK_CHALLENGE is set.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { WEBHOOK_CHALLENGE } = credential || {};
			const payload = webhookData?.body || webhookData || {};

			let verified = true;
			if (WEBHOOK_CHALLENGE) {
				const challenge = String(payload.challenge || '');
				const expected = String(WEBHOOK_CHALLENGE);
				// crypto.timingSafeEqual throws on unequal buffer lengths — length-check first.
				verified =
					challenge.length === expected.length && crypto.timingSafeEqual(Buffer.from(challenge), Buffer.from(expected));
			}

			const state = String(payload.state || '').toUpperCase();
			const isSuccess = verified && INTASEND_SUCCESS_STATES.includes(state);
			let failureDetails = {};
			if (verified && !isSuccess && INTASEND_FAILURE_STATES.includes(state)) {
				const failureInput = classifyIntasendFailure(payload);
				failureDetails = toStatusFailureFields({ ...failureInput, step: FAILURE_STEPS.WEBHOOK });
			}

			return {
				success: isSuccess,
				verified,
				data: {
					status_code: state,
					payment_ref: payload.api_ref || '',
					payment_id: payload.invoice_id || payload.id || '',
					raw_response: payload,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('IntaSend webhook error:', error.message);
			return { success: false, message: error.message, raw_response: webhookData };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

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
			console.error('Failed to persist IntaSend createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { IntasendNonSeamlessClient };
