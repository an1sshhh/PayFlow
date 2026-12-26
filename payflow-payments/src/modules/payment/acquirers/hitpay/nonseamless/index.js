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

// HitPay hosted-checkout (drop-in) non-seamless client — Singapore PSP.
//
// Flow: createOrder POSTs a payment request to HitPay and redirects the
// customer to the returned hosted `url`. HitPay redirects back to our response
// URL and fires a webhook; statusCheck GETs the payment request by the saved
// `temp_order_id` to fetch the final status. Webhooks are authenticated with
// an HMAC-SHA256 `hmac` over the sorted `key=value` pairs (excluding `hmac`),
// keyed by the merchant SALT.
//
// Seamless (raw-card S2S) is NOT applicable — HitPay is hosted/drop-in with
// tokenization only; there is no raw-card API.
//
// TODO(go-live): confirm against the merchant's HitPay onboarding pack —
// - BASE_URL: prod `https://api.hit-pay.com/v1`, sandbox
//   `https://api.sandbox.hit-pay.com/v1`.
// - Credential names: API_KEY (sent as `X-BUSINESS-API-KEY`) and SALT
//   (webhook HMAC secret).
// - Amounts are MAJOR units as decimal strings (e.g. '49.90').
// - Payment-request statuses: 'completed' = paid; 'failed', 'expired',
//   'pending' otherwise.
// - Webhook HMAC recipe: SHA256 over concatenated `key=value` pairs sorted by
//   key excluding `hmac`, keyed by SALT.
// - Refunds via POST `/refund` with the charge `payment_id` (from
//   `payments[]` on the payment request).

const DEFAULT_BASE_URL = 'https://api.hit-pay.com/v1';

// Terminal payment-request statuses HitPay reports.
const HITPAY_SUCCESS_STATUS = 'completed';
const HITPAY_FAILED_STATUS = 'failed';
const HITPAY_ABANDONED_STATUSES = ['expired', 'canceled', 'cancelled'];

