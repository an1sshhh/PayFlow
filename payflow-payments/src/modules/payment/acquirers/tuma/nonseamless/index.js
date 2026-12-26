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

// Tuma Payments non-seamless client — mobile money collection (Kenya).
//
// Flow: authenticate (static API key Bearer, or OAuth client_credentials —
// selected via credential.AUTH_SCHEME) → create a collection payment. Tuma
// either returns a hosted-page `redirect_url` (→ REDIRECT) or initiates an
// M-Pesa STK push directly (→ RENDER `mpesa_stk` waiting view; the frontend
// polls `${appUrl}/core/payment/response/:orderId`). The final result arrives
// via the Tuma callback on `/core/acquirer_webhook/tuma`; statusCheck falls
// back to the payment-lookup API. Seamless mode is not applicable (mobile
// money — no card, no raw PAN).
//
// TODO(go-live): Tuma's API is NOT publicly documented — this is a BEST-EFFORT
// scaffold; EVERYTHING below is UNVERIFIED and must be confirmed against the
// merchant's Tuma integration pack before go-live:
// - Base URL: assumed `https://api.tuma.com` (credential.BASE_URL overrides).
// - Auth: assumed `Authorization: Bearer <API_KEY>` (AUTH_SCHEME 'API_KEY',
//   default) or OAuth client_credentials at `/oauth/token` with CLIENT_ID +
//   CLIENT_SECRET (AUTH_SCHEME 'OAUTH'). Credential field names UNVERIFIED.
// - Endpoints: POST `/api/v1/payments` (create collection), GET
//   `/api/v1/payments/:reference` (status) — UNVERIFIED.
// - Response shape: whether Tuma returns a hosted `redirect_url` or fires an
//   STK push (both handled), and the reference field name
//   (`reference`/`transaction_id`/`id`) — UNVERIFIED (critical).
// - Status vocabulary: SUCCESS/FAILED/PENDING (+ CANCELLED/EXPIRED) assumed —
//   UNVERIFIED (critical).
// - Amount is an INTEGER in KES (no decimals); phone format 2547XXXXXXXX.
// - Refunds: no documented refund API — reported as not supported.
// - Callback signing unknown — protect the webhook endpoint at the edge (IP
//   allow-listing) until a signature scheme is confirmed.

const DEFAULT_BASE_URL = 'https://api.tuma.com';

// Tuma payment statuses (upper-cased). UNVERIFIED — assumed vocabulary.
const TUMA_SUCCESS_STATUSES = ['SUCCESS', 'SUCCESSFUL', 'COMPLETED', 'PAID'];
const TUMA_FAILURE_STATUSES = ['FAILED', 'FAILURE', 'DECLINED', 'CANCELLED', 'CANCELED', 'EXPIRED'];
const TUMA_USER_CANCEL_STATUSES = ['CANCELLED', 'CANCELED'];

