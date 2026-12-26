const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Instamojo hosted-checkout (RAP v1.1) non-seamless client.
//
// Flow: createOrder POSTs a "payment request" to Instamojo and redirects the
// customer to the returned `longurl`. Instamojo redirects back to our response
// URL with `payment_id` + `payment_request_id` query params, which statusCheck
// reads to fetch the final payment status. Webhooks are authenticated with an
// HMAC-SHA1 `mac` over the sorted field values, keyed by the private SALT.
//
// TODO(go-live): confirm BASE_URL (prod `https://www.instamojo.com`, sandbox
// `https://test.instamojo.com`), the API_KEY/AUTH_TOKEN/SALT credential names,
// and the payment-status string ('Credit' = captured) against the merchant's
// Instamojo onboarding pack before enabling live traffic.

const DEFAULT_BASE_URL = 'https://www.instamojo.com';

// Terminal payment statuses Instamojo reports on a payment object.
const INSTAMOJO_SUCCESS_STATUS = 'Credit';
const INSTAMOJO_FAILURE_STATUSES = ['Failed', 'Refunded', 'Chargeback', 'Disputed'];

/**
 * Builds the partial failure input for a failed Instamojo payment. Instamojo
 * returns a `failure` object (`{ reason, message }`) on the payment; when it is
 * absent we fall back to a generic acquirer decline. A cancelled/abandoned
 * hosted-page session surfaces as no payment at all, classified as USER.
 * @param {object} payment - Instamojo payment object
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyInstamojoFailure(payment = {}) {
	const failure = payment.failure || {};
	const code = failure.reason || null;
	const message = failure.message || failure.reason || 'Payment failed at Instamojo';
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(message);
	return {
		source: FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class InstamojoNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.instamojo, Type.nonseamless);
	}

	/**
	 * Creates an Instamojo payment request and redirects the customer to the
	 * hosted `longurl`.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY, AUTH_TOKEN } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_KEY || !AUTH_TOKEN) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Instamojo credentials');
			return this._createErrorResponse('Instamojo configuration error');
		}

		const billing = order.billing_details || {};
		const payload = {
			purpose: order.ord_title || order.desc || order.trans_id,
			amount: Number(order.amount).toFixed(2),
			buyer_name: billing.name || '',
			email: billing.email || '',
			phone: billing.phone || '',
			redirect_url: `${appUrl}/core/payment/response/${order._id}`,
			webhook: `${appUrl}/core/acquirer_webhook/instamojo`,
			send_email: false,
			send_sms: false,
			allow_repeated_payments: false,
		};

		try {
			const response = await axios.post(
				`${baseUrl}/api/1.1/payment-requests/`,
				new URLSearchParams(payload).toString(),
				{
					headers: {
						'X-Api-Key': API_KEY,
						'X-Auth-Token': AUTH_TOKEN,
						'Content-Type': 'application/x-www-form-urlencoded',
					},
					metadata: { reqId, order, name: AcqName.instamojo, type: Type.nonseamless, steps: Steps.createOrder },
				}
			);

			const resp = response.data || {};
			const paymentRequest = resp.payment_request;

			if (resp.success && paymentRequest && paymentRequest.longurl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: paymentRequest.id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: paymentRequest.longurl,
						form_fields: { payment_request_id: paymentRequest.id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.instamojo}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but did not create a payment request.
			const message = this._extractErrorMessage(resp) || 'Instamojo payment request creation failed';
			await this._persistCreateOrderFailure(
				order,
				resp.message ? 'PAYMENT_REQUEST_REJECTED' : 'CREATE_ORDER_FAILED',
				message,
				{
					source: FAILURE_SOURCES.ACQUIRER,
				}
			);
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const apiError =
				this._extractErrorMessage(e.response?.data) || e.message || 'Instamojo transaction creation failed';
			console.error('Error in createOrder instamojo_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Fetches the final payment status using the `payment_request_id` +
	 * `payment_id` Instamojo appends to the redirect URL.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { API_KEY, AUTH_TOKEN } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};
			const paymentRequestId = callback.payment_request_id || order.temp_order_id;
			const paymentId = callback.payment_id;

			if (!paymentRequestId) {
				return this._statusFailure('FAILED', 'No payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No payment_request_id received from Instamojo',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// The single-payment endpoint returns the payment object directly; the
			// request-only endpoint returns a `payments` array we scan for `paymentId`.
			const url = paymentId
				? `${baseUrl}/api/1.1/payment-requests/${paymentRequestId}/${paymentId}/`
				: `${baseUrl}/api/1.1/payment-requests/${paymentRequestId}/`;

			const response = await axios.get(url, {
				headers: { 'X-Api-Key': API_KEY, 'X-Auth-Token': AUTH_TOKEN },
				metadata: { reqId, order, name: AcqName.instamojo, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			const paymentRequest = resp.payment_request || {};
			const payment =
				paymentRequest.payment || (Array.isArray(paymentRequest.payments) ? paymentRequest.payments[0] : {}) || {};
			const paymentStatus = payment.status || paymentRequest.status;

			if (payment.payment_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: payment.payment_id });
			}

			const isSuccess = paymentStatus === INSTAMOJO_SUCCESS_STATUS;
			let failureDetails = {};
			if (!isSuccess && INSTAMOJO_FAILURE_STATUSES.includes(paymentStatus)) {
				// Terminal acquirer-reported failure (Failed/Refunded/Chargeback/Disputed).
				failureDetails = toStatusFailureFields(classifyInstamojoFailure(payment));
			} else if (!isSuccess) {
				// No payment captured — the customer did not complete the hosted flow.
				failureDetails = toStatusFailureFields({
					source: FAILURE_SOURCES.USER,
					code: 'PAYMENT_INCOMPLETE',
					message: 'Payment not completed by customer',
					step: FAILURE_STEPS.AUTHORIZATION,
				});
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: paymentStatus,
					payment_ref: paymentRequest.id || paymentRequestId,
					payment_id: payment.payment_id || '',
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Instamojo statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Instamojo status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Verifies an Instamojo webhook. The `mac` is an HMAC-SHA1 of every posted
	 * field value (excluding `mac` itself), sorted by key and joined with '|',
	 * keyed by the merchant SALT.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { SALT } = credential;
			const data = webhookData || {};
			if (!SALT) {
				return { success: false, message: 'Missing Instamojo SALT for webhook verification' };
			}

			const receivedMac = data.mac ? String(data.mac) : '';
			const computedMac = this._computeMac(data, SALT);
			// timingSafeEqual throws on length mismatch, so length-check first.
			const verified =
				receivedMac.length === computedMac.length &&
				crypto.timingSafeEqual(Buffer.from(receivedMac), Buffer.from(computedMac));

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
			console.error('Instamojo webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	/**
	 * Instamojo supports refunds via the RAP `/refunds/` endpoint.
	 * TODO(go-live): confirm the `type` refund reason codes accepted by the
	 * merchant account (e.g. RFD/QFL/TAN) before enabling automated refunds.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { API_KEY, AUTH_TOKEN } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.acquirer_transaction_id;

			if (!paymentId) {
				return {
					success: false,
					message: 'Missing Instamojo payment id for refund',
					status_code: 'REFUND_NO_PAYMENT_ID',
				};
			}

			const payload = {
				transaction_id: order.trans_id,
				refund_amount: Number(refundAmount).toFixed(2),
				type: 'RFD',
				body: `Refund for order ${order.merchant_order_token || order.trans_id}`,
			};

			const response = await axios.post(
				`${baseUrl}/api/1.1/payments/${paymentId}/refund/`,
				new URLSearchParams(payload).toString(),
				{
					headers: {
						'X-Api-Key': API_KEY,
						'X-Auth-Token': AUTH_TOKEN,
						'Content-Type': 'application/x-www-form-urlencoded',
					},
					metadata: { reqId, order, name: AcqName.instamojo, type: Type.nonseamless, steps: Steps.refundOrder },
				}
			);

			const resp = response.data || {};
			return {
				success: !!resp.success,
				status_code: resp.success ? 'REFUND_INITIATED' : 'REFUND_FAILED',
				message: resp.success ? 'Refund initiated' : this._extractErrorMessage(resp) || 'Refund failed',
				data: resp,
			};
		} catch (error) {
			console.error('Instamojo refund error:', error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_computeMac(data, salt) {
		const values = Object.keys(data)
			.filter((key) => key !== 'mac')
			.sort()
			.map((key) => data[key]);
		return crypto.createHmac('sha1', salt).update(values.join('|')).digest('hex');
	}

	_extractErrorMessage(resp) {
		if (!resp || typeof resp !== 'object') {
			return null;
		}
		if (typeof resp.message === 'string') {
			return resp.message;
		}
		// Instamojo returns field-level validation errors as { message: { amount: [...] } }.
		if (resp.message && typeof resp.message === 'object') {
			const firstKey = Object.keys(resp.message)[0];
			const val = resp.message[firstKey];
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
			console.error('Failed to persist Instamojo createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { InstamojoNonSeamlessClient };
