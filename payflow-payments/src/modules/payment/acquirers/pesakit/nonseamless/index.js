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

// PesaKit mobile-money collection non-seamless client (Kenya).
//
// Flow: authenticate (OAuth2 client_credentials → Bearer token, or API-key
// header fallback) → create a collection (`POST /api/v1/collections`) which
// triggers an M-Pesa STK push on the customer's phone → render the
// `mpesa_stk` waiting page (NO redirect — the customer approves on-device) →
// PesaKit notifies our callback URL; statusCheck polls the collection state.
// Seamless is NOT applicable: mobile-money only, no card collection.
//
// TODO(go-live) — PesaKit's API is NOT publicly documented; this is a
// BEST-EFFORT scaffold built from common Kenyan collection-API conventions.
// EVERYTHING below is UNVERIFIED and go-live critical — confirm against
// PesaKit's integration pack / sandbox before enabling:
// - Base URL: assumed `https://api.pesakit.com` (credential.BASE_URL
//   overrides). UNVERIFIED.
// - Auth: assumed OAuth2 client_credentials `POST /oauth/token` with
//   CLIENT_ID/CLIENT_SECRET → `access_token`; API_KEY header fallback
//   (`x-api-key`). Credential field names, endpoint, token shape and the
//   API-key header name are ALL UNVERIFIED.
// - Collection endpoint/fields (`POST /api/v1/collections`,
//   `GET /api/v1/collections/{reference}`) and the response shape
//   ({ status, reference, transaction_id }) are UNVERIFIED.
// - Status vocabulary: assumed SUCCESS / FAILED / PENDING — UNVERIFIED.
// - Amounts: INTEGER KES (M-Pesa convention — no decimals). Confirm.
// - STK push flow: customer approves on phone; there is NO hosted redirect.
// - Refunds: no documented public refund API — reported as
//   REFUND_NOT_SUPPORTED (so `convertRefundAmount` is intentionally not
//   used). Wire a signed refund call if PesaKit documents one.
// - Webhook: no documented signature scheme — callback is classified but NOT
//   cryptographically verified. Confirm signing with PesaKit before go-live.
// NEVER log CLIENT_SECRET / API_KEY / access tokens.

const DEFAULT_BASE_URL = 'https://api.pesakit.com';
const DEFAULT_CURRENCY = 'KES';

// PesaKit collection statuses (assumed — UNVERIFIED).
const PESAKIT_SUCCESS_STATUSES = ['SUCCESS'];
const PESAKIT_FAILURE_STATUSES = ['FAILED'];

