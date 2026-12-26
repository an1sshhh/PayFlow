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

// Atome BNPL seamless (S2S) client (Southeast Asia — Singapore/Malaysia/
// Indonesia/Hong Kong/Thailand/Philippines/Vietnam).
//
// Flow (server-to-server initiate → redirect): 1) create a payment
// (POST /v1/payments) server-to-server → Atome returns a `paymentId` +
// `redirectUrl`; PayFlow hands the `redirectUrl` back to the merchant through the
// seamless response envelope so the customer is sent to the Atome hosted
// checkout. 2) Atome returns the customer to our response URL and
// (asynchronously) posts a webhook. statusCheck reads the payment
// (GET /v1/payments/{paymentId}) to confirm the final status. BNPL has NO raw
// card entry, so "seamless" here means PayFlow initiates the payment S2S and
// drives the redirect rather than POSTing a hosted-page form.
//
// ============================================================================
// TODO(go-live) — Atome's public API documentation is LIMITED. EVERYTHING below
// is a reasonable model built from the BNPL redirect pattern and MUST be
// verified against the live Atome merchant integration guide (and confirmed in
// sandbox) BEFORE this acquirer is enabled in production:
//
//   1. BASE_URL / regions — region base URL differs PER COUNTRY (SG/MY/ID/HK/
//      TH/PH/VN each have their own host). `credential.BASE_URL` MUST be set
//      per merchant/region; DEFAULT_BASE_URL below is only a sandbox SG guess.
//   2. Auth & signature — modelled as `Authorization: Bearer ${API_KEY}` plus
//      `X-Timestamp` and `X-Signature` = HMAC-SHA256(timestamp + body) keyed by
//      SECRET_KEY. Confirm: header names, the EXACT signature base string
//      (ordering, separators, whether the HTTP method/path are included),
//      digest encoding (hex vs base64), and clock-skew tolerance on X-Timestamp.
//   3. createOrder endpoint/shape — POST /v1/payments and the request body
//      (`orderReferenceId`, `totalAmount`, `items[]`, `redirectUrl`,
//      `cancelUrl`) and the response fields (`paymentId`, `redirectUrl`) are
//      assumed. Confirm required fields (buyer/shipping details, item tax, etc.).
//   4. Status vocabulary — success set ['SUCCEEDED','PAID'], pending
//      ['PROCESSING'], failure ['FAILED','CANCELLED','EXPIRED'] are GUESSES.
//      Confirm Atome's real payment status enum and which are terminal.
//   5. statusCheck endpoint — GET /v1/payments/{paymentId} is assumed.
//   6. Refund endpoint — POST /v1/payments/{paymentId}/refunds with
//      `{ refundReferenceId, amount }` is assumed; confirm capture prerequisites
//      and the refund response shape (refund id location).
//   7. Webhook — signature verification header/scheme is assumed; the caller
//      MUST re-confirm via statusCheck before fulfilment (webhook is advisory).
//   8. Money — amounts are sent in MINOR units (cents). Confirm Atome expects
//      minor units for ALL supported currencies (some currencies are zero-
//      decimal) and confirm the currency field name/format.
//   9. Seamless envelope — confirm the seamless response envelope against
//      createSeamlessPayment() and processSeamlessPaymentS2S().
// ============================================================================

// TODO(go-live): region base differs per country — this is a sandbox SG guess.
const DEFAULT_BASE_URL = 'https://api.sandbox.apps.atome.sg';

// Atome payment statuses that count as paid.
const ATOME_SUCCESS_STATUSES = ['SUCCEEDED', 'PAID'];
// Statuses that are still in-flight (treated as not-yet-successful).
const ATOME_PENDING_STATUSES = ['PROCESSING'];
// Statuses that mean the customer abandoned/cancelled on the Atome page.
const ATOME_USER_CANCEL_STATUSES = ['CANCELLED', 'CANCELED', 'ABANDONED', 'EXPIRED'];
// Return-URL markers set on our cancel URL.
const ATOME_CANCEL_RETURN_MARKERS = ['CANCEL', 'CANCELLED', 'ABANDON'];

