const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// VTC Pay (Vietnam) hosted-gateway non-seamless client.
//
// Flow: createOrder builds a signed parameter set (website_id, receiver_account,
// reference_number, amount, currency, url_return, url_notify) and redirects the
// customer to the VTC Pay hosted page. VTC Pay redirects back to our response
// URL and notifies our webhook with signed parameters; statusCheck verifies the
// signature on `order.callbackdata` locally (no acquirer call).
//
// TODO(go-live) — VTC Pay's public integration docs are THIN; ALL of the
// following are UNVERIFIED and must be confirmed against the merchant's VTC Pay
// onboarding pack before enabling live traffic:
// - BASE URL: prod assumed `https://vtcpay.vn` (payment path `/pay`); sandbox
//   host unknown — override via credential.BASE_URL.
// - Credential names: WEBSITE_ID / RECEIVER_ACCOUNT / SECRET_KEY.
// - Signing algorithm: HMAC-SHA256 assumed; VTC Pay may use RSA or a plain
//   SHA-256 digest with an appended secret (CRITICAL — verify first).
// - Signed-field set and order: sorted `key=value` pairs joined with '&',
//   excluding `signature`, over RAW (un-urlencoded) values — assumed.
// - Callback/webhook status field and success codes: '1' / '00' assumed.
// - Amount: VND integer (no decimals) — assumed, `Math.round` applied.
// - Refunds: no documented public refund API — reported as REFUND_NOT_SUPPORTED.
// Seamless mode is not applicable — VTC Pay is redirect-only.

const DEFAULT_BASE_URL = 'https://vtcpay.vn';

// Gateway status codes that indicate a captured payment.
// TODO(go-live): UNVERIFIED — confirm against VTC Pay response-code table.
const VTCPAY_SUCCESS_CODES = ['1', '00'];

/**
 * Extracts the status/result code from a VTC Pay callback or webhook payload.
 * VTC Pay's exact field name is UNVERIFIED — the common candidates are checked
 * in order.
 * @param {object} payload - VTC Pay callback/webhook parameters
 * @returns {string|null}
 */
function extractVtcpayStatusCode(payload = {}) {
	const code = payload.status ?? payload.status_code ?? payload.result_code ?? payload.payment_status;
	return code != null ? String(code) : null;
}

