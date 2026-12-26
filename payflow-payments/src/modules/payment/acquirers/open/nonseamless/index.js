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

// Open (Open Financial Technologies — Layer / Zwitch PG) hosted-checkout
// non-seamless client.
//
// Flow: createOrder POSTs a payment / payment-token to Open's PG API and
// redirects the customer to the hosted checkout page (either a URL returned in
// the create response, or a HOSTED_URL + payment_token). Open redirects back
// to our response URL; statusCheck fetches the payment by id. Webhooks are
// verified with an HMAC-SHA256 signature keyed by SECRET_KEY when a signature
// header is present.
//
// TODO(go-live) — Open's public API documentation is sparse; EVERYTHING below
// is UNVERIFIED and must be confirmed against the merchant's Open/Layer
// onboarding pack before enabling live traffic:
//   1. BASE_URL (assumed `https://api.layer.money`; sandbox unknown) — always
//      supply credential.BASE_URL.
//   2. Auth scheme: default here is `x-api-key: ACCESS_KEY`; Open may instead
//      require Basic base64(ACCESS_KEY:SECRET_KEY) (set
//      credential.AUTH_SCHEME = 'BASIC') or dedicated access/secret-key
//      headers. CRITICAL to confirm.
//   3. Create endpoint (`/payments/create` vs `/v1/payment_token`), response
//      field names (id / payment_token / url), and the hosted-redirect
//      mechanism (direct URL vs HOSTED_URL?payment_token=...). CRITICAL.
//   4. Amount unit — assumed MINOR units (paise); Open may expect major
//      units (rupees). Confirm before live money moves.
//   5. Status strings — assumed captured/paid/success = success,
//      failed/cancelled/expired = terminal failure.
//   6. Refund endpoint/path and webhook signature header + algorithm.

const DEFAULT_BASE_URL = 'https://api.layer.money';

// Open payment statuses (UNVERIFIED — see TODO above).
const OPEN_SUCCESS_STATUSES = ['captured', 'paid', 'success', 'successful'];
const OPEN_FAILURE_STATUSES = ['failed', 'failure', 'cancelled', 'canceled', 'expired'];
const OPEN_USER_CANCEL_STATUSES = ['cancelled', 'canceled', 'expired'];

