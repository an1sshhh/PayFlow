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

// Pine Labs (Plural) hosted-checkout non-seamless client.
//
// Flow: OAuth2 client-credentials token (`/api/auth/v1/token`) → create a
// hosted-checkout order (`/api/checkout/v1/orders`) → REDIRECT the customer to
// the Plural-hosted checkout page via the returned redirect URL. Plural calls
// back to our response URL; statusCheck reads the order status. Amounts are in
// MINOR units (paise for INR).
//
// TODO(go-live) — Plural's API reference is NOT fully public; verify ALL of
// the following against the merchant's Pine Labs integration pack:
// - BASE_URL: docs show prod `https://api.pluralpay.in` and UAT
//   `https://pluraluat.v2.pinepg.in`; the legacy generation used
//   `https://api.pluralonline.com` / `https://api-uat.pluralonline.com`.
//   `credential.BASE_URL` overrides the default either way.
// - Token endpoint `/api/auth/v1/token` body ({ client_id, client_secret,
//   grant_type: 'client_credentials' }) and the `access_token` response field.
// - Create-order path `/api/checkout/v1/orders`, the exact request field names
//   (merchant_order_reference / order_amount{value,currency} / callback_url /
//   purchase_details.customer), and the redirect mechanism — we accept
//   `redirect_url` / `checkout_url` / `payment_link`; if Plural instead
//   returns a token that must be POSTed to the hosted page, switch to a
//   POST_FORM render (see ccavenue/nonseamless).
// - Status enquiry path (`/api/pay/v1/orders/{order_id}` per current docs;
//   older spec used `/api/checkout/v1/orders/{order_id}`) and the terminal
//   status values (PROCESSED / COMPLETED vs FAILED / CANCELLED).
// - Refund path `/api/pay/v1/refunds/{order_id}` and its body field names.
// - Webhook signature header + algorithm (HMAC-SHA256 over the raw body is
//   assumed; `WEBHOOK_SECRET` credential).

const DEFAULT_BASE_URL = 'https://pluraluat.v2.pinepg.in';

// Plural order statuses (verify at go-live).
const PINELABS_SUCCESS_STATUSES = ['PROCESSED', 'COMPLETED', 'CAPTURED'];
const PINELABS_FAILURE_STATUSES = ['FAILED', 'CANCELLED', 'EXPIRED'];

/**
 * Maps a Plural refund status to the internal refund status code.
 * Plural refund lifecycle: CREATED → PENDING → PROCESSED (terminal success)
 * | FAILED. Any non-terminal state is treated as REFUND_PENDING so the refund
 * service keeps the order open until the acquirer settles it.
 * @param {string} status - raw Plural refund status
 * @returns {'REFUNDED'|'REFUND_FAILED'|'REFUND_PENDING'}
 */
function mapPinelabsRefundStatus(status) {
	const s = String(status || '').toUpperCase();
	if (['PROCESSED', 'COMPLETED', 'SUCCESS'].includes(s)) {
		return 'REFUNDED';
	}
	if (['FAILED', 'CANCELLED', 'EXPIRED', 'DECLINED'].includes(s)) {
		return 'REFUND_FAILED';
	}
	return 'REFUND_PENDING';
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Plural order/payment payload. Plural error codes are proprietary (not
 * ISO 8583), so an explicit message is always passed. CANCELLED maps to USER;
 * FAILED (and anything else terminal) maps to ACQUIRER. Step is '3DS' when the
 * failure text is authentication/OTP-related, otherwise 'AUTHORIZATION'.
 * @param {object} payload - Plural order/webhook payload ({ status, error_code, error_message, payments })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPinelabsFailure(payload = {}) {
	const status = String(payload.status || payload.order_status || '').toUpperCase();
	const payment = Array.isArray(payload.payments) ? payload.payments[payload.payments.length - 1] || {} : {};
	const code =
		payment.error_code || payment.acquirer_error_code || payload.error_code || payload.code || status || null;
	const acquirerText =
		payment.error_message ||
		payment.acquirer_error_message ||
		payload.error_message ||
		payload.message ||
		payload.error_detail ||
		null;
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(String(acquirerText || ''));
	const isUserCancelled = status === 'CANCELLED';
	let source = FAILURE_SOURCES.ACQUIRER;
	let message = acquirerText || `Pine Labs payment failed (${code || 'FAILED'})`;
	if (isUserCancelled) {
		source = FAILURE_SOURCES.USER;
		message = acquirerText || 'Payment cancelled by customer on Pine Labs checkout page';
	}
	let step = FAILURE_STEPS.AUTHORIZATION;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	}
	return { source, code, message, step };
}

class PinelabsNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.pinelabs, Type.nonseamless);
	}

	/**
	 * Authenticates with Plural (OAuth2 client-credentials) and returns a
	 * Bearer access token. Never log the CLIENT_SECRET or the returned token.
	 */
	async generateToken(reqId, order, credential, steps) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const response = await axios.post(
			`${baseUrl}/api/auth/v1/token`,
			{
				client_id: credential.CLIENT_ID,
				client_secret: credential.CLIENT_SECRET,
				grant_type: 'client_credentials',
			},
			{
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.pinelabs, type: Type.nonseamless, steps: steps || Steps.generateToken },
			}
		);
		return response.data?.access_token || response.data?.token;
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { CLIENT_ID, CLIENT_SECRET } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!CLIENT_ID || !CLIENT_SECRET) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Pine Labs credentials');
			return this._createErrorResponse('Pine Labs configuration error');
		}

		try {
			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Pine Labs authentication failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._createErrorResponse('Payment processing error');
			}

			// Amounts are in MINOR units (paise).
			const payload = {
				merchant_order_reference: order.trans_id,
				order_amount: {
					value: Math.round(Number(order.amount) * 100),
					currency: (order.curr_code || '').toUpperCase(),
				},
				callback_url: `${appUrl}/core/payment/response/${order._id}`,
				purchase_details: {
					customer: {
						email_id: order.customer_email || '',
						first_name: order.customer_first_name || '',
						last_name: order.customer_last_name || '',
						mobile_number: order.customer_mobile || '',
					},
				},
			};

			const response = await axios.post(`${baseUrl}/api/checkout/v1/orders`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.pinelabs, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			console.log('Pinelabs createOrder response:', resp);
			const created = resp.data && typeof resp.data === 'object' ? resp.data : resp;
			// TODO(go-live): confirm the hosted-redirect field name — docs are not
			// public; `redirect_url` is assumed, `checkout_url` / `payment_link`
			// are accepted as fallbacks.
			const redirectUrl = created.redirect_url || created.checkout_url || created.payment_link || null;
			const orderId = created.order_id || created.id || null;

			if (orderId && redirectUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: orderId });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: redirectUrl,
						form_fields: { order_id: orderId },
						method: 'GET',
					},
					acquirer_type: `${AcqName.pinelabs}_${Type.nonseamless}`,
				};
			}

			const message = created.error_message || created.message || resp.message || 'Pine Labs order creation failed';
			await this._persistCreateOrderFailure(order, created.error_code || resp.code || 'CREATE_ORDER_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError =
				errBody?.error_message ||
				errBody?.message ||
				errBody?.error_detail ||
				e.message ||
				'Pine Labs order creation failed';
			console.error('Error in createOrder pinelabs_nonseamless', apiError);
			await this._persistCreateOrderFailure(
				order,
				errBody?.error_code || errBody?.code || 'CREATE_ORDER_EXCEPTION',
				apiError,
				{
					source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				}
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const orderId = order.callbackdata?.order_id || order.temp_order_id;
			if (!orderId) {
				return this._statusFailure('FAILED', 'No Pine Labs order reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Pine Labs order id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const token = await this.generateToken(reqId, order, credential, Steps.statusCheck);
			// TODO(go-live): current docs show `/api/pay/v1/orders/{order_id}`;
			// the legacy spec used `/api/checkout/v1/orders/{order_id}`.
			const response = await axios.get(`${baseUrl}/api/pay/v1/orders/${orderId}`, {
				headers: { Authorization: `Bearer ${token}` },
				metadata: { reqId, order, name: AcqName.pinelabs, type: Type.nonseamless, steps: Steps.statusCheck },
			});
			console.log('Pinelabs statusCheck response:', response.data);
			const body = response.data || {};
			const pineOrder = body.data && typeof body.data === 'object' ? body.data : body;
			const status = String(pineOrder.status || pineOrder.order_status || '').toUpperCase();
			const payments = Array.isArray(pineOrder.payments) ? pineOrder.payments : [];
			const payment = payments[payments.length - 1] || {};
			const paymentId = payment.id || payment.payment_id || pineOrder.order_id || orderId;

			if (paymentId && paymentId !== orderId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: paymentId });
			}

			const isSuccess = PINELABS_SUCCESS_STATUSES.includes(status);
			// Only terminal failures emit failure_* fields — pending states must not.
			let failureDetails = {};
			if (!isSuccess && PINELABS_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyPinelabsFailure(pineOrder));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: status,
					payment_ref: pineOrder.merchant_order_reference || order.trans_id,
					payment_id: paymentId || '',
					raw_response: pineOrder,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Pinelabs statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Pine Labs status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const orderId = order.temp_order_id;
			if (!orderId) {
				return { success: false, message: 'Missing Pine Labs order id for refund' };
			}

			const token = await this.generateToken(reqId, order, credential, Steps.refundOrder);
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.pinelabs, Type.nonseamless);
			// Plural expects MINOR units (paise). The refund service already passes
			// the amount in minor units (same unit as order.amount), and
			// convertRefundAmount maps PINELABS_NSL to a raw passthrough — so the
			// value is sent as-is (no *100 — that would over-refund 100x).
			const refundValue = Math.round(Number(convertedAmount));

			const payload = {
				merchant_order_reference: `${order.trans_id}_RF_${Date.now()}`,
				order_amount: {
					value: refundValue,
					currency: (order.curr_code || '').toUpperCase(),
				},
			};

			const response = await axios.post(`${baseUrl}/api/pay/v1/refunds/${orderId}`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.pinelabs, type: Type.nonseamless, steps: Steps.refundOrder },
			});
			console.log('Pinelabs refund response:', response.data);
			const body = response.data || {};
			const refundResult = body.data && typeof body.data === 'object' ? body.data : body;
			// Refund response carries the refund's own order_id (plus parent_order_id
			// for the original order being refunded) and echoes merchant_order_reference.
			const refundId = refundResult.order_id || refundResult.refund_id || refundResult.id || null;
			// Pine Labs refund lifecycle: CREATED → PENDING → PROCESSED (terminal
			// success) | FAILED. Normalize terminal success to REFUNDED so the refund
			// service marks the order refunded and increments refunded_amount — a raw
			// PROCESSED would otherwise fall through to REFUND_PENDING.
			const refundStatus = String(refundResult.status || '').toUpperCase();
			const statusCode = ['PROCESSED', 'COMPLETED', 'SUCCESS'].includes(refundStatus) ? 'REFUNDED' : refundStatus;
			if (refundId || refundResult.status) {
				return {
					success: true,
					status_code: statusCode || 'PENDING',
					payment_ref: refundResult.merchant_order_reference || payload.merchant_order_reference,
					payment_id: refundId || orderId,
					raw_response: refundResult,
				};
			}
			return { success: false, message: refundResult.message || 'Pine Labs refund failed', raw_response: refundResult };
		} catch (err) {
			console.error('Pinelabs refund error:', err.response?.data?.message || err.message);
			return {
				success: false,
				message: err.response?.data?.error_message || err.response?.data?.message || err.message,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Checks the live status of a Plural refund.
	 *
	 * Plural refunds are asynchronous — `refund()` returns immediately with a
	 * CREATED/PENDING status and the refund moves to PROCESSED (terminal) or
	 * FAILED once the acquiring bank settles it. This method queries the refund
	 * order and maps the raw status to REFUNDED / REFUND_FAILED / REFUND_PENDING.
	 * The stored reference is the merchant_order_reference for NSL refunds and
	 * the Plural refund order_id for SL refunds, so the reference endpoint is
	 * tried first and the order-id endpoint is used as a 404 fallback.
	 *
	 * @param {string} refundReference - RefundModel.acq_refund_id value
	 * @returns {{ success, status_code, payment_ref, payment_id, raw_response }}
	 */
	async refundStatus(reqId, order, credential, refundReference) {
		try {
			if (!refundReference) {
				return { success: false, status_code: 'ERROR', message: 'Missing refund reference for status check' };
			}
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, order, credential, Steps.fetchRefunds);
			const headers = { Authorization: `Bearer ${token}` };
			const metadata = { reqId, order, name: AcqName.pinelabs, type: Type.nonseamless, steps: Steps.fetchRefunds };

			let response;
			try {
				response = await axios.get(`${baseUrl}/api/pay/v1/orders/reference/${encodeURIComponent(refundReference)}`, {
					headers,
					metadata,
				});
			} catch (refErr) {
				if (refErr.response?.status !== 404) {
					throw refErr;
				}
				response = await axios.get(`${baseUrl}/api/pay/v1/orders/${encodeURIComponent(refundReference)}`, {
					headers,
					metadata,
				});
			}

			const body = response.data || {};
			const refundResult = body.data && typeof body.data === 'object' ? body.data : body;
			const statusCode = mapPinelabsRefundStatus(refundResult.status);
			return {
				success: statusCode === 'REFUNDED',
				status_code: statusCode,
				payment_ref: refundResult.merchant_order_reference || refundReference,
				payment_id: refundResult.order_id || refundResult.id || '',
				raw_response: refundResult,
			};
		} catch (err) {
			console.error('Pinelabs refundStatus error:', err.response?.data?.message || err.message);
			return {
				success: false,
				status_code: 'ERROR',
				message: err.response?.data?.error_message || err.response?.data?.message || err.message,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Verifies a Plural webhook: HMAC-SHA256 over the raw body keyed by the
	 * webhook secret, compared against the signature header. TODO(go-live):
	 * confirm the exact header name and signing recipe with Pine Labs.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { WEBHOOK_SECRET } = credential || {};
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const signature =
				headers['x-plural-signature'] || headers['x-verify'] || headers.signature || webhookData?.signature || '';

			let verified = false;
			if (WEBHOOK_SECRET && signature) {
				const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const event = body.data && typeof body.data === 'object' ? body.data : body;
			const status = String(event.status || event.order_status || '').toUpperCase();
			const isSuccess = PINELABS_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (verified && !isSuccess && PINELABS_FAILURE_STATUSES.includes(status)) {
				const failureInput = classifyPinelabsFailure(event);
				if (failureInput.step !== FAILURE_STEPS.THREE_DS) {
					failureInput.step = FAILURE_STEPS.WEBHOOK;
				}
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: status,
					payment_ref: event.merchant_order_reference,
					payment_id: event.order_id || event.id,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Pinelabs webhook error:', error.message);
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
			console.error('Failed to persist Pinelabs createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PinelabsNonSeamlessClient };