/**
 * Builds the partial failure input for an unsuccessful HitPay payment request.
 * `failed` is an acquirer decline; `expired`/cancelled means the customer
 * abandoned the hosted page (USER); validation/auth errors are OUR_END.
 * @param {string} status - HitPay payment-request status
 * @param {object} [payment] - First entry of the `payments[]` array, when present
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyHitpayFailure(status, payment = {}) {
	const message = payment.error || payment.status || status || 'Payment failed at HitPay';
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(String(message));
	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = FAILURE_STEPS.AUTHORIZATION;
	}

	if (status === HITPAY_FAILED_STATUS) {
		return {
			source: FAILURE_SOURCES.ACQUIRER,
			code: payment.error_code || status,
			message,
			step,
		};
	}
	if (HITPAY_ABANDONED_STATUSES.includes(status)) {
		return {
			source: FAILURE_SOURCES.USER,
			code: status.toUpperCase(),
			message: 'Payment request expired or was cancelled by the customer',
			step: FAILURE_STEPS.AUTHORIZATION,
		};
	}
	// Pending / unknown — the customer did not complete the hosted flow.
	return {
		source: FAILURE_SOURCES.USER,
		code: 'PAYMENT_INCOMPLETE',
		message: 'Payment not completed by customer',
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class HitpayNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.hitpay, Type.nonseamless);
	}

	/**
	 * Creates a HitPay payment request and redirects the customer to the
	 * hosted checkout `url`. Amounts are MAJOR units as decimal strings.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required HitPay credentials');
			return this._createErrorResponse('HitPay configuration error');
		}

		const billing = order.billing_details || {};
		const payload = {
			amount: Number(order.amount).toFixed(2),
			currency: order.curr_code || 'SGD',
			email: order.customer_email || billing.email || '',
			name: order.customer_name || billing.name || '',
			purpose: order.desc || order.ord_title || order.trans_id,
			reference_number: order.trans_id,
			redirect_url: `${appUrl}/core/payment/response/${order._id}`,
			webhook: `${appUrl}/core/acquirer_webhook/hitpay`,
		};

		try {
			const response = await axios.post(`${baseUrl}/payment-requests`, new URLSearchParams(payload).toString(), {
				headers: {
					'X-BUSINESS-API-KEY': API_KEY,
					'Content-Type': 'application/x-www-form-urlencoded',
					Accept: 'application/json',
				},
				metadata: { reqId, order, name: AcqName.hitpay, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};

			if (resp.id && resp.url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: resp.url,
						form_fields: { payment_request_id: resp.id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.hitpay}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but did not create a payment request.
			const message = this._extractErrorMessage(resp) || 'HitPay payment request creation failed';
			await this._persistCreateOrderFailure(order, 'CREATE_ORDER_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const apiError = this._extractErrorMessage(e.response?.data) || e.message || 'HitPay transaction creation failed';
			console.error('Error in createOrder hitpay_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Fetches the final payment-request status by the `temp_order_id` saved at
	 * createOrder. The `payments[]` array carries the charge id, which becomes
	 * the `acquirer_transaction_id` used for refunds.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { API_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentRequestId = order.temp_order_id;

			if (!paymentRequestId) {
				return this._statusFailure('FAILED', 'No payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No payment_request_id saved for HitPay order',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/payment-requests/${paymentRequestId}`, {
				headers: { 'X-BUSINESS-API-KEY': API_KEY, Accept: 'application/json' },
				metadata: { reqId, order, name: AcqName.hitpay, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			const payment = (Array.isArray(resp.payments) ? resp.payments[0] : null) || {};
			const paymentStatus = resp.status;

			if (payment.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: payment.id });
			}

			const isSuccess = paymentStatus === HITPAY_SUCCESS_STATUS;
			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyHitpayFailure(paymentStatus, payment));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: paymentStatus,
					payment_ref: resp.id || paymentRequestId,
					payment_id: payment.id || '',
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('HitPay statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'HitPay status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Verifies a HitPay webhook. The `hmac` is an HMAC-SHA256 of the sorted
	 * `key=value` pairs (excluding `hmac` itself) concatenated together, keyed
	 * by the merchant SALT.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { SALT } = credential;
			const data = webhookData || {};
			if (!SALT) {
				return { success: false, message: 'Missing HitPay SALT for webhook verification' };
			}

			const receivedHmac = data.hmac ? String(data.hmac) : '';
			const computedHmac = this._computeHmac(data, SALT);
			// timingSafeEqual throws on length mismatch, so length-check first.
			const verified =
				receivedHmac.length === computedHmac.length &&
				crypto.timingSafeEqual(Buffer.from(receivedHmac), Buffer.from(computedHmac));

			return {
				success: verified,
				verified,
				data: {
					status_code: data.status,
					payment_ref: data.payment_request_id,
					payment_id: data.payment_id,
					raw_response: data,
				},
			};
		} catch (error) {
			console.error('HitPay webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	/**
	 * Refunds a HitPay charge via POST `/refund` using the charge `payment_id`
	 * captured from `payments[]` at statusCheck.
	 * TODO(go-live): confirm the refund amount unit expected by `/refund`
	 * (MAJOR units) against `convertRefundAmount` for HITPAY_NSL.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { API_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.acquirer_transaction_id;

			if (!paymentId) {
				return {
					success: false,
					message: 'Missing HitPay payment id for refund',
					status_code: 'REFUND_NO_PAYMENT_ID',
				};
			}

			const payload = {
				payment_id: paymentId,
				amount: convertRefundAmount(refundAmount, AcqName.hitpay, Type.nonseamless),
			};

			const response = await axios.post(`${baseUrl}/refund`, new URLSearchParams(payload).toString(), {
				headers: {
					'X-BUSINESS-API-KEY': API_KEY,
					'Content-Type': 'application/x-www-form-urlencoded',
					Accept: 'application/json',
				},
				metadata: { reqId, order, name: AcqName.hitpay, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const refunded = !!resp.id;
			let message;
			if (refunded) {
				message = 'Refund initiated';
			} else {
				message = this._extractErrorMessage(resp) || 'Refund failed';
			}
			return {
				success: refunded,
				status_code: refunded ? 'REFUND_INITIATED' : 'REFUND_FAILED',
				message,
				data: resp,
			};
		} catch (error) {
			console.error('HitPay refund error:', error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_computeHmac(data, salt) {
		const signable = Object.keys(data)
			.filter((key) => key !== 'hmac')
			.sort()
			.map((key) => `${key}=${data[key]}`)
			.join('');
		return crypto.createHmac('sha256', salt).update(signable).digest('hex');
	}

	_extractErrorMessage(resp) {
		if (!resp || typeof resp !== 'object') {
			return null;
		}
		if (typeof resp.message === 'string') {
			return resp.message;
		}
		// HitPay returns field-level validation errors as { errors: { amount: [...] } }.
		if (resp.errors && typeof resp.errors === 'object') {
			const firstKey = Object.keys(resp.errors)[0];
			const val = resp.errors[firstKey];
			return Array.isArray(val) ? `${firstKey}: ${val[0]}` : String(val);
		}
		return null;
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
			console.error('Failed to persist HitPay createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { HitpayNonSeamlessClient };
