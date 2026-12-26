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

// SmartPay (Vietnam) wallet non-seamless client.
//
// Flow: createOrder POSTs a signed order to the SmartPay merchant API and
// redirects the customer to the returned `payment_url` (wallet page / QR /
// deeplink). SmartPay redirects back to our response URL and confirms the
// final state via the callback (webhook) URL. Amounts are VND — a zero-decimal
// currency — so every amount sent to SmartPay is a whole-number integer.
//
// ============================================================================
// TODO(go-live) — CRITICAL: this is a BEST-EFFORT SCAFFOLD. The SmartPay
// merchant API is NOT publicly documented; every item below is UNVERIFIED and
// must be confirmed against the merchant onboarding pack before live traffic:
//   * BASE_URL (`https://api.smartpay.vn` is a guess; expect a sandbox host).
//   * Credential names: MERCHANT_ID / API_KEY / SECRET_KEY.
//   * Auth scheme: this client sends BOTH a `Bearer <API_KEY>` header AND an
//     HMAC-SHA256 `signature` field (sorted `key=value` pairs joined with '&',
//     keyed by SECRET_KEY). SmartPay almost certainly requires only one of
//     these, and the exact canonicalisation (sort order, separators, hex vs
//     base64, upper/lower case) is unknown — confirm and remove the other.
//   * Endpoints (`/api/v1/orders`, `/api/v1/orders/status`, `/api/v1/refunds`),
//     request params, response envelope (`{ code: 0, data: {...} }` assumed)
//     and status strings (SUCCESS/FAILED/CANCELLED/... assumed).
//   * Webhook payload fields + signature verification. The generic webhook
//     dispatcher (`handleAcquirerWebHook`) calls `webhook(webhookData)` with
//     NO credential, so signature verification only runs when a credential is
//     supplied — wire credential lookup before go-live.
//   * Refund support: implemented best-effort; SmartPay may not expose a
//     refund API at all (then return REFUND_NOT_SUPPORTED).
// Seamless mode is intentionally not implemented — SmartPay is a wallet
// gateway (no card entry), so SL is not applicable.
// ============================================================================

const DEFAULT_BASE_URL = 'https://api.smartpay.vn';

// Assumed SmartPay terminal status strings (UNVERIFIED — see TODO above).
const SMARTPAY_SUCCESS_STATUSES = ['SUCCESS', 'PAID', 'COMPLETED', 'CAPTURED'];
const SMARTPAY_FAILURE_STATUSES = ['FAILED', 'DECLINED', 'CANCELLED', 'CANCELED', 'USER_CANCELLED', 'EXPIRED'];
const SMARTPAY_USER_CANCEL_STATUSES = ['CANCELLED', 'CANCELED', 'USER_CANCELLED', 'USER_CANCEL', 'EXPIRED'];

