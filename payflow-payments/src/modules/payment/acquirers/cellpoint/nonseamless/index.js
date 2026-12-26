// src/modules/payment/acquirers/cellpoint/nonseamless/index.js
//
// CellPoint Digital (Velocity) non-seamless / hosted-checkout client.
//
// ============================================================================
// GO-LIVE — READ BEFORE ENABLING
//
// ORCHESTRATOR CAVEAT: CellPoint Digital (Velocity) is itself a payment
// ORCHESTRATOR that routes to downstream acquirers — routing through it from
// PayFlow is DOUBLE ORCHESTRATION. Confirm with the merchant that this routing
// topology (fees, reconciliation, downstream-acquirer visibility, dispute
// flow) is intended before go-live.
//
// API LARGELY UNVERIFIED: CellPoint/Velocity API documentation is
// partner-gated; this is a BEST-EFFORT SCAFFOLD built without verified public
// docs. Before go-live, verify against CellPoint's partner documentation /
// sandbox:
//   - Credential names: BASE_URL, CLIENT_ID, CLIENT_SECRET, API_KEY,
//     MERCHANT_ID (and WEBHOOK_SECRET if webhooks are signed).
//   - Auth: OAuth client_credentials at POST {BASE_URL}/token (assumed) vs
//     API-key header (assumed 'x-api-key') — both endpoint and header names
//     are UNVERIFIED.
//   - Endpoints: POST /api/payment/init, GET /api/payment/status/{id},
//     POST /api/payment/refund — all UNVERIFIED guesses at the Velocity
//     surface.
//   - Request/response field names (redirect_url / payment_url,
//     transaction_id, status) and the status vocabulary
//     (success/failed/pending/cancelled...) are UNVERIFIED.
//   - Amount units: `Number(order.amount)` is sent as-is (major units
//     assumed); confirm whether Velocity expects minor units.
//   - Webhook signature scheme (HMAC-SHA256 over rawBody vs 'x-signature'
//     header is assumed) — UNVERIFIED.
//
// SL NOT APPLICABLE: hosted checkout only; no confirmed raw-card S2S API, so
// no seamless variant is provided.
// ============================================================================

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

// UNVERIFIED status vocabulary — confirm against Velocity docs at go-live.
const CELLPOINT_SUCCESS_STATUSES = ['success', 'succeeded', 'captured', 'completed', 'paid', 'authorized'];
const CELLPOINT_FAILURE_STATUSES = ['failed', 'declined', 'error', 'cancelled', 'canceled', 'expired', 'rejected'];

