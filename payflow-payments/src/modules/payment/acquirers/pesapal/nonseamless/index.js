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

// Pesapal API 3.0 non-seamless client (hosted iframe/redirect + M-Pesa,
// Kenya/East Africa). Built from public docs — NOT yet verified against a live
// Pesapal merchant account.
//
// Flow: RequestToken (consumer_key + consumer_secret → Bearer token) →
// SubmitOrderRequest → redirect the customer to `redirect_url` (Pesapal hosted
// page). Pesapal redirects back to our response URL and GETs the registered
// IPN URL with `OrderTrackingId`; both paths confirm the payment via
// GetTransactionStatus. Seamless mode is NOT applicable — Pesapal is
// hosted-page only (no raw-card S2S API).
//
// TODO(go-live): verify against the merchant's Pesapal account —
// - BASE_URL: prod `https://pay.pesapal.com/v3`, sandbox
//   `https://cybqa.pesapal.com/pesapalv3` (set via credential.BASE_URL).
// - Credential names: CONSUMER_KEY, CONSUMER_SECRET, IPN_ID (the
//   `notification_id` — the IPN URL must be pre-registered via
//   `/api/URLSetup/RegisterIPN`, which returns the ipn_id). Optional:
//   REFUND_USERNAME (dashboard user shown on refunds).
// - Amounts are MAJOR units (e.g. `100.00` KES); currency defaults to 'KES'.
// - GetTransactionStatus `status_code` table: 0 INVALID / 1 COMPLETED /
//   2 FAILED / 3 REVERSED (`payment_status_description` mirrors it).
// - IPN: Pesapal GETs the IPN URL with OrderTrackingId +
//   OrderNotificationType=IPNCHANGE; there is no signature — verification is
//   the follow-up GetTransactionStatus call, so the webhook dispatcher must
//   pass the acquirer credential.
// - convertRefundAmount has no PESAPAL mapping yet — it currently returns the
//   system refund amount unchanged; if refunds arrive in minor units a
//   PESAPAL_NSL decimal mapping must be added to shared/utils/common.js.

const DEFAULT_BASE_URL = 'https://pay.pesapal.com/v3';

// Pesapal GetTransactionStatus status codes.
const PESAPAL_STATUS_COMPLETED = 1;
const PESAPAL_STATUS_INVALID = 0;
const PESAPAL_STATUS_REVERSED = 3;

/**
 * True when a GetTransactionStatus payload represents a completed payment.
 * @param {object} tx - Pesapal transaction status payload
 * @returns {boolean}
 */
function isPesapalSuccess(tx = {}) {
	const description = String(tx.payment_status_description || '').toLowerCase();
	return Number(tx.status_code) === PESAPAL_STATUS_COMPLETED || description === 'completed';
}

