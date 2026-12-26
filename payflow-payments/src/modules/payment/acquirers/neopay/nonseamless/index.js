// src/modules/payment/acquirers/neopay/nonseamless/index.js
//
// NEOPAY (by Mashreq, UAE) non-seamless / hosted integration. PayFlow creates a
// hosted payment session and redirects the shopper to NEOPAY's hosted payment
// page; the result returns via the session's returnUrl and the webhook.
//
// NB: Built against the public NEOPAY (Mashreq, UAE) API documentation.
// Endpoints, credential field names, the auth scheme (Bearer API key vs. OAuth
// client-credentials via TOKEN_URL) and the webhook payload MUST be verified
// against the live merchant configuration before go-live. NEOPAY response codes
// are proprietary (not ISO 8583), so an explicit failure message is always
// passed to the classifier.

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

const BASE_URL = 'https://api-uat.neopay.ae/v1';
const SESSIONS_URL = `${BASE_URL}/sessions`;

// Terminal failure statuses.
const FAILURE_STATES = ['DECLINED', 'FAILED', 'EXPIRED', 'CANCELLED'];
// Statuses that mean the payment succeeded.
const SUCCESS_STATES = ['CAPTURED', 'AUTHORIZED', 'SUCCESS'];

/**
 * Builds the partial failure input (source/code/message/step) from a NEOPAY
 * session-status response or webhook item. NEOPAY response codes are proprietary
 * (not ISO 8583), so an explicit message is always passed.
 *   - CANCELLED / EXPIRED -> customer abandoned / never completed (USER)
 *   - everything else      -> genuine issuer/acquirer decline (ACQUIRER)
 * A failure referencing 3D Secure ("3D"/"authenticat" in the reason) maps to '3DS'.
 * @param {object} data - NEOPAY notification/status fields ({ status, responseCode, responseMessage, reason })
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyNeopayFailure(data, defaultStep) {
	const d = data || {};
	const status = d.status || null;
	const reason = d.responseMessage || d.message || d.reason || null;
	const code = d.responseCode || d.code || null;

	let source = FAILURE_SOURCES.ACQUIRER;
	if (status === 'CANCELLED' || status === 'EXPIRED') {
		source = FAILURE_SOURCES.USER;
	}

	const is3dsFailure =
		/3-?d|authenticat/i.test(String(reason || '')) || /3-?d|authenticat/i.test(String(d.errorType || ''));

	return {
		source,
		code: code || status || null,
		message: reason || `NEOPAY payment ${status || 'failed'}`,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class NeopayNonSeamlessClient extends IAcquirerClient {
	/**
	 * Create a NEOPAY hosted payment session and redirect the shopper to it. The
	 * result returns via the returnUrl and the webhook.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const sessionRequest = {
				merchantId: credential.MERCHANT_ID,
				reference: order.trans_id,
				amount: Math.round(Number(order.amount) * 100),
				currency: order.curr_code.toUpperCase(),
				returnUrl: `${appUrl}/core/payment/response/${order._id}`,
				customerEmail: order.customer_email,
				description: order.desc || `Order ${order.trans_id}`,
			};
			if (order.customer_country) {
				sessionRequest.countryCode = order.customer_country;
			}

			const resp = await this.createSession(sessionRequest, credential, order.trans_id);

			const hostedUrl = resp.paymentUrl || resp.redirectUrl;
			if (hostedUrl) {
				await Order.updateOne(
					{ _id: order._id },
					{ temp_order_id: resp.sessionId || resp.id }
				);

				return {
					success: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						action_url: hostedUrl,
					},
					action_url: hostedUrl,
				};
			}

			// NEOPAY answered without a hosted url and without throwing — persist
			// failure classification (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: 'CREATE_ORDER_FAILED',
							message: 'NEOPAY payment session creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: resp ? { id: resp.sessionId || resp.id || null, status: resp.status || null } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist NEOPAY createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: 'NEOPAY payment session creation failed' },
			};
		} catch (e) {
			console.error('NeopayNonSeamlessClient createOrder error:', e.response?.data || e.message);
			const neoErr = e.response?.data;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: neoErr?.code || neoErr?.responseCode || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message:
								neoErr?.message || neoErr?.responseMessage || e.message || 'NEOPAY payment session creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: neoErr ? { status: neoErr.status || null, code: neoErr.code || neoErr.responseCode || null } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist NEOPAY createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message:
						e.response?.data?.message ||
						e.response?.data?.responseMessage ||
						e.message ||
						'NEOPAY payment session creation failed',
				},
			};
		}
	}

	/** Query a hosted session's status via GET {STATUS_URL}/{sessionId}. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const base = credential.STATUS_URL || credential.ORDER_URL || SESSIONS_URL;
			const url = `${base.replace(/\/$/, '')}/${order.temp_order_id}`;

			const resp = await axios.get(url, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.neopay, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const s = resp.data;

			// Terminal failure statuses produce failure_* fields; accepted / pending
			// states never do — the generic layer clears failure_reason on success.
			let failureDetails = {};
			if (FAILURE_STATES.includes(s.status)) {
				failureDetails = toStatusFailureFields(classifyNeopayFailure(s, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: true,
				data: {
					status_code: s.status,
					payment_ref: s.reference || order.trans_id,
					payment_id: s.transactionId || s.sessionId || order.temp_order_id,
					raw_response: s,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('NeopayNonSeamlessClient statusCheck error:', err.response?.data || err.message);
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
	 * Refund a completed payment via POST {REFUND_URL} or {ORDER_URL}/{id}/refunds.
	 * The payment `transactionId` arrives on the webhook and is stored on
	 * `order.acquirer_transaction_id` — the hosted session id cannot be refunded.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const transactionId = order.acquirer_transaction_id;
			if (!transactionId) {
				throw new Error('Missing transactionId for refund (not yet received via webhook)');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.neopay, Type.nonseamless);
			const base = credential.ORDER_URL || `${BASE_URL}/payments`;
			const url = credential.REFUND_URL || `${base.replace(/\/$/, '')}/${transactionId}/refunds`;
			const payload = {
				merchantId: credential.MERCHANT_ID,
				transactionId,
				amount: convertedAmount,
				currency: order.curr_code.toUpperCase(),
				reference: `refund_${order.trans_id}`,
			};

			const resp = await axios.post(url, payload, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.neopay, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: resp.data.status,
				refundid: resp.data.refundId || resp.data.transactionId,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('NeopayNonSeamlessClient refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/** Process an inbound NEOPAY webhook notification into the normalized shape. */
	async webhook(webhookData) {
		try {
			const body = webhookData?.body || webhookData || {};
			const item = body.data || body;
			const success = SUCCESS_STATES.includes(item.status);

			let failureDetails = {};
			if (!success) {
				failureDetails = toStatusFailureFields(classifyNeopayFailure(item, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: true,
				data: {
					status_code: success ? item.status : 'FAILED',
					payment_id: item.transactionId,
					payment_ref: item.reference,
					event_type: item.eventType || item.status,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('NeopayNonSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/** Create a hosted payment session (Bearer auth, JSON, idempotent). */
	async createSession(data, credential, idempotencyKey) {
		const url = credential.ORDER_URL || SESSIONS_URL;
		const bearer = credential.TOKEN_URL ? await this.getAccessToken(credential) : credential.API_KEY;
		const resp = await axios.post(url, data, {
			headers: {
				Authorization: `Bearer ${bearer}`,
				'Content-Type': 'application/json',
				'Idempotency-Key': idempotencyKey,
			},
			metadata: { name: AcqName.neopay, type: Type.nonseamless, steps: Steps.createOrder },
		});
		return resp.data;
	}

	/**
	 * Optional OAuth client-credentials token exchange. Only used when
	 * `credential.TOKEN_URL` is configured; otherwise the API key is used as the
	 * bearer directly. Verify the grant shape against live merchant config.
	 */
	async getAccessToken(credential) {
		const resp = await axios.post(
			credential.TOKEN_URL,
			{ grant_type: 'client_credentials', clientId: credential.MERCHANT_ID, clientSecret: credential.SECRET_KEY },
			{ metadata: { name: AcqName.neopay, type: Type.nonseamless, steps: Steps.generateToken } }
		);
		return resp.data.access_token || resp.data.accessToken;
	}

	/** Standard NEOPAY auth headers (Bearer API key + JSON). */
	authHeaders(credential) {
		return {
			Authorization: `Bearer ${credential.API_KEY}`,
			'Content-Type': 'application/json',
		};
	}
}

module.exports = { NeopayNonSeamlessClient };
