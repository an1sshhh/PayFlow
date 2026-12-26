// src/modules/payment/acquirers/neopay/seamless/index.js
//
// NEOPAY (by Mashreq, UAE) seamless / server-to-server card integration.
// Card data is collected on the PayFlow host page and posted directly to NEOPAY's
// payments endpoint; PayFlow drives the 3DS redirect. Only CARD is supported in
// seamless mode.
//
// NB: Built against the public NEOPAY (Mashreq, UAE) API documentation.
// Endpoints, credential field names, the auth scheme (Bearer API key vs. OAuth
// client-credentials via TOKEN_URL), the 3DS redirect flow and the webhook
// payload MUST be verified against the live merchant configuration before
// go-live. NEOPAY response codes are proprietary (not ISO 8583), so an explicit
// failure message is always passed to the classifier.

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
const PAYMENTS_URL = `${BASE_URL}/payments`;

// NEOPAY statuses that mean the payment authorised / captured — hand control
// back to our own response handler for reconciliation.
const SUCCESS_STATES = ['CAPTURED', 'AUTHORIZED', 'SUCCESS'];
// Terminal failure statuses.
const FAILURE_STATES = ['DECLINED', 'FAILED', 'EXPIRED', 'CANCELLED'];

/** Parse "MM/YY" or "MM/YYYY" into { expiryMonth, expiryYear } (4-digit year, both zero-padded strings). */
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
	return { expiryMonth: String(parseInt(month, 10)).padStart(2, '0'), expiryYear: String(year) };
}

/**
 * Builds the partial failure input (source/code/message/step) from a NEOPAY
 * payment response, status response or webhook item. NEOPAY response codes are
 * proprietary (not ISO 8583), so an explicit message is always passed.
 *   - CANCELLED / EXPIRED -> customer abandoned / never completed (USER)
 *   - everything else      -> genuine issuer/acquirer decline (ACQUIRER)
 * A failure referencing 3D Secure ("3D"/"authenticat" in the reason or
 * errorType) maps to step '3DS'.
 * @param {object} data - NEOPAY response ({ status, responseCode, responseMessage }) or webhook fields ({ status, reason })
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

class NeopaySeamlessClient extends IAcquirerClient {
	/**
	 * Create + authorise a NEOPAY payment server-to-server (direct/seamless).
	 * Returns a 3DS redirect when the issuer requires authentication, otherwise
	 * hands control to our own response handler to reconcile the result.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `NEOPAY seamless supports CARD only, got ${pt}` },
				};
			}

			const cd = order.payment_method_details.card_details;
			const { expiryMonth, expiryYear } = parseExpiry(cd.exp_date);

			const paymentRequest = {
				merchantId: credential.MERCHANT_ID,
				reference: order.trans_id,
				amount: Math.round(Number(order.amount) * 100),
				currency: order.curr_code.toUpperCase(),
				card: {
					number: cd.card_number,
					expiryMonth,
					expiryYear,
					cvv: cd.card_cvv,
					holderName: cd.card_holder_name || `${order.customer_first_name} ${order.customer_last_name}`,
				},
				returnUrl: `${appUrl}/core/payment/response/${order._id}`,
				customerEmail: order.customer_email,
			};

			const resp = await this.createPayment(paymentRequest, credential, order.trans_id);

			if (resp.transactionId) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.transactionId });
			}

			// 3DS / additional authentication required -> redirect the shopper. NEOPAY
			// returns a hosted redirect URL (top-level `redirectUrl` or a `redirect`
			// object). The result is finalised on the returnUrl + webhook — wire that
			// in the response handler before go-live.
			const redirect = resp.redirect || {};
			const redirectUrl = resp.redirectUrl || redirect.url;
			if (redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: (redirect.method || 'get').toLowerCase(),
					action_url: redirectUrl,
				};
			}

			// Accepted / captured states: hand control back to our response handler.
			if (SUCCESS_STATES.includes(resp.status)) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous failure (DECLINED / FAILED / etc., or a status with no
			// actionable next step). Persist acquirer-wise failure classification
			// (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...classifyNeopayFailure(resp, FAILURE_STEPS.CREATE_ORDER),
							raw: {
								transactionId: resp.transactionId || null,
								status: resp.status || null,
								responseCode: resp.responseCode || null,
								responseMessage: resp.responseMessage || null,
							},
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
					message: resp.responseMessage || `NEOPAY payment ${resp.status || 'failed'}`,
				},
			};
		} catch (e) {
			console.error('NeopaySeamlessClient createOrder error:', e.response?.data || e.message);
			// A thrown request never reached a genuine issuer decision, so it is
			// classified OUR_END. A NEOPAY error body carries { code/responseCode,
			// message/responseMessage }.
			const neoErr = e.response?.data;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: neoErr?.code || neoErr?.responseCode || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: neoErr?.message || neoErr?.responseMessage || e.message || 'NEOPAY payment failed',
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
						e.response?.data?.message || e.response?.data?.responseMessage || e.message || 'NEOPAY payment failed',
				},
			};
		}
	}

	/** Query a payment's status via GET {STATUS_URL}/{transactionId}. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}

			const base = credential.STATUS_URL || PAYMENTS_URL;
			const url = `${base.replace(/\/$/, '')}/${order.temp_order_id}`;
			const resp = await axios.get(url, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.neopay, type: Type.seamless, steps: Steps.statusCheck },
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
					payment_id: s.transactionId || order.temp_order_id,
					raw_response: s,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('NeopaySeamlessClient statusCheck error:', err.response?.data || err.message);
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

	/** Refund a captured payment (full or partial) via POST {REFUND_URL} or {ORDER_URL}/{id}/refunds. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const transactionId = order.acquirer_transaction_id || order.temp_order_id;
			if (!transactionId) {
				throw new Error('Missing transactionId for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.neopay, Type.seamless);
			const base = credential.ORDER_URL || PAYMENTS_URL;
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
				metadata: { reqId, order, name: AcqName.neopay, type: Type.seamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: resp.data.status,
				refundid: resp.data.refundId || resp.data.transactionId,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('NeopaySeamlessClient refund error:', err.response?.data || err.message);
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

			// Failure classification, gated on unsuccessful notifications only (additive —
			// successful events never produce failure_* fields).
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
			console.error('NeopaySeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/** Create + authorise a payment (Bearer auth, JSON, idempotent). */
	async createPayment(data, credential, idempotencyKey) {
		const url = credential.ORDER_URL || PAYMENTS_URL;
		const bearer = credential.TOKEN_URL ? await this.getAccessToken(credential) : credential.API_KEY;
		const resp = await axios.post(url, data, {
			headers: {
				Authorization: `Bearer ${bearer}`,
				'Content-Type': 'application/json',
				'Idempotency-Key': idempotencyKey,
			},
			metadata: { name: AcqName.neopay, type: Type.seamless, steps: Steps.createOrder },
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
			{ metadata: { name: AcqName.neopay, type: Type.seamless, steps: Steps.generateToken } }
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

module.exports = { NeopaySeamlessClient };