/**
 * Classifies a failed Tuma payment payload (status response or callback) into
 * the shared failure shape. CANCELLED/CANCELED = USER (customer dismissed the
 * STK prompt / hosted page); everything else = ACQUIRER with Tuma's failure
 * text as the message. Mobile money has no 3DS — step is caller-supplied.
 * @param {object} payload - Tuma payment object ({ status, failure_code, error_code, failure_reason, error_message, message })
 * @param {string} [step] - Pipeline step for failure_reason.step
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyTumaFailure(payload = {}, step = FAILURE_STEPS.AUTHORIZATION) {
	const status = String(payload.status || '').toUpperCase();
	const code = payload.failure_code || payload.error_code || payload.code || status || null;
	const acquirerText = payload.failure_reason || payload.error_message || payload.message || payload.detail || null;
	let source;
	let message;
	if (TUMA_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = acquirerText || 'Payment cancelled by customer';
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = acquirerText || `Tuma payment failed (${code || 'FAILED'})`;
	}
	return { source, code, message, step };
}

class TumaNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.tuma, Type.nonseamless);
	}

	/**
	 * Resolves the Bearer token for a request. AUTH_SCHEME 'OAUTH' exchanges
	 * CLIENT_ID + CLIENT_SECRET via client_credentials; anything else uses the
	 * static API_KEY directly. TODO(go-live): token endpoint + field names
	 * UNVERIFIED. Never log the API key or token.
	 */
	async _getAuthToken(reqId, order, credential) {
		if (String(credential.AUTH_SCHEME || '').toUpperCase() === 'OAUTH') {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const response = await axios.post(
				`${baseUrl}/oauth/token`,
				{
					grant_type: 'client_credentials',
					client_id: credential.CLIENT_ID,
					client_secret: credential.CLIENT_SECRET,
				},
				{
					headers: { 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.tuma, type: Type.nonseamless, steps: Steps.generateToken },
				}
			);
			return response.data?.access_token || response.data?.token;
		}
		return credential.API_KEY;
	}

	/**
	 * Validates that the credential set matches the configured AUTH_SCHEME.
	 * @returns {boolean}
	 */
	_hasCredentials(credential) {
		if (String(credential.AUTH_SCHEME || '').toUpperCase() === 'OAUTH') {
			return !!(credential.CLIENT_ID && credential.CLIENT_SECRET);
		}
		return !!credential.API_KEY;
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!this._hasCredentials(credential)) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Tuma credentials');
			return this._createErrorResponse('Tuma configuration error');
		}

		try {
			const token = await this._getAuthToken(reqId, order, credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Tuma authentication failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._createErrorResponse('Payment processing error');
			}

			const payload = {
				reference: order.trans_id,
				// Tuma collections are integer KES (no decimals). UNVERIFIED.
				amount: Math.round(Number(order.amount)),
				currency: 'KES',
				phone_number: order.customer_mobile,
				method: 'MPESA',
				callback_url: `${appUrl}/core/acquirer_webhook/tuma`,
				redirect_url: `${appUrl}/core/payment/response/${order._id}`,
			};

			const response = await axios.post(`${baseUrl}/api/v1/payments`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.tuma, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const paymentRef = resp.reference || resp.transaction_id || resp.id || null;
			const status = String(resp.status || '').toUpperCase();
			const hostedUrl = resp.redirect_url || resp.payment_url || resp.checkout_url || null;

			if (paymentRef && !TUMA_FAILURE_STATUSES.includes(status)) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: paymentRef });

				if (hostedUrl) {
					// Hosted-page variant — send the customer to Tuma's page.
					return {
						success: true,
						orderCreated: true,
						render_type: viewTypes.REDIRECT,
						render_data: {
							view_name: 'redirect',
							type: 'REDIRECT',
							action_url: hostedUrl,
							form_fields: { reference: paymentRef },
							method: 'GET',
						},
						acquirer_type: `${AcqName.tuma}_${Type.nonseamless}`,
					};
				}

				// STK-push variant — NOT a redirect: the customer approves the
				// prompt on their phone; the frontend shows the mpesa_stk view and
				// polls the payment response endpoint until the callback lands.
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'mpesa_stk',
						action_url: `${appUrl}/core/payment/response/${order._id}`,
						form_fields: {
							reference: paymentRef,
							message: 'STK push sent — approve on your phone',
						},
						method: 'GET',
					},
					acquirer_type: `${AcqName.tuma}_${Type.nonseamless}`,
				};
			}

			const message = resp.failure_reason || resp.error_message || resp.message || 'Tuma payment creation failed';
			await this._persistCreateOrderFailure(
				order,
				resp.failure_code || resp.error_code || resp.code || status || 'CREATE_PAYMENT_FAILED',
				message,
				{ source: FAILURE_SOURCES.ACQUIRER }
			);
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.error_message || errBody?.message || e.message || 'Tuma transaction creation failed';
			console.error('Error in createOrder tuma_nonseamless', apiError);
			await this._persistCreateOrderFailure(
				order,
				errBody?.error_code || errBody?.code || 'CREATE_ORDER_EXCEPTION',
				apiError,
				{ source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END }
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const paymentRef = order.temp_order_id;
			if (!paymentRef) {
				return this._statusFailure('FAILED', 'No Tuma payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Tuma payment reference on order',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this._getAuthToken(reqId, order, credential);
			const response = await axios.get(`${baseUrl}/api/v1/payments/${paymentRef}`, {
				headers: { Authorization: `Bearer ${token}` },
				metadata: { reqId, order, name: AcqName.tuma, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const payment = response.data || {};
			const status = String(payment.status || '').toUpperCase();
			const paymentId = payment.transaction_id || payment.mpesa_receipt || payment.id || '';
			if (paymentId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: paymentId });
			}

			const isSuccess = TUMA_SUCCESS_STATUSES.includes(status);
			// Emit failure_* fields only for terminal failures — PENDING (and any
			// unknown status) stays unclassified so the generic layer keeps polling.
			let failureDetails = {};
			if (!isSuccess && TUMA_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyTumaFailure(payment, FAILURE_STEPS.PAYMENT_RESPONSE));
			}

			return {
				success: isSuccess,
				data: {
					status_code: status || 'PENDING',
					payment_ref: payment.reference || paymentRef,
					payment_id: paymentId || order.acquirer_transaction_id || '',
					raw_response: payment,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Tuma statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: error.response?.data?.error_code || 'STATUS_CHECK_EXCEPTION',
				message: error.response?.data?.error_message || error.message || 'Tuma status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Tuma exposes no documented refund API — refunds are reported as not
	 * supported. TODO(go-live): if the merchant integration pack documents a
	 * refund endpoint, implement it here (with convertRefundAmount from
	 * shared/utils/common.js for the unit conversion).
	 */
	async refund(_reqId, _order, _credential, _refundAmount) {
		return {
			success: false,
			message: 'REFUND_NOT_SUPPORTED — Tuma has no documented refund API; process reversals via the Tuma dashboard',
		};
	}

	/**
	 * Handles the Tuma collection callback. TODO(go-live): callback shape and
	 * signature scheme UNVERIFIED — no signing assumed; protect the endpoint by
	 * IP allow-listing at the edge. Orders are matched by `temp_order_id` =
	 * reference/transaction_id saved at createOrder.
	 */
	async webhook(webhookData) {
		try {
			const callback = webhookData?.data || webhookData || {};
			const paymentRef = callback.reference || callback.transaction_id || callback.id;
			if (!paymentRef) {
				throw new Error('Missing payment reference in webhook data');
			}

			const status = String(callback.status || '').toUpperCase();
			let status_code;
			if (TUMA_SUCCESS_STATUSES.includes(status)) {
				status_code = 'CAPTURED';
			} else if (TUMA_FAILURE_STATUSES.includes(status)) {
				status_code = 'FAIL';
			} else {
				status_code = 'PENDING';
			}

			const paymentId = callback.transaction_id || callback.mpesa_receipt || '';
			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: paymentId,
				callbackdata: webhookData,
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyTumaFailure(callback, FAILURE_STEPS.WEBHOOK);
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						status: callback.status || null,
						failure_code: callback.failure_code || callback.error_code || null,
						failure_reason: callback.failure_reason || callback.error_message || callback.message || null,
						reference: paymentRef,
					},
				});
			}

			const order = await Order.findOneAndUpdate(
				{ temp_order_id: { $in: [paymentRef, callback.reference, callback.transaction_id].filter(Boolean) } },
				webhookUpdate,
				{ new: true }
			);

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: paymentId,
				req_body: webhookData,
				acqName: `${AcqName.tuma}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('Tuma webhook error:', err.message);
			return { status: false, message: err.message, raw_response: webhookData };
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
			console.error('Failed to persist Tuma createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { TumaNonSeamlessClient };