/**
 * Classifies a non-success Pesapal transaction status. Failed (2) and
 * Reversed (3) are acquirer-side declines; Invalid (0) means the customer
 * never completed payment on the hosted page → USER. Pesapal error detail
 * lives under `error: { error_type, code, message }`.
 * @param {object} tx - Pesapal GetTransactionStatus payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPesapalFailure(tx = {}) {
	const statusCode = tx.status_code != null ? Number(tx.status_code) : null;
	const description = String(tx.payment_status_description || '').toLowerCase();
	const errorObj = typeof tx.error === 'object' && tx.error !== null ? tx.error : null;
	const code =
		(errorObj && (errorObj.code || errorObj.error_type)) ||
		tx.payment_status_code ||
		tx.payment_status_description ||
		(statusCode != null ? String(statusCode) : null);
	const acquirerText = (errorObj && errorObj.message) || tx.description || tx.message || null;
	let source = FAILURE_SOURCES.ACQUIRER;
	let fallbackMessage = `Pesapal payment failed (${tx.payment_status_description || statusCode || 'FAILED'})`;
	if (statusCode === PESAPAL_STATUS_INVALID || description === 'invalid') {
		source = FAILURE_SOURCES.USER;
		fallbackMessage = 'Payment not completed by customer on Pesapal page';
	} else if (statusCode === PESAPAL_STATUS_REVERSED || description === 'reversed') {
		fallbackMessage = 'Payment reversed at Pesapal';
	}
	return {
		source,
		code,
		message: acquirerText || fallbackMessage,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class PesapalNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.pesapal, Type.nonseamless);
	}

	/**
	 * Authenticates with Pesapal and returns a Bearer token.
	 */
	async generateToken(reqId, order, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const response = await axios.post(
			`${baseUrl}/api/Auth/RequestToken`,
			{
				consumer_key: credential.CONSUMER_KEY,
				consumer_secret: credential.CONSUMER_SECRET,
			},
			{
				headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
				metadata: { reqId, order, name: AcqName.pesapal, type: Type.nonseamless, steps: Steps.generateToken },
			}
		);
		return response.data?.token;
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { CONSUMER_KEY, CONSUMER_SECRET, IPN_ID } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!CONSUMER_KEY || !CONSUMER_SECRET || !IPN_ID) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Pesapal credentials');
			return this._createErrorResponse('Pesapal configuration error');
		}

		try {
			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Pesapal authentication failed');
				return this._createErrorResponse('Payment processing error');
			}

			const payload = {
				id: order.trans_id,
				currency: (order.curr_code || 'KES').toUpperCase(),
				amount: Number(order.amount),
				description: String(order.desc || order.ord_title || order.trans_id).slice(0, 100),
				callback_url: `${appUrl}/core/payment/response/${order._id}`,
				notification_id: IPN_ID,
				billing_address: {
					email_address: order.customer_email,
					phone_number: order.customer_mobile,
					first_name: order.customer_first_name || '',
					last_name: order.customer_last_name || '',
				},
			};

			const response = await axios.post(`${baseUrl}/api/Transactions/SubmitOrderRequest`, payload, {
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
					Accept: 'application/json',
				},
				metadata: { reqId, order, name: AcqName.pesapal, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			if (resp.order_tracking_id && resp.redirect_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.order_tracking_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: resp.redirect_url,
						form_fields: { order_tracking_id: resp.order_tracking_id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.pesapal}_${Type.nonseamless}`,
				};
			}

			const respError = typeof resp.error === 'object' && resp.error !== null ? resp.error : {};
			const message = respError.message || resp.message || 'Pesapal order submission failed';
			await this._persistCreateOrderFailure(
				order,
				respError.code || respError.error_type || resp.status || 'SUBMIT_ORDER_FAILED',
				message,
				{ source: FAILURE_SOURCES.ACQUIRER }
			);
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const errError = typeof errBody?.error === 'object' && errBody.error !== null ? errBody.error : {};
			const apiError = errError.message || errBody?.message || e.message || 'Pesapal transaction creation failed';
			console.error('Error in createOrder pesapal_nonseamless', apiError);
			let source = FAILURE_SOURCES.OUR_END;
			if (e.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(
				order,
				errError.code || errError.error_type || 'CREATE_ORDER_EXCEPTION',
				apiError,
				{ source }
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const trackingId = order.callbackdata?.OrderTrackingId || order.temp_order_id;
			if (!trackingId) {
				return this._statusFailure('FAILED', 'No payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Pesapal order tracking id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const token = await this.generateToken(reqId, order, credential);
			const response = await axios.get(
				`${baseUrl}/api/Transactions/GetTransactionStatus?orderTrackingId=${trackingId}`,
				{
					headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
					metadata: { reqId, order, name: AcqName.pesapal, type: Type.nonseamless, steps: Steps.statusCheck },
				}
			);

			const tx = response.data || {};
			if (tx.confirmation_code) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: tx.confirmation_code });
			}

			const isSuccess = isPesapalSuccess(tx);
			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyPesapalFailure(tx));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: tx.payment_status_description || String(tx.status_code ?? ''),
					payment_ref: tx.merchant_reference || order.trans_id,
					payment_id: tx.confirmation_code || trackingId,
					raw_response: tx,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Pesapal statusCheck error:', error.message);
			let source = FAILURE_SOURCES.OUR_END;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Pesapal status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, order, credential);
			const confirmationCode = order.acquirer_transaction_id || order.temp_order_id;

			const refundRequest = {
				confirmation_code: confirmationCode,
				amount: convertRefundAmount(refundAmount, AcqName.pesapal, Type.nonseamless),
				username: credential.REFUND_USERNAME || 'PayFlow',
				remarks: `Refund for ${order.trans_id}`,
			};

			const response = await axios.post(`${baseUrl}/api/Transactions/RefundRequest`, refundRequest, {
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
					Accept: 'application/json',
				},
				metadata: { reqId, order, name: AcqName.pesapal, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			if (String(resp.status) === '200') {
				return {
					success: true,
					status_code: resp.status,
					payment_ref: order.trans_id,
					payment_id: confirmationCode,
					raw_response: resp,
				};
			}
			return { success: false, message: resp.message || 'Pesapal refund failed' };
		} catch (err) {
			console.error('Pesapal refund error:', err.message);
			return { success: false, message: err.message };
		}
	}

	/**
	 * Pesapal IPN handler. Pesapal GETs the registered IPN URL with
	 * `OrderTrackingId` + `OrderNotificationType=IPNCHANGE`; the payload is not
	 * signed, so the transaction is confirmed via GetTransactionStatus before
	 * the order status is updated.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const payload = webhookData?.body || webhookData || {};
			const query = webhookData?.query || {};
			const trackingId =
				payload.OrderTrackingId || payload.order_tracking_id || query.OrderTrackingId || query.order_tracking_id;
			if (!trackingId) {
				throw new Error('Missing OrderTrackingId in Pesapal IPN data');
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, null, credential);
			const response = await axios.get(
				`${baseUrl}/api/Transactions/GetTransactionStatus?orderTrackingId=${trackingId}`,
				{
					headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
					metadata: { reqId, order: null, name: AcqName.pesapal, type: Type.nonseamless, steps: Steps.webhook },
				}
			);

			const tx = response.data || {};
			const description = String(tx.payment_status_description || '').toLowerCase();
			let status_code = 'PENDING';
			if (isPesapalSuccess(tx)) {
				status_code = 'CAPTURED';
			} else if (
				[PESAPAL_STATUS_INVALID, 2, PESAPAL_STATUS_REVERSED].includes(Number(tx.status_code)) ||
				['failed', 'invalid', 'reversed'].includes(description)
			) {
				status_code = 'FAIL';
			}

			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: tx.confirmation_code || '',
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyPesapalFailure(tx);
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					step: FAILURE_STEPS.WEBHOOK,
					raw: {
						status_code: tx.status_code ?? null,
						payment_status_description: tx.payment_status_description || null,
						description: tx.description || null,
					},
				});
			}

			const order = await Order.findOneAndUpdate({ temp_order_id: trackingId }, webhookUpdate, { new: true });

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: tx.confirmation_code || '',
				req_body: webhookData,
				acqName: `${AcqName.pesapal}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('Pesapal webhook error:', err.message);
			return { status: false, message: err.message, raw_response: webhookData };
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
			console.error('Failed to persist Pesapal createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PesapalNonSeamlessClient };