/**
 * Classifies a non-success PesaKit collection payload. PesaKit codes are
 * proprietary (not ISO 8583) so an explicit message is always passed.
 * Cancellation on the STK prompt maps to USER; auth/validation errors map to
 * OUR_END; everything else is an ACQUIRER decline.
 * @param {object} payload - PesaKit collection / callback payload ({ status, reason, message, error, code })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPesakitFailure(payload = {}) {
	const status = String(payload.status || '').toUpperCase();
	const reason = payload.reason || payload.message || payload.error_description || payload.detail || null;
	const code = payload.code || payload.error_code || payload.error || status || null;
	const isUser = /cancel/i.test(status) || /cancel|declined by user|rejected by user/i.test(reason || '');
	const isOurEnd = /unauthori[sz]ed|invalid[_ ](token|credential|api[_ ]key)|validation/i.test(
		`${code || ''} ${reason || ''}`
	);
	let source;
	let message;
	if (isUser) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on the M-Pesa prompt';
	} else if (isOurEnd) {
		source = FAILURE_SOURCES.OUR_END;
		message = reason || `PesaKit request rejected (${code || 'INVALID_REQUEST'})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = reason || `PesaKit payment failed (${status || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class PesakitNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.pesakit, Type.nonseamless);
	}

	/**
	 * Builds the auth headers for PesaKit API calls. Prefers OAuth2
	 * client_credentials (CLIENT_ID + CLIENT_SECRET → Bearer token); falls
	 * back to the `x-api-key` header when only API_KEY is configured.
	 * TODO(go-live): OAuth endpoint, grant shape and API-key header name are
	 * UNVERIFIED.
	 * @param {string} reqId - Request id for logging metadata
	 * @param {object} order - Order (logging metadata only)
	 * @param {object} credential - Acquirer credentials
	 * @returns {Promise<object>} Headers object including Content-Type
	 */
	async _getAuthHeaders(reqId, order, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		if (credential.CLIENT_ID && credential.CLIENT_SECRET) {
			const response = await axios.post(
				`${baseUrl}/oauth/token`,
				{
					grant_type: 'client_credentials',
					client_id: credential.CLIENT_ID,
					client_secret: credential.CLIENT_SECRET,
				},
				{
					headers: { 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.pesakit, type: Type.nonseamless, steps: Steps.generateToken },
				}
			);
			const token = response.data?.access_token;
			if (!token) {
				throw new Error('PesaKit authentication failed: no access_token returned');
			}
			return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
		}
		return { 'x-api-key': credential.API_KEY, 'Content-Type': 'application/json' };
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { CLIENT_ID, CLIENT_SECRET, API_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!(CLIENT_ID && CLIENT_SECRET) && !API_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required PesaKit credentials');
			return this._createErrorResponse('PesaKit configuration error');
		}

		try {
			const headers = await this._getAuthHeaders(reqId, order, credential);
			const payload = {
				reference: order.trans_id,
				// M-Pesa amounts are whole KES (no decimals) — UNVERIFIED for PesaKit.
				amount: Math.round(Number(order.amount)),
				currency: (order.curr_code || DEFAULT_CURRENCY).toUpperCase(),
				phone_number: order.customer_mobile,
				channel: 'MPESA',
				callback_url: `${appUrl}/core/acquirer_webhook/pesakit`,
			};

			const response = await axios.post(`${baseUrl}/api/v1/collections`, payload, {
				headers,
				metadata: { reqId, order, name: AcqName.pesakit, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const collection = response.data || {};
			const reference = collection.reference || collection.transaction_id || null;
			const status = String(collection.status || '').toUpperCase();
			if (reference && !PESAKIT_FAILURE_STATUSES.includes(status)) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: reference });

				// STK push: the customer approves on their phone — render the
				// waiting page (NO redirect to an acquirer-hosted URL).
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'mpesa_stk',
						action_url: `${appUrl}/core/payment/response/${order._id}`,
						form_fields: { message: 'Approve on your phone', reference },
					},
					acquirer_type: `${AcqName.pesakit}_${Type.nonseamless}`,
				};
			}

			const failureInput = classifyPesakitFailure(collection);
			await this._persistCreateOrderFailure(
				order,
				failureInput.code || 'CREATE_COLLECTION_FAILED',
				failureInput.message || 'PesaKit collection creation failed',
				{ source: failureInput.source }
			);
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError =
				errBody?.message ||
				errBody?.error_description ||
				errBody?.detail ||
				e.message ||
				'PesaKit collection creation failed';
			console.error('Error in createOrder pesakit_nonseamless', apiError);
			let source;
			if (e.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			await this._persistCreateOrderFailure(
				order,
				errBody?.code || errBody?.error || 'CREATE_ORDER_EXCEPTION',
				apiError,
				{ source }
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const reference = order.callbackdata?.reference || order.temp_order_id || null;
			if (!reference) {
				return this._statusFailure('FAILED', 'No PesaKit collection reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No PesaKit collection reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const headers = await this._getAuthHeaders(reqId, order, credential);
			const response = await axios.get(`${baseUrl}/api/v1/collections/${reference}`, {
				headers,
				metadata: { reqId, order, name: AcqName.pesakit, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const collection = response.data || {};
			const status = String(collection.status || '').toUpperCase();

			if (collection.transaction_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: collection.transaction_id });
			}

			const isSuccess = PESAKIT_SUCCESS_STATUSES.includes(status);
			// PENDING is non-terminal: not success, but no failure_* fields either
			// (the generic layer treats those as terminal).
			let failureDetails = {};
			if (!isSuccess && PESAKIT_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields({
					...classifyPesakitFailure(collection),
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: status || 'PENDING',
					payment_ref: collection.reference || order.trans_id,
					payment_id: collection.transaction_id || reference,
					raw_response: collection,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('PesaKit statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'PesaKit status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * PesaKit has no documented public refund API — refunds are reported as
	 * REFUND_NOT_SUPPORTED without calling out. TODO(go-live): wire a signed
	 * refund call (and convertRefundAmount) if PesaKit documents one.
	 */
	async refund(reqId, order, credential, refundAmount) {
		console.error('PesaKit refund requested but not supported:', order.trans_id, refundAmount);
		return {
			success: false,
			status_code: 'REFUND_NOT_SUPPORTED',
			message: 'PesaKit does not expose a public refund API — process the refund from the PesaKit dashboard',
		};
	}

	/**
	 * Handles a PesaKit collection callback. TODO(go-live): PesaKit documents
	 * no webhook signature scheme — the payload is classified but NOT
	 * cryptographically verified. Confirm signing (and verify here) before
	 * enabling in production.
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const payload = webhookData?.body || webhookData || {};
			const status = String(payload.status || '').toUpperCase();
			const isSuccess = PESAKIT_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (!isSuccess && PESAKIT_FAILURE_STATUSES.includes(status)) {
				const failureInput = classifyPesakitFailure(payload);
				failureDetails = toStatusFailureFields({ ...failureInput, step: FAILURE_STEPS.WEBHOOK });
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.reference || '',
					payment_id: payload.transaction_id || payload.id || '',
					raw_response: payload,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('PesaKit webhook error:', error.message);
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
			console.error('Failed to persist PesaKit createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PesakitNonSeamlessClient };
