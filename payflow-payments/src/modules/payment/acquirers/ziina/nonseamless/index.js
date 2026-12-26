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

// Ziina hosted payment-intent non-seamless client.
//
// Flow: create a Payment Intent (Bearer API key) → redirect the customer to
// Ziina's hosted `redirect_url`. Ziina redirects back to our response URL;
// statusCheck reads the payment intent status. Seamless is NOT applicable —
// Ziina is hosted-only and exposes no raw-card (S2S PAN) API.
//
// TODO(go-live): verify against the merchant's Ziina account —
// - BASE_URL: `https://api-v2.ziina.com/api` (public docs).
// - API_KEY credential name (Authorization: Bearer <API_KEY>).
// - `amount` is MINOR units (fils; AED * 100).
// - payment intent statuses: 'completed' (success), 'failed', 'cancelled',
//   'requires_payment_instrument' / 'pending' (in-flight).
// - `test` flag on create (credential.TEST_MODE === true).
// - refund endpoint POST /refund { payment_intent_id, amount } — confirm.
// - webhook signature scheme (HMAC secret / header name) — confirm.

const DEFAULT_BASE_URL = 'https://api-v2.ziina.com/api';

// Ziina payment_intent statuses (lower-cased before comparison).
const ZIINA_SUCCESS_STATUSES = ['completed', 'paid'];
const ZIINA_USER_CANCEL_STATUSES = ['cancelled', 'canceled'];
const ZIINA_FAILURE_STATUSES = ['failed', ...ZIINA_USER_CANCEL_STATUSES];

/**
 * Classifies a non-success Ziina payment intent. 'failed' is an acquirer
 * decline; 'cancelled' is the customer abandoning the hosted page (USER).
 * Step is 3DS when the failure text is authentication-related, otherwise
 * AUTHORIZATION.
 * @param {object} intent - Ziina payment intent ({ status, error, message })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyZiinaFailure(intent = {}) {
	const status = String(intent.status || '').toLowerCase();
	const intentError = typeof intent.error === 'object' && intent.error !== null ? intent.error : null;
	const code = (intentError ? intentError.code : intent.error) || intent.status || null;
	const acquirerText = (intentError ? intentError.message : null) || intent.message || intent.detail || null;
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(acquirerText || '');
	const isUser = ZIINA_USER_CANCEL_STATUSES.includes(status);
	let source;
	if (isUser) {
		source = FAILURE_SOURCES.USER;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
	}
	let message;
	if (isUser) {
		message = 'Payment cancelled by customer on Ziina page';
	} else {
		message = acquirerText || `Ziina payment failed (${code || 'FAILED'})`;
	}
	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = FAILURE_STEPS.AUTHORIZATION;
	}
	return { source, code, message, step };
}

class ZiinaNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.ziina, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Ziina credentials');
			return this._createErrorResponse('Ziina configuration error');
		}

		try {
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			// Ziina amounts are MINOR units (fils; AED * 100).
			const payload = {
				amount: Math.round(Number(order.amount) * 100),
				currency_code: (order.curr_code || 'AED').toUpperCase(),
				message: order.desc || order.ord_title || order.trans_id,
				success_url: responseUrl,
				cancel_url: responseUrl,
				test: credential.TEST_MODE === true,
			};

			const response = await axios.post(`${baseUrl}/payment_intent`, payload, {
				headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.ziina, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const intent = response.data || {};
			if (intent.id && intent.redirect_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: intent.id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: intent.redirect_url,
						form_fields: { payment_intent_id: intent.id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.ziina}_${Type.nonseamless}`,
				};
			}

			const message = intent.message || 'Ziina payment intent creation failed';
			await this._persistCreateOrderFailure(order, intent.status || 'CREATE_INTENT_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const apiError = e.response?.data?.message || e.message || 'Ziina transaction creation failed';
			console.error('Error in createOrder ziina_nonseamless', apiError);
			const httpStatus = e.response?.status;
			// 400/401/403 are our request/credential problems; other acquirer
			// responses are ACQUIRER; no response (network) is OUR_END.
			let source;
			if (!e.response || httpStatus === 400 || httpStatus === 401 || httpStatus === 403) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(
				order,
				e.response?.data?.code || String(httpStatus || 'CREATE_ORDER_EXCEPTION'),
				apiError,
				{ source }
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const intentId = order.callbackdata?.payment_intent_id || order.temp_order_id;
			if (!intentId) {
				return this._statusFailure('FAILED', 'No payment intent reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Ziina payment intent id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/payment_intent/${intentId}`, {
				headers: { Authorization: `Bearer ${credential.API_KEY}` },
				metadata: { reqId, order, name: AcqName.ziina, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const intent = response.data || {};
			const status = String(intent.status || '').toLowerCase();
			const isSuccess = ZIINA_SUCCESS_STATUSES.includes(status);
			// 'requires_payment_instrument' / 'pending' are in-flight — not
			// success, but not a terminal failure either, so no failure fields.
			let failureDetails = {};
			if (!isSuccess && ZIINA_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyZiinaFailure(intent));
			}

			if (isSuccess && intent.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: intent.id });
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: intent.status,
					payment_ref: order.trans_id,
					payment_id: intent.id || intentId,
					raw_response: intent,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Ziina statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Ziina status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			// TODO(go-live): confirm the refund endpoint and payload with Ziina.
			const refundRequest = {
				payment_intent_id: order.temp_order_id,
				amount: convertRefundAmount(refundAmount, AcqName.ziina, Type.nonseamless),
			};

			const response = await axios.post(`${baseUrl}/refund`, refundRequest, {
				headers: { Authorization: `Bearer ${credential.API_KEY}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.ziina, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const refundResult = response.data || {};
			if (refundResult.id) {
				return {
					success: true,
					status_code: refundResult.status || 'REFUNDED',
					payment_ref: refundResult.id,
					payment_id: order.temp_order_id,
					raw_response: refundResult,
				};
			}
			return { success: false, message: refundResult.message || 'Ziina refund failed', raw_response: refundResult };
		} catch (err) {
			console.error('Ziina refund error:', err.response?.data?.message || err.message);
			return { success: false, message: err.response?.data?.message || err.message };
		}
	}

	/**
	 * Handles Ziina webhook notifications. Verifies an HMAC-SHA256 signature
	 * over the raw body when a webhook secret + signature are provided
	 * (TODO(go-live): confirm Ziina's signature scheme and header name).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { WEBHOOK_SECRET } = credential || {};
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const signature = headers['x-signature'] || webhookData.signature || '';

			let verified = false;
			if (WEBHOOK_SECRET && signature) {
				const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(String(rawBody)).digest('hex');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const intent = body.data?.object || body.data || body;
			const status = String(intent.status || '').toLowerCase();
			const isSuccess = ZIINA_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (verified && !isSuccess && ZIINA_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyZiinaFailure(intent));
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: intent.status,
					payment_ref: intent.id,
					payment_id: intent.id,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Ziina webhook error:', error.message);
			return { success: false, message: error.message };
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
			console.error('Failed to persist Ziina createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { ZiinaNonSeamlessClient };