/**
 * Classifies a non-success Atome payload (payment object, refund error body,
 * or webhook event). Cancellation/abandonment maps to USER, a client-side
 * validation error (HTTP 4xx / validation error code) maps to OUR_END,
 * everything else is an ACQUIRER decline. BNPL has no 3DS step, so the step is
 * AUTHORIZATION.
 * @param {object} payload - Atome response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAtomeFailure(payload = {}) {
	const status = String(payload.status || payload.eventType || '').toUpperCase();
	const httpStatus = Number(payload.httpStatus || payload.statusCode || 0);
	const code = payload.errorCode || payload.code || payload.status || payload.eventType || null;
	const apiMessage = payload.message || payload.errorMessage || null;
	let source;
	let message;
	if (ATOME_USER_CANCEL_STATUSES.includes(status) || /CANCEL|ABANDON|EXPIRE/.test(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Atome page';
	} else if ((httpStatus >= 400 && httpStatus < 500) || status === 'VALIDATION_ERROR') {
		source = FAILURE_SOURCES.OUR_END;
		message = apiMessage || `Atome request validation failed (${code || httpStatus})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = apiMessage || `Atome payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class AtomeSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.atome, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY, SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_KEY || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Atome credentials');
			return this._errorRender('Atome configuration error');
		}

		try {
			const currency = (order.curr_code || '').toUpperCase();
			const amount = this._amountMinor(order.amount);
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const successUrl = `${responseUrl}?atome_status=return`;
			const cancelUrl = `${responseUrl}?atome_status=cancel`;

			const payload = {
				orderReferenceId: order.trans_id,
				totalAmount: { amount, currency },
				items: [
					{
						name: order.ord_title || order.desc || order.trans_id,
						quantity: 1,
						price: { amount, currency },
					},
				],
				redirectUrl: successUrl,
				cancelUrl,
			};

			const bodyString = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}/v1/payments`, payload, {
				headers: { ...this._authHeaders(credential, bodyString), 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.atome, type: Type.seamless, steps: Steps.createOrder },
			});

			const data = response.data || {};
			const paymentId = data.paymentId;
			if (paymentId && data.redirectUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: paymentId });

				// Seamless envelope: hand the Atome redirectUrl back to the merchant
				// (mirrors paypal/seamless — GET redirect, no form body).
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: data.redirectUrl,
				};
			}

			await this._persistCreateOrderFailure(order, 'PAYMENT_CREATE_FAILED', 'Atome payment creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.message || errBody.errorMessage || e.message || 'Atome order creation failed';
			console.error('Error in createOrder atome_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (e.response.status >= 400 && e.response.status < 500) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, errBody.errorCode || 'CREATE_ORDER_EXCEPTION', apiError, {
				source,
			});
			return this._errorRender('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};

			// Customer abandoned on the Atome page — no acquirer call needed.
			if (ATOME_CANCEL_RETURN_MARKERS.includes(String(callback.atome_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Atome page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.atome_status).toUpperCase(),
					message: 'Payment cancelled by customer on Atome page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const paymentId = order.acquirer_transaction_id || callback.paymentId || order.temp_order_id;
			if (!paymentId) {
				return this._statusFailure('FAILED', 'No Atome payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Atome payment id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/v1/payments/${paymentId}`, {
				headers: { ...this._authHeaders(credential, ''), 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.atome, type: Type.seamless, steps: Steps.statusCheck },
			});
			const payment = response.data || {};
			const status = String(payment.status || '').toUpperCase();
			const isSuccess = ATOME_SUCCESS_STATUSES.includes(status);

			if (isSuccess) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: payment.paymentId || paymentId });
			}

			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyAtomeFailure(payment));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: payment.status || (ATOME_PENDING_STATUSES.includes(status) ? 'PROCESSING' : 'FAILED'),
					payment_ref: payment.orderReferenceId || order.trans_id,
					payment_id: payment.paymentId || paymentId,
					raw_response: payment,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Atome statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Atome status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.acquirer_transaction_id;
			if (!paymentId) {
				throw new Error('Unable to resolve Atome payment id for refund');
			}

			const currency = (order.curr_code || '').toUpperCase();
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.atome, Type.seamless);
			const payload = {
				refundReferenceId: `RF-${order.trans_id}-${Date.now()}`,
				amount: { amount: convertedAmount, currency },
			};
			const bodyString = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}/v1/payments/${paymentId}/refunds`, payload, {
				headers: { ...this._authHeaders(credential, bodyString), 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.atome, type: Type.seamless, steps: Steps.refundOrder },
			});

			const data = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: data.refundId || data.refundReferenceId || order.trans_id,
				payment_id: paymentId,
				raw_response: data,
			};
		} catch (err) {
			console.error('Atome refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			return {
				success: false,
				message: errBody.message || errBody.errorMessage || err.message,
				error_code: errBody.errorCode || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Atome async payment notifications. The signature header MUST be
	 * verified before trusting the payload (TODO(go-live): confirm scheme) — and
	 * the caller MUST re-confirm via statusCheck before fulfilment.
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.payment || body;
			const paymentId = payload.paymentId || body.paymentId || query.paymentId || '';
			const eventType = String(body.eventType || query.eventType || payload.eventType || '').toUpperCase();
			const status = String(payload.status || eventType || '').toUpperCase();
			const isSuccess = ATOME_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && status) {
				const failureInput = classifyAtomeFailure({ ...payload, eventType: eventType || undefined });
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.orderReferenceId || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Atome webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Builds the Atome auth headers: a bearer API key plus a per-request
	 * HMAC-SHA256 signature over `${timestamp}${bodyString}` keyed by SECRET_KEY.
	 * SECRET_KEY is never logged. TODO(go-live): confirm the exact signature base
	 * string, header names and digest encoding against the live integration guide.
	 * @param {object} credential - Atome credentials ({ API_KEY, SECRET_KEY })
	 * @param {string} bodyString - The exact request body string that is signed
	 * @returns {{ Authorization: string, 'X-Timestamp': string, 'X-Signature': string }}
	 */
	_authHeaders(credential, bodyString = '') {
		const timestamp = String(Date.now());
		const signature = crypto
			.createHmac('sha256', credential.SECRET_KEY)
			.update(`${timestamp}${bodyString}`)
			.digest('hex');
		return {
			Authorization: `Bearer ${credential.API_KEY}`,
			'X-Timestamp': timestamp,
			'X-Signature': signature,
		};
	}

	/**
	 * Converts a major-unit order amount to Atome minor units (cents).
	 * TODO(go-live): some Atome currencies are zero-decimal — confirm per currency.
	 * @param {number|string} amount - The order amount in major units
	 * @returns {number} The amount in minor units
	 */
	_amountMinor(amount) {
		return Math.round(Number(amount) * 100);
	}

	_errorRender(message) {
		return {
			status: false,
			type: viewTypes.RENDER,
			render_data: { view_name: 'error', message },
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
			console.error('Failed to persist Atome createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { AtomeSeamlessClient };
