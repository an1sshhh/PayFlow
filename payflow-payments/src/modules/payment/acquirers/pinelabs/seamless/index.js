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

// Pine Labs (Plural) seamless (raw-card S2S) client.
//
// Card data is collected on the PayFlow host page and sent server-to-server to
// Plural's Create Payment API; PayFlow drives the 3DS/OTP challenge redirect.
// Plural's custom-checkout (S2S) flow requires the MERCHANT to hold a PCI DSS
// compliance certificate — confirm the merchant's PCI AOC covers this before
// enabling. Flow: OAuth2 token → create order (`/api/pay/v1/orders`) → create
// payment with card details (`/api/pay/v1/orders/{order_id}/payments`) →
// challenge redirect (3DS/OTP) or terminal status. Amounts in MINOR units
// (paise).
//
// TODO(go-live) — Plural's API reference is NOT fully public; verify ALL of
// the following against the merchant's Pine Labs integration pack:
// - BASE_URL: docs show prod `https://api.pluralpay.in` and UAT
//   `https://pluraluat.v2.pinepg.in`; legacy generation used
//   `https://api.pluralonline.com`. `credential.BASE_URL` overrides.
// - Create-order body field names and the create-payment body — the
//   `payments[].payment_option.card_details` structure (card_number / cvv /
//   expiry_month / expiry_year / name) is assumed from partial public docs.
// - The 3DS/OTP challenge mechanism: a `challenge_url` / `redirect_url` in
//   the create-payment response is assumed; Plural also documents native OTP
//   endpoints (`/api/pay/v1/otp/generate|submit`) which are NOT implemented.
// - Terminal status values (PROCESSED / COMPLETED vs FAILED / CANCELLED),
//   refund path `/api/pay/v1/refunds/{order_id}`, and the webhook signature
//   header + algorithm.

const DEFAULT_BASE_URL = 'https://pluraluat.v2.pinepg.in';

// Plural order/payment statuses (verify at go-live).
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

/** Parse "MM/YY" or "MM/YYYY" into { exp_month, exp_year } (4-digit year). */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let exp_year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		exp_year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		exp_year = parseInt(yearStr, 10);
	}
	return { exp_month: parseInt(month, 10), exp_year };
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Plural order/payment payload. Plural error codes are proprietary (not
 * ISO 8583), so an explicit message is always passed. CANCELLED maps to USER;
 * FAILED (and anything else terminal) maps to ACQUIRER. Step is '3DS' when the
 * failure text is authentication/OTP-related, otherwise the supplied default.
 * @param {object} payload - Plural order/payment/webhook payload ({ status, error_code, error_message, payments })
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPinelabsFailure(payload = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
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
		message = acquirerText || 'Payment cancelled by customer';
	}
	let step = defaultStep;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	}
	return { source, code, message, step };
}

class PinelabsSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.pinelabs, Type.seamless);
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
				metadata: { reqId, order, name: AcqName.pinelabs, type: Type.seamless, steps: steps || Steps.generateToken },
			}
		);
		return response.data?.access_token || response.data?.token;
	}

	/**
	 * Create a Plural order + submit the card payment server-to-server
	 * (direct/seamless). Only CARD is supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `Pine Labs seamless supports CARD only, got ${pt}` },
				};
			}

			const { CLIENT_ID, CLIENT_SECRET } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			if (!CLIENT_ID || !CLIENT_SECRET) {
				await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Pine Labs credentials');
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: 'Pine Labs configuration error' },
				};
			}

			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Pine Labs authentication failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: 'Payment processing error' },
				};
			}
			const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

			// 1) Create the order (amounts in MINOR units / paise).
			const orderPayload = {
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
			const orderResponse = await axios.post(`${baseUrl}/api/pay/v1/orders`, orderPayload, {
				headers: authHeaders,
				metadata: { reqId, order, name: AcqName.pinelabs, type: Type.seamless, steps: Steps.createOrder },
			});
			const orderBody = orderResponse.data || {};
			const created = orderBody.data && typeof orderBody.data === 'object' ? orderBody.data : orderBody;
			const orderId = created.order_id || created.id;
			if (!orderId) {
				const message = created.error_message || created.message || 'Pine Labs order creation failed';
				await this._persistCreateOrderFailure(order, created.error_code || 'CREATE_ORDER_FAILED', message, {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: 'Payment processing error' },
				};
			}

			await Order.updateOne({ _id: order._id }, { temp_order_id: orderId });

			// 2) Submit the card payment S2S. Card data is never logged
			// (axiosLogger masks; do not add any console output of this payload).
			const cd = order.payment_method_details.card_details;
			const { exp_month, exp_year } = parseExpiry(cd.exp_date);
			const paymentPayload = {
				payments: [
					{
						merchant_payment_reference: `${order.trans_id}_PY_${Date.now()}`,
						payment_amount: {
							value: Math.round(Number(order.amount) * 100),
							currency: (order.curr_code || '').toUpperCase(),
						},
						payment_method: 'CARD',
						payment_option: {
							card_details: {
								name: `${order.customer_first_name} ${order.customer_last_name}`,
								card_number: cd.card_number,
								cvv: cd.card_cvv,
								expiry_month: String(exp_month).padStart(2, '0'),
								expiry_year: String(exp_year),
							},
						},
					},
				],
			};
			const paymentResponse = await axios.post(`${baseUrl}/api/pay/v1/orders/${orderId}/payments`, paymentPayload, {
				headers: authHeaders,
				metadata: { reqId, order, name: AcqName.pinelabs, type: Type.seamless, steps: Steps.payOrder },
			});
			const paymentBody = paymentResponse.data || {};
			const payment = paymentBody.data && typeof paymentBody.data === 'object' ? paymentBody.data : paymentBody;
			const status = String(payment.status || payment.order_status || '').toUpperCase();

			// 3DS / OTP challenge required -> redirect the customer.
			const challengeUrl = payment.challenge_url || payment.redirect_url || payment.acs_url;
			if (challengeUrl) {
				return {
					status: true,
					success: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: challengeUrl,
				};
			}

			// Terminal-ish states: hand control back to our own response handler
			// to reconcile status.
			if (PINELABS_SUCCESS_STATUSES.includes(status) || status === 'PENDING' || status === 'AUTHORIZED') {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline — persist acquirer-wise failure classification
			// (additive; status flow unchanged).
			const failureInput = classifyPinelabsFailure(payment, FAILURE_STEPS.CREATE_ORDER);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								order_id: orderId || null,
								status: status || null,
								error_code: payment.error_code || null,
								error_message: payment.error_message || payment.message || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Pinelabs createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: `Pine Labs payment failed (status: ${status || 'FAILED'})` },
			};
		} catch (e) {
			const errBody = e.response?.data;
			const apiError =
				errBody?.error_message || errBody?.message || errBody?.error_detail || e.message || 'Pine Labs payment failed';
			console.error('PinelabsSeamlessClient createOrder error:', apiError);
			let raw = null;
			if (errBody) {
				raw = {
					error_code: errBody.error_code || errBody.code || null,
					error_message: errBody.error_message || errBody.message || null,
				};
			}
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
							code: errBody?.error_code || errBody?.code || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: apiError,
							step: FAILURE_STEPS.CREATE_ORDER,
							raw,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Pinelabs createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: apiError },
			};
		}
	}

	/** Query the Plural order's status. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, order, credential, Steps.statusCheck);

			const response = await axios.get(`${baseUrl}/api/pay/v1/orders/${order.temp_order_id}`, {
				headers: { Authorization: `Bearer ${token}` },
				metadata: { reqId, order, name: AcqName.pinelabs, type: Type.seamless, steps: Steps.statusCheck },
			});

			const body = response.data || {};
			const pineOrder = body.data && typeof body.data === 'object' ? body.data : body;
			const status = String(pineOrder.status || pineOrder.order_status || '').toUpperCase();
			const payments = Array.isArray(pineOrder.payments) ? pineOrder.payments : [];
			const payment = payments[payments.length - 1] || {};

			// Only terminal failures emit failure_* fields — pending states must
			// not; the generic layer clears failure_reason on terminal success.
			let failureDetails = {};
			if (PINELABS_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyPinelabsFailure(pineOrder, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: true,
				data: {
					status_code: status,
					payment_ref: pineOrder.merchant_order_reference || order.trans_id,
					payment_id: payment.id || payment.payment_id || pineOrder.order_id || order.temp_order_id,
					raw_response: pineOrder,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('PinelabsSeamlessClient statusCheck error:', err.response?.data?.message || err.message);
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

	/** Refund a processed Plural order (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const orderId = order.temp_order_id;
			if (!orderId) {
				return { success: false, message: 'Missing Pine Labs order id for refund' };
			}

			const token = await this.generateToken(reqId, order, credential, Steps.refundOrder);
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.pinelabs, Type.seamless);
			// Plural expects MINOR units (paise). The refund service already passes
			// the amount in minor units (same unit as order.amount), and
			// convertRefundAmount maps PINELABS_SL to a raw passthrough — so the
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
				metadata: { reqId, order, name: AcqName.pinelabs, type: Type.seamless, steps: Steps.refundOrder },
			});

			const body = response.data || {};
			const refundResult = body.data && typeof body.data === 'object' ? body.data : body;
			// Refund response carries the refund's own order_id (plus parent_order_id
			// for the original order being refunded) and echoes merchant_order_reference.
			// Pine Labs refund lifecycle: CREATED → PENDING → PROCESSED (terminal
			// success) | FAILED. Normalize terminal success to REFUNDED so the refund
			// service marks the order refunded and increments refunded_amount — a raw
			// PROCESSED would otherwise fall through to REFUND_PENDING.
			const refundStatus = String(refundResult.status || '').toUpperCase();
			const statusCode = ['PROCESSED', 'COMPLETED', 'SUCCESS'].includes(refundStatus) ? 'REFUNDED' : refundStatus;
			return {
				success: true,
				status_code: statusCode || 'PENDING',
				refundid: refundResult.order_id || refundResult.refund_id || refundResult.id || null,
				raw_response: refundResult,
			};
		} catch (err) {
			console.error('PinelabsSeamlessClient refund error:', err.response?.data?.message || err.message);
			return {
				success: false,
				message: err.response?.data?.error_message || err.response?.data?.message || err.message,
				error_code: err.response?.status,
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
			const metadata = { reqId, order, name: AcqName.pinelabs, type: Type.seamless, steps: Steps.fetchRefunds };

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
			console.error('PinelabsSeamlessClient refundStatus error:', err.response?.data?.message || err.message);
			return {
				success: false,
				status_code: 'ERROR',
				message: err.response?.data?.error_message || err.response?.data?.message || err.message,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Process an inbound Plural webhook into the normalized shape. Verifies the
	 * HMAC-SHA256 signature over the raw body when a WEBHOOK_SECRET is
	 * configured. TODO(go-live): confirm the exact header name and signing
	 * recipe with Pine Labs.
	 */
	async webhook(webhookData) {
		try {
			const { headers = {}, rawBody = '', body = {}, credential = {} } = webhookData || {};
			const { WEBHOOK_SECRET } = credential;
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
				failureDetails = toStatusFailureFields(classifyPinelabsFailure(event, FAILURE_STEPS.WEBHOOK));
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
		} catch (err) {
			console.error('PinelabsSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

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

module.exports = { PinelabsSeamlessClient };