/**
 * Builds the partial failure input for a failed VTC Pay payment. Customer
 * cancellation on the hosted page (any status/message containing 'cancel')
 * maps to USER; every other gateway-reported outcome maps to ACQUIRER.
 * Signature/validation failures are classified separately as OUR_END by the
 * callers. Step is 'AUTHORIZATION' (hosted-page payment attempt).
 * @param {object} payload - VTC Pay callback/webhook parameters
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyVtcpayFailure(payload = {}) {
	const code = extractVtcpayStatusCode(payload);
	const message = payload.message || payload.status_message || payload.description || null;
	const isCancel = /cancel/i.test(`${code || ''} ${message || ''}`);
	let fallbackMessage = `VTC Pay payment failed (${code || 'FAILED'})`;
	if (isCancel) {
		fallbackMessage = 'Payment cancelled by customer on VTC Pay page';
	}
	return {
		source: isCancel ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: message || fallbackMessage,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class VtcpayNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.vtcpay, Type.nonseamless);
	}

	/**
	 * Builds the signed VTC Pay hosted-page URL and redirects the customer.
	 * VTC Pay createOrder never contacts the acquirer — it only signs and
	 * redirects — so every failure here is OUR_END.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { WEBSITE_ID, RECEIVER_ACCOUNT, SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!WEBSITE_ID || !RECEIVER_ACCOUNT || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required VTC Pay credentials');
			return this._createErrorResponse('VTC Pay configuration error');
		}

		try {
			const params = {
				website_id: WEBSITE_ID,
				receiver_account: RECEIVER_ACCOUNT,
				reference_number: order.trans_id,
				// VND is a zero-decimal currency — VTC Pay expects an integer amount.
				amount: Math.round(Number(order.amount)),
				currency: 'VND',
				url_return: `${appUrl}/core/payment/response/${order._id}`,
				url_notify: `${appUrl}/core/acquirer_webhook/vtcpay`,
			};
			const signature = this._computeSignature(params, SECRET_KEY);

			const query = new URLSearchParams({ ...params, signature }).toString();
			const actionUrl = `${baseUrl}/pay?${query}`;

			await Order.updateOne({ _id: order._id }, { temp_order_id: order.trans_id });

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.REDIRECT,
				render_data: {
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: actionUrl,
					form_fields: { reference_number: order.trans_id },
					method: 'GET',
				},
				acquirer_type: `${AcqName.vtcpay}_${Type.nonseamless}`,
			};
		} catch (e) {
			console.error('Error in createOrder vtcpay_nonseamless', e.message);
			await this._persistCreateOrderFailure(
				order,
				'CREATE_ORDER_EXCEPTION',
				e.message || 'VTC Pay transaction creation failed'
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Verifies the signed return parameters VTC Pay appended to the redirect
	 * back to our response URL (`order.callbackdata`). Local verification only —
	 * no acquirer call. TODO(go-live): if VTC Pay exposes a server-side
	 * transaction-query API, prefer it over trusting the (signed) return params.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { SECRET_KEY } = credential;
			const callback = order.callbackdata || {};

			if (!callback || Object.keys(callback).length === 0) {
				return this._statusFailure('FAILED', 'No response data received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No response data received from VTC Pay',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			if (!this._verifySignature(callback, SECRET_KEY)) {
				return this._statusFailure('FAILED', 'VTC Pay signature verification failed', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'SIGNATURE_MISMATCH',
					message: 'VTC Pay callback signature verification failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const statusCode = extractVtcpayStatusCode(callback);
			const paymentId = callback.trans_ref_no || callback.vtc_transaction_id || callback.transaction_id || '';

			if (paymentId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: paymentId });
			}

			const isSuccess = VTCPAY_SUCCESS_CODES.includes(statusCode);
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyVtcpayFailure(callback));

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: statusCode,
					payment_ref: callback.reference_number || order.trans_id,
					payment_id: paymentId,
					raw_response: callback,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('VTC Pay statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'VTC Pay status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * VTC Pay exposes no documented public refund API.
	 * TODO(go-live): confirm with VTC Pay whether a merchant refund API exists
	 * (and its signing scheme) before enabling automated refunds.
	 */
	async refund(_reqId, _order, _credential, _refundAmount) {
		return {
			success: false,
			message: 'Refund not implemented for VTC Pay',
			status_code: 'REFUND_NOT_SUPPORTED',
		};
	}

	/**
	 * Handles the VTC Pay server-to-server notification (`url_notify`).
	 * Verifies the parameter signature, maps the gateway status onto the order
	 * and classifies terminal failures. Order lookup is by
	 * `temp_order_id = reference_number` (set in createOrder).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const data = webhookData || {};
			const { SECRET_KEY } = credential || {};

			if (!SECRET_KEY) {
				return { status: false, message: 'Missing VTC Pay SECRET_KEY for webhook verification', raw_response: data };
			}
			if (!data.reference_number) {
				throw new Error('Missing reference_number in webhook data');
			}
			if (!this._verifySignature(data, SECRET_KEY)) {
				return { status: false, message: 'VTC Pay webhook signature verification failed', raw_response: data };
			}

			const statusCode = extractVtcpayStatusCode(data);
			const paymentId = data.trans_ref_no || data.vtc_transaction_id || data.transaction_id || '';
			let status_code = 'PENDING';
			if (VTCPAY_SUCCESS_CODES.includes(statusCode)) {
				status_code = 'CAPTURED';
			} else if (statusCode != null) {
				// TODO(go-live): UNVERIFIED — confirm whether VTC Pay has explicit
				// pending/processing codes that must stay PENDING instead of FAIL.
				status_code = 'FAIL';
			}

			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: paymentId,
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyVtcpayFailure(data);
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					step: FAILURE_STEPS.WEBHOOK,
					raw: {
						status: statusCode,
						message: data.message || data.status_message || data.description || null,
					},
				});
			}
			const order = await Order.findOneAndUpdate({ temp_order_id: data.reference_number }, webhookUpdate, {
				new: true,
			});

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: paymentId,
				req_body: data,
				acqName: `${AcqName.vtcpay}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('VTC Pay webhook error:', err.message);
			return { status: false, message: err.message, raw_response: webhookData };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Computes the request/response signature: HMAC-SHA256 (hex) over the
	 * sorted `key=value` pairs joined with '&', excluding `signature` itself,
	 * keyed by the merchant SECRET_KEY. TODO(go-live): UNVERIFIED — VTC Pay may
	 * use RSA or a different field order/join; confirm before live traffic.
	 * @param {object} params - Parameters to sign (raw, un-urlencoded values)
	 * @param {string} secretKey - Merchant secret key (never logged)
	 * @returns {string} Lowercase hex signature
	 */
	_computeSignature(params, secretKey) {
		const signString = Object.keys(params)
			.filter((key) => key !== 'signature')
			.sort()
			.map((key) => `${key}=${params[key]}`)
			.join('&');
		return crypto.createHmac('sha256', secretKey).update(signString).digest('hex');
	}

	/**
	 * Timing-safe comparison of the payload `signature` against the recomputed
	 * one. timingSafeEqual throws on length mismatch, so length-check first.
	 * @param {object} payload - Callback/webhook parameters including `signature`
	 * @param {string} secretKey - Merchant secret key
	 * @returns {boolean}
	 */
	_verifySignature(payload, secretKey) {
		if (!secretKey) {
			return false;
		}
		const received = payload.signature ? String(payload.signature).toLowerCase() : '';
		const computed = this._computeSignature(payload, secretKey);
		return received.length === computed.length && crypto.timingSafeEqual(Buffer.from(received), Buffer.from(computed));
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

	/**
	 * Persists a `failure_reason`-only update for createOrder failures. VTC Pay
	 * createOrder never contacts the acquirer (it only signs the redirect
	 * parameters), so every failure here is OUR_END. Additive — no status write,
	 * and DB errors never break the payment flow.
	 * @param {object} order - The order document (needs `_id`)
	 * @param {string} code - Proprietary failure code
	 * @param {string} message - Human-readable failure message
	 * @returns {Promise<void>}
	 */
	async _persistCreateOrderFailure(order, code, message) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{
					failure_reason: normalizeFailure({
						source: FAILURE_SOURCES.OUR_END,
						code,
						message,
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist VTC Pay createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { VtcpayNonSeamlessClient };