/**
 * Builds the partial failure input for a failed Open payment. Customer
 * cancellation/expiry on the hosted page maps to USER; declined payments map
 * to ACQUIRER. Step is 3DS when the failure text is authentication-related,
 * otherwise AUTHORIZATION.
 * @param {object} payment - Open payment object ({ status, error_code, error_message, ... })
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyOpenFailure(payment = {}) {
	const status = String(payment.status || '').toLowerCase();
	const code = payment.error_code || payment.code || payment.status || null;
	const acquirerText = payment.error_message || payment.error_description || payment.message || null;
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(acquirerText || '');
	const isUser = OPEN_USER_CANCEL_STATUSES.includes(status);
	let message;
	if (isUser) {
		message = 'Payment cancelled by customer on Open page';
	} else {
		message = acquirerText || `Open payment failed (${code || 'FAILED'})`;
	}
	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = FAILURE_STEPS.AUTHORIZATION;
	}
	return {
		source: isUser ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step,
	};
}

class OpenNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.open, Type.nonseamless);
	}

	/**
	 * Creates an Open payment / payment-token and redirects the customer to the
	 * hosted checkout page.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { ACCESS_KEY, SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!ACCESS_KEY || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Open credentials');
			return this._createErrorResponse('Open configuration error');
		}

		const billing = order.billing_details || {};
		const payload = {
			// TODO(go-live): amount unit UNVERIFIED — assumed MINOR units (paise).
			amount: Number(order.amount),
			currency: (order.curr_code || '').toUpperCase(),
			contact_number: billing.phone || order.customer_mobile || '',
			email_id: billing.email || order.customer_email || '',
			mtx: order.trans_id,
			callback_url: `${appUrl}/core/payment/response/${order._id}`,
		};

		try {
			// TODO(go-live): endpoint UNVERIFIED — may be `/v1/payment_token`.
			const response = await axios.post(`${baseUrl}/payments/create`, payload, {
				headers: {
					...this._authHeaders(credential),
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.open, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const paymentId = resp.id || resp.payment_token_id || resp.token_id || null;
			// Hosted redirect: prefer a checkout URL returned by the API; fall back
			// to HOSTED_URL?payment_token=<id> when only a token is returned.
			// TODO(go-live): redirect mechanism UNVERIFIED — CRITICAL to confirm.
			let actionUrl = resp.url || resp.payment_url || resp.checkout_url || null;
			if (!actionUrl && paymentId && credential.HOSTED_URL) {
				actionUrl = `${credential.HOSTED_URL}?payment_token=${paymentId}`;
			}

			if (paymentId && actionUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: paymentId });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: actionUrl,
						form_fields: { payment_token: paymentId },
						method: 'GET',
					},
					acquirer_type: `${AcqName.open}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but without an id / hosted checkout URL.
			const message = this._extractErrorMessage(resp) || 'Open payment creation failed';
			let failureCode;
			if (paymentId && !actionUrl) {
				failureCode = 'NO_REDIRECT_URL';
			} else {
				failureCode = resp.error_code || resp.code || 'CREATE_ORDER_FAILED';
			}
			await this._persistCreateOrderFailure(order, failureCode, message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const apiError = this._extractErrorMessage(e.response?.data) || e.message || 'Open transaction creation failed';
			console.error('Error in createOrder open_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, e.response?.data?.error_code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Fetches the final payment status by the payment/token id captured at
	 * create time (or returned on the callback).
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};
			const paymentId = callback.payment_token || callback.payment_id || order.temp_order_id;

			if (!paymentId) {
				return this._statusFailure('FAILED', 'No payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Open payment id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// TODO(go-live): status endpoint UNVERIFIED.
			const response = await axios.get(`${baseUrl}/payments/${paymentId}`, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.open, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const payment = response.data || {};
			const status = String(payment.status || '').toLowerCase();
			const acquirerTxnId = payment.payment_id || payment.transaction_id || payment.id || '';

			if (acquirerTxnId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: acquirerTxnId });
			}

			const isSuccess = OPEN_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (!isSuccess && OPEN_FAILURE_STATUSES.includes(status)) {
				// Terminal acquirer-reported failure (failed/cancelled/expired).
				failureDetails = toStatusFailureFields(classifyOpenFailure(payment));
			} else if (!isSuccess) {
				// No terminal status — the customer did not complete the hosted flow.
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
					status_code: payment.status || 'UNKNOWN',
					payment_ref: payment.mtx || order.trans_id,
					payment_id: acquirerTxnId,
					raw_response: payment,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Open statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Open status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Refunds an Open payment.
	 * TODO(go-live): refund endpoint/path and amount unit UNVERIFIED — confirm
	 * against the merchant's Open onboarding pack.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.acquirer_transaction_id || order.temp_order_id;

			if (!paymentId) {
				return {
					success: false,
					message: 'Missing Open payment id for refund',
					status_code: 'REFUND_NO_PAYMENT_ID',
				};
			}

			const payload = {
				amount: convertRefundAmount(refundAmount, AcqName.open, Type.nonseamless),
				mtx: order.trans_id,
			};

			const response = await axios.post(`${baseUrl}/payments/${paymentId}/refund`, payload, {
				headers: {
					...this._authHeaders(credential),
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.open, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const refundStatus = String(resp.status || '').toLowerCase();
			const refunded = !!resp.id && !OPEN_FAILURE_STATUSES.includes(refundStatus);
			let message;
			if (refunded) {
				message = 'Refund initiated';
			} else {
				message = this._extractErrorMessage(resp) || 'Refund failed';
			}
			return {
				success: refunded,
				status_code: refunded ? 'REFUND_INITIATED' : 'REFUND_FAILED',
				payment_ref: resp.id || '',
				payment_id: paymentId,
				message,
				raw_response: resp,
			};
		} catch (error) {
			console.error('Open refund error:', error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	/**
	 * Verifies an Open webhook. When a signature header is present it is
	 * checked as HMAC-SHA256 of the raw body keyed by SECRET_KEY.
	 * TODO(go-live): signature header name + algorithm UNVERIFIED.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { SECRET_KEY } = credential;
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const signature = headers['x-o-signature'] || headers['x-signature'] || webhookData.signature || '';

			let verified = false;
			if (SECRET_KEY && signature) {
				const expected = crypto.createHmac('sha256', SECRET_KEY).update(String(rawBody)).digest('hex');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const payment = body.data || body;
			const status = String(payment.status || '').toLowerCase();
			const isSuccess = OPEN_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (verified && !isSuccess && OPEN_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyOpenFailure(payment));
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: payment.status,
					payment_ref: payment.mtx,
					payment_id: payment.payment_id || payment.id,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Open webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Builds the auth headers for Open API calls. Default is an `x-api-key`
	 * header carrying ACCESS_KEY; set credential.AUTH_SCHEME = 'BASIC' for
	 * Basic base64(ACCESS_KEY:SECRET_KEY).
	 * TODO(go-live): auth scheme UNVERIFIED — CRITICAL to confirm. Never log
	 * SECRET_KEY.
	 */
	_authHeaders(credential) {
		if (String(credential.AUTH_SCHEME || '').toUpperCase() === 'BASIC') {
			const encoded = Buffer.from(`${credential.ACCESS_KEY}:${credential.SECRET_KEY}`).toString('base64');
			return { Authorization: `Basic ${encoded}` };
		}
		return { 'x-api-key': credential.ACCESS_KEY, Authorization: `Bearer ${credential.SECRET_KEY}` };
	}

	_extractErrorMessage(resp) {
		if (!resp || typeof resp !== 'object') {
			return null;
		}
		if (typeof resp.error_message === 'string') {
			return resp.error_message;
		}
		if (typeof resp.error_description === 'string') {
			return resp.error_description;
		}
		if (typeof resp.message === 'string') {
			return resp.message;
		}
		if (resp.error && typeof resp.error === 'object' && typeof resp.error.message === 'string') {
			return resp.error.message;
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
			console.error('Failed to persist Open createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { OpenNonSeamlessClient };