/**
 * Builds the partial failure input for a failed CellPoint payload (status
 * response or webhook body). CellPoint error codes are proprietary (not ISO
 * 8583), so an explicit message is always passed. Cancellation on the hosted
 * page maps to USER; API auth / request-validation rejections map to OUR_END;
 * everything else (failed/declined/...) is an ACQUIRER decline.
 * @param {object} payload - CellPoint response/webhook payload ({ status, result, error_code, code, error_message, message, reason })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyCellpointFailure(payload = {}) {
	const status = String(payload.status || payload.result || '').toLowerCase();
	const code = payload.error_code || payload.code || payload.status || payload.result || null;
	const acquirerText = payload.error_message || payload.message || payload.reason || payload.description || null;
	const text = `${status} ${code || ''} ${acquirerText || ''}`.toLowerCase();
	let source;
	let fallbackMessage;
	if (status.includes('cancel')) {
		source = FAILURE_SOURCES.USER;
		fallbackMessage = 'Payment cancelled by customer on CellPoint hosted page';
	} else if (/unauthori[sz]ed|invalid[\s_-]?(token|credential|api[\s_-]?key)|validation/.test(text)) {
		source = FAILURE_SOURCES.OUR_END;
		fallbackMessage = 'CellPoint request rejected (auth/validation error)';
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		fallbackMessage = `CellPoint payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message: acquirerText || fallbackMessage,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class CellpointNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.cellpoint, Type.nonseamless);
	}

	/**
	 * Builds auth headers: OAuth client_credentials (CLIENT_ID + CLIENT_SECRET →
	 * Bearer) when configured, otherwise the API_KEY fallback. Both the /token
	 * endpoint and the 'x-api-key' header name are UNVERIFIED — confirm at
	 * go-live. Never log CLIENT_SECRET or API_KEY.
	 */
	async _getAuthHeaders(reqId, order, credential) {
		const baseUrl = this._baseUrl(credential);
		if (credential.CLIENT_ID && credential.CLIENT_SECRET) {
			const response = await axios.post(
				`${baseUrl}/token`,
				{
					grant_type: 'client_credentials',
					client_id: credential.CLIENT_ID,
					client_secret: credential.CLIENT_SECRET,
				},
				{
					headers: { 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.cellpoint, type: Type.nonseamless, steps: Steps.generateToken },
				}
			);
			const token = response.data?.access_token || response.data?.token;
			if (!token) {
				throw new Error('CellPoint token response missing access_token');
			}
			return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
		}
		return { 'x-api-key': credential.API_KEY, 'Content-Type': 'application/json' };
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const hasOauthCreds = !!(credential.CLIENT_ID && credential.CLIENT_SECRET);
		const hasApiKey = !!credential.API_KEY;
		if (!credential.BASE_URL || (!hasOauthCreds && !hasApiKey)) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required CellPoint credentials');
			return this._createErrorResponse('CellPoint configuration error');
		}

		try {
			const baseUrl = this._baseUrl(credential);
			const headers = await this._getAuthHeaders(reqId, order, credential);
			const billing = order.billing_details || {};
			const payload = {
				merchant_id: credential.MERCHANT_ID,
				order_id: order.trans_id,
				// Amount sent in major units as-is — UNVERIFIED, confirm at go-live.
				amount: Number(order.amount),
				currency: (order.curr_code || '').toUpperCase(),
				return_url: `${appUrl}/core/payment/response/${order._id}`,
				callback_url: `${appUrl}/core/acquirer_webhook/cellpoint`,
				customer: {
					name: billing.name || `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim(),
					email: billing.email || order.customer_email || '',
					phone: billing.phone || order.customer_mobile || '',
				},
			};

			const response = await axios.post(`${baseUrl}/api/payment/init`, payload, {
				headers,
				metadata: { reqId, order, name: AcqName.cellpoint, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const redirectUrl = resp.redirect_url || resp.payment_url;
			if (redirectUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.transaction_id || order.trans_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: redirectUrl,
						form_fields: { transaction_id: resp.transaction_id || order.trans_id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.cellpoint}_${Type.nonseamless}`,
				};
			}

			const message = resp.error_message || resp.message || 'CellPoint payment initialisation failed';
			await this._persistCreateOrderFailure(order, resp.error_code || resp.code || 'CREATE_ORDER_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError =
				errBody?.error_message || errBody?.message || e.message || 'CellPoint transaction creation failed';
			console.error('Error in createOrder cellpoint_nonseamless', apiError);
			let source;
			if (e.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			await this._persistCreateOrderFailure(
				order,
				errBody?.error_code || errBody?.code || 'CREATE_ORDER_EXCEPTION',
				apiError,
				{
					source,
				}
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const paymentRef = order.temp_order_id || order.callbackdata?.transaction_id;
			if (!paymentRef) {
				return this._statusFailure('FAILED', 'No CellPoint transaction reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No CellPoint transaction reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const baseUrl = this._baseUrl(credential);
			const headers = await this._getAuthHeaders(reqId, order, credential);
			const response = await axios.get(`${baseUrl}/api/payment/status/${paymentRef}`, {
				headers,
				metadata: { reqId, order, name: AcqName.cellpoint, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			const status = String(resp.status || resp.result || '').toLowerCase();
			const isSuccess = CELLPOINT_SUCCESS_STATUSES.includes(status);
			const isFailure = CELLPOINT_FAILURE_STATUSES.includes(status);

			if (resp.transaction_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: resp.transaction_id });
			}

			// Failure fields only for explicit terminal failures — pending emits
			// neither, so the generic layer's clear-on-success keeps working.
			let failureDetails = {};
			if (isFailure) {
				failureDetails = toStatusFailureFields(classifyCellpointFailure(resp));
			}

			return {
				success: isSuccess,
				data: {
					status_code: resp.status || resp.result || 'PENDING',
					payment_ref: resp.order_id || order.trans_id,
					payment_id: resp.transaction_id || paymentRef,
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('CellPoint statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'CellPoint status check failed',
				step: FAILURE_STEPS.STATUS_CHECK,
			});
		}
	}

	/**
	 * Best-effort refund via POST /api/payment/refund — endpoint, payload and
	 * response shape are UNVERIFIED (partner-gated docs); confirm at go-live.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const paymentRef = order.acquirer_transaction_id || order.temp_order_id;
			if (!paymentRef) {
				throw new Error('Missing CellPoint transaction reference for refund');
			}

			const baseUrl = this._baseUrl(credential);
			const headers = await this._getAuthHeaders(reqId, order, credential);
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.cellpoint, Type.nonseamless);
			const payload = {
				merchant_id: credential.MERCHANT_ID,
				transaction_id: paymentRef,
				amount: convertedAmount,
				currency: (order.curr_code || '').toUpperCase(),
				reference: `refund_${order.trans_id}`,
			};

			const response = await axios.post(`${baseUrl}/api/payment/refund`, payload, {
				headers,
				metadata: { reqId, order, name: AcqName.cellpoint, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const status = String(resp.status || resp.result || '').toLowerCase();
			if (CELLPOINT_FAILURE_STATUSES.includes(status)) {
				return {
					success: false,
					message: resp.error_message || resp.message || 'CellPoint refund failed',
					raw_response: resp,
				};
			}
			return {
				success: true,
				status_code: resp.status || resp.result || 'received',
				payment_ref: resp.refund_id || resp.transaction_id || '',
				payment_id: paymentRef,
				raw_response: resp,
			};
		} catch (err) {
			console.error('CellPoint refund error:', err.response?.data?.message || err.message);
			return {
				success: false,
				message: err.response?.data?.error_message || err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Verifies a CellPoint webhook (assumed HMAC-SHA256 of the raw body keyed by
	 * WEBHOOK_SECRET, compared against the 'x-signature' header — UNVERIFIED)
	 * and classifies terminal failures.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { WEBHOOK_SECRET } = credential || {};
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const signature = headers['x-signature'] || webhookData?.signature || '';

			let verified = false;
			if (WEBHOOK_SECRET && signature) {
				const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const payload = body.data || body;
			const status = String(payload.status || payload.result || '').toLowerCase();
			const isSuccess = CELLPOINT_SUCCESS_STATUSES.includes(status);
			const isFailure = CELLPOINT_FAILURE_STATUSES.includes(status);

			let failureDetails = {};
			if (verified && isFailure) {
				const failureInput = classifyCellpointFailure(payload);
				failureDetails = toStatusFailureFields({ ...failureInput, step: FAILURE_STEPS.WEBHOOK });
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: payload.status || payload.result || '',
					payment_ref: payload.order_id || '',
					payment_id: payload.transaction_id || '',
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('CellPoint webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_baseUrl(credential) {
		return String(credential.BASE_URL || '').replace(/\/$/, '');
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
			console.error('Failed to persist CellPoint createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { CellpointNonSeamlessClient };
