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

// FoxPay (Vietnam) hosted-page non-seamless client.
//
// Flow: createOrder POSTs a signed order-create request to FoxPay and redirects
// the customer to the returned payment URL. FoxPay redirects back to our
// response URL and (assumed) POSTs an asynchronous notification to the
// acquirer-webhook route. Requests and callbacks are (assumed) authenticated
// with an HMAC-SHA256 `signature` over the alphabetically sorted `key=value`
// pairs, keyed by the merchant SECRET_KEY.
//
// !!! GO-LIVE — BEST-EFFORT SCAFFOLD, API LARGELY UNVERIFIED !!!
// FoxPay publishes almost no public API documentation. EVERYTHING below must
// be confirmed against the merchant's FoxPay integration pack before enabling
// live traffic:
// - BASE URL: `https://foxpay.vn` is UNVERIFIED (no public sandbox host known).
// - Endpoints: `/api/payment/create`, `/api/payment/query`,
//   `/api/payment/refund` are UNVERIFIED guesses.
// - Signing: HMAC-SHA256 over sorted `key=value&...` with SECRET_KEY is
//   ASSUMED — FoxPay may use RSA or a different canonicalisation. Confirm the
//   algorithm, field order, and which fields are signed.
// - Credential names: MERCHANT_ID / SECRET_KEY (and optional BASE_URL) are
//   our naming; map them from the onboarding pack.
// - Request params, response shape ({ code: 0, payment_url }), status codes,
//   and callback/webhook field names are ALL UNVERIFIED.
// - Amounts: VND is zero-decimal — we send integer VND (Math.round). Confirm.
// - Refund: signed refund scaffold below is UNVERIFIED; if FoxPay refunds are
//   dashboard-only, replace with REFUND_NOT_SUPPORTED.
// - Seamless (S2S card) mode is NOT applicable — hosted redirect only.

const DEFAULT_BASE_URL = 'https://foxpay.vn';

// FoxPay result codes/statuses (ASSUMED — verify against live spec).
const FOXPAY_SUCCESS_CODES = ['0', '00'];
const FOXPAY_SUCCESS_STATUSES = ['success', 'completed', 'paid'];
const FOXPAY_USER_CANCEL_PATTERN = /cancel/i;

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * FoxPay payload (callback data, webhook data, or create-order response).
 * Customer cancellation on the hosted page maps to USER; everything else the
 * gateway reports maps to ACQUIRER. FoxPay codes are proprietary (not
 * ISO 8583), so an explicit message is always passed.
 * @param {object} payload - FoxPay response/callback payload ({ code, status, message, description })
 * @param {string} [step] - FAILURE_STEPS value (defaults to AUTHORIZATION)
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyFoxpayFailure(payload = {}, step = FAILURE_STEPS.AUTHORIZATION) {
	const status = String(payload.status || payload.payment_status || '');
	const code = payload.code != null ? String(payload.code) : payload.error_code || status || null;
	const message = payload.message || payload.description || payload.error_message || null;
	const isUserCancel = FOXPAY_USER_CANCEL_PATTERN.test(status) || FOXPAY_USER_CANCEL_PATTERN.test(message || '');
	let source = FAILURE_SOURCES.ACQUIRER;
	let fallbackMessage = `FoxPay payment failed (${code || 'FAILED'})`;
	if (isUserCancel) {
		source = FAILURE_SOURCES.USER;
		fallbackMessage = 'Payment cancelled by customer on FoxPay page';
	}
	return {
		source,
		code,
		message: message || fallbackMessage,
		step,
	};
}

class FoxpayNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.foxpay, Type.nonseamless);
	}

	/**
	 * Creates a signed FoxPay order and redirects the customer to the returned
	 * hosted payment URL. Amount is sent as integer VND (zero-decimal).
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { MERCHANT_ID, SECRET_KEY } = credential || {};
		const baseUrl = (credential && credential.BASE_URL) || DEFAULT_BASE_URL;

		if (!MERCHANT_ID || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required FoxPay credentials');
			return this._createErrorResponse('FoxPay configuration error');
		}

		const payload = {
			merchant_id: MERCHANT_ID,
			order_id: order.trans_id,
			amount: Math.round(Number(order.amount)), // VND integer — zero-decimal currency
			currency: 'VND',
			description: order.desc || '',
			return_url: `${appUrl}/core/payment/response/${order._id}`,
			notify_url: `${appUrl}/core/acquirer_webhook/foxpay`,
		};
		payload.signature = this._sign(payload, SECRET_KEY);

		try {
			const response = await axios.post(`${baseUrl}/api/payment/create`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.foxpay, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const paymentUrl = resp.payment_url || resp.redirect_url || resp.data?.payment_url;

			if (String(resp.code) === '0' && paymentUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: payload.order_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: paymentUrl,
						form_fields: { order_id: payload.order_id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.foxpay}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but did not return a payment URL.
			const failure = classifyFoxpayFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			await this._persistCreateOrderFailure(order, failure.code || 'CREATE_ORDER_FAILED', failure.message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.message || errBody?.description || e.message || 'FoxPay order creation failed';
			console.error('Error in createOrder foxpay_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Resolves the payment outcome from the signed return-URL callback data
	 * (`order.callbackdata`). A tampered/failed signature is classified as
	 * OUR_END (we cannot trust the payload). No callback data means the
	 * customer never came back — classified as incomplete.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { SECRET_KEY } = credential || {};
			const callback = order.callbackdata || {};

			if (Object.keys(callback).length === 0) {
				return this._statusFailure('FAILED', 'No response data received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No callback data received from FoxPay',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			if (!SECRET_KEY) {
				return this._statusFailure('FAILED', 'Missing FoxPay secret key', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing FoxPay SECRET_KEY for callback verification',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			if (!this._verifySignature(callback, SECRET_KEY)) {
				return this._statusFailure('FAILED', 'FoxPay callback signature mismatch', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'SIGNATURE_MISMATCH',
					message: 'FoxPay callback signature verification failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const transactionId = callback.transaction_id || callback.foxpay_trans_id || '';
			if (transactionId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: transactionId });
			}

			const statusCode = callback.code != null ? String(callback.code) : String(callback.status || '');
			const isSuccess =
				FOXPAY_SUCCESS_CODES.includes(statusCode) ||
				FOXPAY_SUCCESS_STATUSES.includes(String(callback.status || '').toLowerCase());

			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyFoxpayFailure(callback, FAILURE_STEPS.PAYMENT_RESPONSE));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: statusCode,
					payment_ref: callback.order_id || order.trans_id,
					payment_id: transactionId,
					raw_response: callback,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('FoxPay statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'FoxPay status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Signed refund scaffold.
	 * TODO(go-live): the FoxPay refund endpoint, params, and even whether API
	 * refunds are supported are UNVERIFIED — if refunds are dashboard-only,
	 * replace the body with a REFUND_NOT_SUPPORTED response.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { MERCHANT_ID, SECRET_KEY } = credential || {};
			const baseUrl = (credential && credential.BASE_URL) || DEFAULT_BASE_URL;

			if (!MERCHANT_ID || !SECRET_KEY) {
				return { success: false, message: 'Missing required FoxPay credentials', status_code: 'REFUND_CONFIG_ERROR' };
			}

			// VND is zero-decimal; FOXPAY_NSL is not registered in
			// convertRefundAmount, so the shared default applies — verify at go-live.
			const amount = Math.round(Number(convertRefundAmount(refundAmount, AcqName.foxpay, Type.nonseamless)));
			const payload = {
				merchant_id: MERCHANT_ID,
				order_id: order.trans_id,
				transaction_id: order.acquirer_transaction_id || '',
				amount,
				currency: 'VND',
			};
			payload.signature = this._sign(payload, SECRET_KEY);

			const response = await axios.post(`${baseUrl}/api/payment/refund`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.foxpay, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			if (String(resp.code) === '0') {
				return {
					success: true,
					status_code: 'REFUND_INITIATED',
					payment_ref: order.trans_id,
					payment_id: resp.refund_id || resp.transaction_id || order.acquirer_transaction_id || '',
					raw_response: resp,
				};
			}
			return {
				success: false,
				status_code: 'REFUND_FAILED',
				message: resp.message || resp.description || 'FoxPay refund failed',
				raw_response: resp,
			};
		} catch (error) {
			console.error('FoxPay refund error:', error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	/**
	 * Handles the asynchronous FoxPay notification. The generic dispatcher
	 * calls `client.webhook(webhookData)` without a credential, so signature
	 * verification runs only when a credential/SECRET_KEY is supplied.
	 * TODO(go-live): CRITICAL — wire the merchant credential into this webhook
	 * (or verify upstream) so unauthenticated notifications cannot flip order
	 * status; field names (`order_id`, `transaction_id`, `code`/`status`) are
	 * UNVERIFIED.
	 */
	async webhook(webhookData, credential) {
		try {
			const data = webhookData || {};
			const secretKey = credential?.SECRET_KEY;

			if (secretKey && !this._verifySignature(data, secretKey)) {
				return { status: false, verified: false, message: 'FoxPay webhook signature mismatch', raw_response: data };
			}

			if (!data.order_id) {
				throw new Error('Missing order_id in FoxPay webhook data');
			}

			const statusValue = String(data.status || '').toLowerCase();
			const codeValue = data.code != null ? String(data.code) : '';
			let status_code = 'FAIL';
			if (FOXPAY_SUCCESS_CODES.includes(codeValue) || FOXPAY_SUCCESS_STATUSES.includes(statusValue)) {
				status_code = 'CAPTURED';
			} else if (statusValue === 'pending' || statusValue === 'processing') {
				status_code = 'PENDING';
			}

			// Acquirer-wise failure classification for failed payments only
			// (additive — status mapping above is unchanged).
			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: data.transaction_id || data.foxpay_trans_id || '',
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyFoxpayFailure(data, FAILURE_STEPS.WEBHOOK);
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						code: data.code != null ? String(data.code) : null,
						status: data.status || null,
						message: data.message || data.description || null,
					},
				});
			}

			const order = await Order.findOneAndUpdate({ temp_order_id: data.order_id }, webhookUpdate, { new: true });

			return {
				status: true,
				verified: !!secretKey,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: data.transaction_id || data.foxpay_trans_id || '',
				req_body: webhookData,
				acqName: `${AcqName.foxpay}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('FoxPay webhook error:', err.message);
			return { status: false, message: err.message, raw_response: webhookData };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * HMAC-SHA256 hex signature over the alphabetically sorted `key=value`
	 * pairs joined with '&' (the `signature` field and null/undefined values
	 * are excluded), keyed by SECRET_KEY.
	 * TODO(go-live): UNVERIFIED — FoxPay may use RSA or a different
	 * canonicalisation; confirm before live traffic. Never log the SECRET_KEY.
	 */
	_sign(data, secretKey) {
		const signString = Object.keys(data)
			.filter((key) => key !== 'signature' && data[key] !== undefined && data[key] !== null)
			.sort()
			.map((key) => `${key}=${data[key]}`)
			.join('&');
		return crypto.createHmac('sha256', secretKey).update(signString).digest('hex');
	}

	_verifySignature(data, secretKey) {
		const received = data.signature ? String(data.signature) : '';
		const computed = this._sign(data, secretKey);
		// timingSafeEqual throws on length mismatch, so length-check first.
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
			console.error('Failed to persist FoxPay createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { FoxpayNonSeamlessClient };