/**
 * Builds the partial failure input for a failed SmartPay payload (status
 * response or webhook data). Customer cancellation / expiry of the wallet
 * session maps to USER; signature or request-validation errors map to
 * OUR_END; everything else is an ACQUIRER decline. SmartPay codes are
 * proprietary (not ISO 8583), so an explicit message is always passed.
 * @param {object} payload - SmartPay response/webhook payload ({ status, code, error_code, message, error })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifySmartpayFailure(payload = {}) {
	const status = String(payload.status || payload.result || '').toUpperCase();
	const code = payload.error_code || payload.code || payload.status || null;
	const message = payload.message || payload.error || payload.error_message || null;
	const isOurEnd = /signatur|invalid[_ ]?param|validation|merchant[_ ]?id/i.test(`${code || ''} ${message || ''}`);
	let source = FAILURE_SOURCES.ACQUIRER;
	if (SMARTPAY_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
	} else if (isOurEnd) {
		source = FAILURE_SOURCES.OUR_END;
	}
	let fallbackMessage = `SmartPay payment failed (${code || 'FAILED'})`;
	if (source === FAILURE_SOURCES.USER) {
		fallbackMessage = 'Payment cancelled by customer on SmartPay page';
	}
	return {
		source,
		code,
		message: message || fallbackMessage,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class SmartpayNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.smartpay, Type.nonseamless);
	}

	/**
	 * Creates a SmartPay order and redirects the customer to the returned
	 * wallet `payment_url` (falls back to `deeplink`).
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { MERCHANT_ID, API_KEY, SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!MERCHANT_ID || !API_KEY || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required SmartPay credentials');
			return this._createErrorResponse('SmartPay configuration error');
		}

		const payload = {
			merchant_id: MERCHANT_ID,
			order_id: order.trans_id,
			// VND is zero-decimal — SmartPay expects a whole-number integer amount.
			amount: Math.round(Number(order.amount)),
			currency: 'VND',
			description: order.desc || order.ord_title || order.trans_id,
			redirect_url: `${appUrl}/core/payment/response/${order._id}`,
			callback_url: `${appUrl}/core/acquirer_webhook/smartpay`,
		};
		payload.signature = this._sign(payload, SECRET_KEY);

		try {
			const response = await axios.post(`${baseUrl}/api/v1/orders`, payload, {
				headers: {
					Authorization: `Bearer ${API_KEY}`,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.smartpay, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const data = resp.data || {};
			const redirectUrl = data.payment_url || data.deeplink;

			if (resp.code === 0 && redirectUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: data.order_id || order.trans_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: redirectUrl,
						form_fields: { order_id: data.order_id || order.trans_id, qr_code: data.qr_code || '' },
						method: 'GET',
					},
					acquirer_type: `${AcqName.smartpay}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but did not create a payable order.
			const failure = classifySmartpayFailure(resp);
			await this._persistCreateOrderFailure(
				order,
				failure.code || 'CREATE_ORDER_FAILED',
				failure.message || 'SmartPay order creation failed',
				{ source: failure.source === FAILURE_SOURCES.USER ? FAILURE_SOURCES.ACQUIRER : failure.source }
			);
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.message || errBody?.error || e.message || 'SmartPay order creation failed';
			console.error('Error in createOrder smartpay_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, errBody?.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Fetches the order status from SmartPay by our order id (signed request).
	 * Endpoint, params and status strings are UNVERIFIED — see file header.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { MERCHANT_ID, API_KEY, SECRET_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const orderId = order.temp_order_id || order.trans_id;

			if (!MERCHANT_ID || !API_KEY || !SECRET_KEY) {
				return this._statusFailure('FAILED', 'SmartPay configuration error', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required SmartPay credentials',
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			const payload = { merchant_id: MERCHANT_ID, order_id: orderId };
			payload.signature = this._sign(payload, SECRET_KEY);

			const response = await axios.post(`${baseUrl}/api/v1/orders/status`, payload, {
				headers: {
					Authorization: `Bearer ${API_KEY}`,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.smartpay, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			const data = resp.data || {};
			const paymentStatus = String(data.status || resp.status || '').toUpperCase();
			const paymentId = data.transaction_id || data.payment_id || '';

			if (paymentId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: paymentId });
			}

			const isSuccess = resp.code === 0 && SMARTPAY_SUCCESS_STATUSES.includes(paymentStatus);
			let failureDetails = {};
			if (!isSuccess && SMARTPAY_FAILURE_STATUSES.includes(paymentStatus)) {
				// Terminal acquirer-reported failure (declined/cancelled/expired).
				failureDetails = toStatusFailureFields(classifySmartpayFailure({ ...data, code: resp.code }));
			} else if (!isSuccess && resp.code !== 0) {
				// The status API itself rejected the request.
				failureDetails = toStatusFailureFields({
					...classifySmartpayFailure(resp),
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: paymentStatus || 'PENDING',
					payment_ref: data.order_id || orderId,
					payment_id: paymentId,
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('SmartPay statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'SmartPay status check failed',
				step: FAILURE_STEPS.STATUS_CHECK,
			});
		}
	}

	/**
	 * Handles the SmartPay callback (webhook). Matches the order by the
	 * `order_id` we sent at createOrder (stored as `temp_order_id`).
	 *
	 * Signature verification only runs when a credential with SECRET_KEY is
	 * supplied — the generic dispatcher currently calls `webhook(webhookData)`
	 * without one. TODO(go-live): wire credential lookup so every SmartPay
	 * webhook is verified before it can flip an order status.
	 */
	async webhook(webhookData, credential) {
		try {
			const data = webhookData || {};
			if (!data.order_id) {
				throw new Error('Missing order_id in SmartPay webhook data');
			}

			if (credential?.SECRET_KEY) {
				const receivedSignature = data.signature ? String(data.signature) : '';
				const computedSignature = this._sign(data, credential.SECRET_KEY);
				// timingSafeEqual throws on length mismatch, so length-check first.
				const verified =
					receivedSignature.length === computedSignature.length &&
					crypto.timingSafeEqual(Buffer.from(receivedSignature), Buffer.from(computedSignature));
				if (!verified) {
					return { status: false, message: 'SmartPay webhook signature verification failed', raw_response: data };
				}
			}

			const paymentStatus = String(data.status || data.result || '').toUpperCase();
			let status_code = 'PENDING';
			if (SMARTPAY_SUCCESS_STATUSES.includes(paymentStatus)) {
				status_code = 'CAPTURED';
			} else if (SMARTPAY_FAILURE_STATUSES.includes(paymentStatus)) {
				status_code = 'FAIL';
			}

			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: data.transaction_id || data.payment_id || '',
			};
			if (status_code === 'FAIL') {
				const failureInput = classifySmartpayFailure(data);
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					step: FAILURE_STEPS.WEBHOOK,
					raw: {
						status: data.status || null,
						code: data.error_code || data.code || null,
						message: data.message || data.error || null,
					},
				});
			}

			const order = await Order.findOneAndUpdate({ temp_order_id: data.order_id }, webhookUpdate, { new: true });

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: data.transaction_id || data.payment_id || '',
				req_body: webhookData,
				acqName: `${AcqName.smartpay}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('SmartPay webhook error:', err.message);
			return { status: false, message: err.message, raw_response: webhookData };
		}
	}

	/**
	 * Issues a signed SmartPay refund. Best-effort — SmartPay may not expose a
	 * public refund API; if the onboarding pack confirms it does not, replace
	 * this with a REFUND_NOT_SUPPORTED response. Endpoint/params UNVERIFIED.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { MERCHANT_ID, API_KEY, SECRET_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			if (!MERCHANT_ID || !API_KEY || !SECRET_KEY) {
				return { success: false, status_code: 'REFUND_CONFIG_ERROR', message: 'Missing required SmartPay credentials' };
			}

			const payload = {
				merchant_id: MERCHANT_ID,
				order_id: order.temp_order_id || order.trans_id,
				transaction_id: order.acquirer_transaction_id || '',
				// VND is zero-decimal — send a whole-number integer amount.
				amount: Math.round(Number(convertRefundAmount(refundAmount, AcqName.smartpay, Type.nonseamless))),
			};
			payload.signature = this._sign(payload, SECRET_KEY);

			const response = await axios.post(`${baseUrl}/api/v1/refunds`, payload, {
				headers: {
					Authorization: `Bearer ${API_KEY}`,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.smartpay, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const data = resp.data || {};
			if (resp.code === 0) {
				return {
					success: true,
					status_code: 'REFUND_INITIATED',
					payment_ref: data.refund_id || data.order_id || order.trans_id,
					payment_id: data.transaction_id || order.acquirer_transaction_id || '',
					raw_response: resp,
				};
			}
			return {
				success: false,
				status_code: 'REFUND_FAILED',
				message: resp.message || resp.error || 'SmartPay refund failed',
				raw_response: resp,
			};
		} catch (error) {
			console.error('SmartPay refund error:', error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * HMAC-SHA256 hex signature over the sorted `key=value` pairs joined with
	 * '&' (excluding `signature` and empty values), keyed by SECRET_KEY.
	 * UNVERIFIED canonicalisation — confirm against SmartPay's spec (go-live).
	 */
	_sign(params, secretKey) {
		const signable = Object.keys(params)
			.filter((key) => key !== 'signature' && params[key] !== undefined && params[key] !== null && params[key] !== '')
			.sort()
			.map((key) => `${key}=${params[key]}`)
			.join('&');
		return crypto.createHmac('sha256', secretKey).update(signable).digest('hex');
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
			console.error('Failed to persist SmartPay createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { SmartpayNonSeamlessClient };
