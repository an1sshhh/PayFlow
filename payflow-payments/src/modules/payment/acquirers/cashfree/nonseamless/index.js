const crypto = require('crypto');

const { appUrl } = require('../../../../../config');
const Order = require('../../../../../database/models/order');
const Refund = require('../../../../../database/models/refundModel');
const axios = require('../../../../../shared/axios/axiosLogger');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	describeIso8583,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier');
const { viewTypes } = require('../../../types');
const { AcqName, Type, Steps } = require('../../acqNames');
const IAcquirerClient = require('../../IAcquirerClient');

// Cashfree terminal failure payment statuses (payment_status / entity_status).
const CASHFREE_FAILURE_STATUSES = ['FAILED', 'USER_DROPPED', 'CANCELLED', 'VOID', 'EXPIRED'];
// Statuses where Cashfree says the customer abandoned/cancelled the payment.
const CASHFREE_USER_STATUSES = ['USER_DROPPED', 'CANCELLED'];
// Fallback hosts when credential.BASE_URL is not configured.
const DEFAULT_SANDBOX_URL = 'https://sandbox.cashfree.com';
const DEFAULT_LIVE_URL = 'https://api.cashfree.com';
// Cashfree's hosted checkout JS SDK — loaded client-side to open the
// payment_session_id via cashfree.checkout(), per Cashfree's Web Integration
// docs (there is no plain redirect URL returned by POST /pg/orders).
const CASHFREE_SDK_URL = 'https://sdk.cashfree.com/js/v3/cashfree.js';

/**
 * Maps a Cashfree native refund_status to a PayFlow internal status code.
 * Cashfree docs refund_statuses: SUCCESS, PENDING, ONHOLD, CANCELLED, FAILED.
 * @param {string} nativeStatus - Cashfree refund_status
 * @param {boolean} isPartial - Whether total refunded < order amount
 */
function mapCashfreeRefundStatus(nativeStatus, isPartial) {
	switch (nativeStatus) {
		case 'SUCCESS':
			return isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
		case 'PENDING':
		case 'ONHOLD':
			return 'REFUND_PENDING';
		case 'CANCELLED':
		case 'FAILED':
			return 'REFUND_FAILED';
		default:
			return nativeStatus;
	}
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Cashfree payment. Cashfree's `error_details.error_code` is proprietary, so an
 * explicit message is always passed; `error_details.error_code_raw` is the raw
 * bank code (often ISO 8583) the shared classifier map can describe when
 * Cashfree sends no text. Step is '3DS' when the failure is
 * authentication/OTP-related, otherwise 'AUTHORIZATION'.
 * @param {object} payment - Cashfree payment object ({ payment_status, payment_message, error_details })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyCashfreeFailure(payment = {}) {
	const status = payment.payment_status || payment.entity_status || null;
	const errorDetails = payment.error_details || {};
	const code = errorDetails.error_code || errorDetails.error_code_raw || status;
	const message =
		payment.payment_message ||
		errorDetails.error_description ||
		errorDetails.error_description_raw ||
		describeIso8583(errorDetails.error_code_raw || errorDetails.error_code).message ||
		`Cashfree payment failed (${code || 'FAILED'})`;
	const is3dsFailure = /3-?ds|authenticat|otp/i.test(
		[errorDetails.error_reason, errorDetails.error_code, message].filter(Boolean).join(' ')
	);
	const isUserFailure =
		CASHFREE_USER_STATUSES.includes(status) || String(errorDetails.error_source || '').toLowerCase() === 'customer';
	return {
		source: isUserFailure ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class CashfreeNonSeamlessClient extends IAcquirerClient {
	/**
	 * Create an order via Cashfree’s REST API and return a redirect URL.
	 * @param {string} reqId
	 * @param {object} order        // must have `trans_id`, `amount`, customer fields, `_id`
	 * @param {object} merchantInfo // unused here
	 * @param {object} credential   // must have APP_ID, SECRET_KEY, and optional SANDBOX flag
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const baseUrl = credential.BASE_URL || (credential.SANDBOX === false ? DEFAULT_LIVE_URL : DEFAULT_SANDBOX_URL);

		const url = `${baseUrl}/pg/orders`;
		const headers = {
			'Content-Type': 'application/json',
			'x-api-version': '2025-01-01',
			'x-client-id': credential.APP_ID,
			'x-client-secret': credential.SECRET_KEY,
		};

		// Build body in snake_case per latest spec :contentReference[oaicite:0]{index=0}
		const body = {
			order_id: order.trans_id,
			order_amount: Number(order.amount),
			order_currency: 'INR',
			order_note: 'Test',
			customer_details: {
				customer_id: order.trans_id,
				customer_name: `${order.customer_first_name} ${order.customer_last_name}`,
				customer_email: order.customer_email,
				customer_phone: order.customer_mobile,
			},
			order_meta: {
				return_url: `${appUrl}/core/payment/response/${order._id}`,
				notify_url: `${appUrl}/core/payment/response/${order._id}`,
			},
		};
		try {
			const resp = await axios.post(url, body, {
				headers,
				metadata: { reqId, name: AcqName.cashfree, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const { payment_session_id: sessionId } = resp.data;
			if (!sessionId) {
				throw new Error('No payment_session_id in response');
			}
			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: sessionId, temp_order_id: sessionId });

			// Cashfree's create-order API returns only a payment_session_id, not a
			// plain redirect URL. Opening the hosted checkout requires their JS SDK
			// (cashfree.checkout()) client-side, so we render a small bridge page
			// that loads the SDK and redirects the browser into Cashfree's flow.
			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'cashfree_checkout',
					form_fields: {
						sdkUrl: CASHFREE_SDK_URL,
						paymentSessionId: sessionId,
						mode: credential.SANDBOX === false ? 'production' : 'sandbox',
					},
					method: 'GET',
				},
				acquirer_type: `${AcqName.cashfree}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('Error in Cashfree createOrder:', err);
			// Genuine Cashfree error body ({ code, message, type }) is an acquirer
			// failure; exceptions/network errors with no acquirer error body are OUR_END.
			const cfError = err.response?.data;
			const hasAcquirerError = !!(cfError && (cfError.message || cfError.code));
			const failureInput = {
				source: hasAcquirerError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: cfError?.code || String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message: cfError?.message || err.message || 'Cashfree order creation failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist acquirer-wise failure classification (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: hasAcquirerError
								? { code: cfError.code || null, message: cfError.message || null, type: cfError.type || null }
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Cashfree createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				message: err.response?.data?.message || err.message,
				acquirer_down: err.isAxiosError && !err.response,
				...toStatusFailureFields(failureInput),
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					form_fields: {},
					method: 'GET',
					errormsg: 'Create Order Failed',
				},
			};
		}
	}

	/**
	 * Fetch the payment status (always) plus the refund status (optional) for an
	 * order and return both — payment_status is always present, refund_status is
	 * included only when Cashfree has refunds for the order. The returned
	 * status_code is the refund status when a refund exists, otherwise the
	 * payment status.
	 * @param {string} reqId
	 * @param {object} order      // must have trans_id
	 * @param {object} credential // must have APP_ID, SECRET_KEY, SANDBOX flag
	 */
	async statusCheck(reqId, order, credential) {
		const baseUrl = credential.BASE_URL || (credential.SANDBOX === false ? DEFAULT_LIVE_URL : DEFAULT_SANDBOX_URL);

		const headers = {
			'x-api-version': '2022-01-01',
			'x-client-id': credential.APP_ID,
			'x-client-secret': credential.SECRET_KEY,
		};

		// 1) Always fetch the payment status (GET /pg/orders/{order_id}/payments).
		let payment = null;
		try {
			const resp = await axios.get(`${baseUrl}/pg/orders/${order.trans_id}/payments`, {
				headers,
				metadata: { reqId, name: AcqName.cashfree, type: Type.nonseamless, steps: Steps.statusCheck },
			});
			const payments = Array.isArray(resp.data) ? resp.data : [];
			payment = payments[0] || null;
			if (!payment) {
				throw new Error('No payments found');
			}
		} catch (err) {
			console.error('Error in Cashfree statusCheck:', err);
			return {
				success: false,
				message: err.response?.data?.message || err.message,
				acquirer_down: err.isAxiosError && !err.response,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					form_fields: {},
					method: 'GET',
					errormsg: 'Status Check Failed',
				},
			};
		}

		// 2) Always fetch the refund status too (GET /pg/orders/{order_id}/refunds).
		//    Optional — present only when Cashfree has refunds for the order.
		const refundRecord = await Refund.findOne({ trans_id: order.trans_id }).lean();
		const refundStatus = await this.fetchRefundStatus(reqId, order, credential, refundRecord);

		// 3) Build the payment_status object (always returned).
		let failureDetails = {};
		if (CASHFREE_FAILURE_STATUSES.includes(payment.payment_status || payment.entity_status)) {
			failureDetails = toStatusFailureFields(classifyCashfreeFailure(payment));
		}
		const paymentStatusData = {
			status_code: payment.payment_status || payment.entity_status,
			acquirer_transaction_id: String(payment.cf_payment_id),
			payment_method: payment.payment_group,
			payment_id: payment.order_id,
			message: payment.payment_message || 'Cashfree Transaction',
			raw_response: payment,
			...failureDetails,
		};

		// 4) Compose the response — refund status wins when a refund exists.
		const data = {
			...paymentStatusData,
			payment_status: paymentStatusData,
		};
		if (refundStatus) {
			data.refund_status = refundStatus;
			data.status_code = refundStatus.status_code;
			data.payment_type = 'refund';
			data.message = refundStatus.message;
		}

		return { success: true, data };
	}

	/**
	 * Check the refund status for a Cashfree order (GET /pg/orders/{order_id}/refunds).
	 * Returns a normalized refund status object — or null when the refunds API
	 * errors or returns no refunds (so statusCheck falls back to the payment
	 * status). status_code is Cashfree's native refund_status (SUCCESS / PENDING /
	 * ONHOLD / CANCELLED / FAILED): those are the aqcodes the Cashfree
	 * status_mapping already contains, so the generic checkPaymentStatus layer can
	 * resolve them and surface the integration_response (incl. the complete refund
	 * data in raw_response) to the merchant.
	 * @param {string} reqId
	 * @param {object} order       // must have trans_id
	 * @param {object} credential  // must have APP_ID, SECRET_KEY, and optional BASE_URL/SANDBOX
	 * @param {object} refundRecord // optional refund record for order.trans_id (used to match acq_refund_id)
	 * @returns {Promise<object | null>}
	 */
	async fetchRefundStatus(reqId, order, credential, refundRecord) {
		//NOSONAR
		try {
			const baseUrl = credential.BASE_URL || (credential.SANDBOX === false ? DEFAULT_LIVE_URL : DEFAULT_SANDBOX_URL);
			const url = `${baseUrl}/pg/orders/${order.trans_id}/refunds`;
			const response = await axios.get(url, {
				headers: {
					'x-api-version': '2025-01-01',
					'x-client-id': credential.APP_ID,
					'x-client-secret': credential.SECRET_KEY,
				},
				metadata: {
					reqId,
					order,
					name: AcqName.cashfree,
					type: Type.nonseamless,
					steps: Steps.fetchRefunds,
					evaluateResponse: (responseData) => {
						return {
							customStatusCode: Array.isArray(responseData) ? 'SUCCESS' : 'FAIL',
						};
					},
				},
			});

			const refunds = Array.isArray(response.data) ? response.data : [];
			if (refunds.length === 0) {
				// No refunds on Cashfree side — refund_status stays optional.
				return null;
			}

			// Prefer the refund matching our persisted acq_refund_id (Cashfree
			// cf_refund_id), falling back to the most recent one.
			const matched =
				refunds.find((r) => String(r.cf_refund_id || r.refund_id) === String(refundRecord?.acq_refund_id || '')) ||
				refunds[refunds.length - 1];
			const nativeRefundStatus = matched.refund_status || 'PENDING';

			// Determine if partial refund: compare total refunded to order amount.
			const totalRefunded = refunds.reduce((sum, r) => sum + Number(r.refund_amount || 0), 0);
			const isPartial = totalRefunded < Number(order.amount);
			const mappedStatus = mapCashfreeRefundStatus(nativeRefundStatus, isPartial);

			return {
				status_code: mappedStatus,
				payment_ref: matched.cf_refund_id || matched.refund_id,
				payment_id: matched.cf_refund_id || matched.refund_id,
				refund_id: matched.cf_refund_id || matched.refund_id || '',
				payment_type: 'refund',
				message: matched.status_description || `Cashfree refund ${mappedStatus}`,
				// Complete Cashfree fetchRefundStatus response data — all refunds
				// for the order, surfaced as refund data in raw_response.
				raw_response: response.data,
			};
		} catch (error) {
			console.error('Error in Cashfree refund status check:', error);
			return null;
		}
	}

	/**
	 * Initiates a refund for a captured Cashfree order.
	 * Cashfree's refund endpoint is keyed by our own `order_id` (order.trans_id),
	 * not the acquirer's cf_payment_id, so no extra lookup is needed before
	 * calling it — unlike statusCheck which reads per-payment records.
	 * @param {string} reqId
	 * @param {object} order         // must have `trans_id`
	 * @param {object} credential    // must have APP_ID, SECRET_KEY, and optional BASE_URL/SANDBOX
	 * @param {number} refundAmount  // refund amount (in cents, converted below)
	 */
	async refund(reqId, order, credential, refundAmount) {
		const baseUrl = credential.BASE_URL || (credential.SANDBOX === false ? DEFAULT_LIVE_URL : DEFAULT_SANDBOX_URL);
		const url = `${baseUrl}/pg/orders/${order.trans_id}/refunds`;
		const headers = {
			'Content-Type': 'application/json',
			'x-api-version': '2025-01-01',
			'x-client-id': credential.APP_ID,
			'x-client-secret': credential.SECRET_KEY,
		};

		const convertedAmount = convertRefundAmount(refundAmount, AcqName.cashfree, Type.nonseamless);
		// Cashfree requires a unique alphanumeric refund_id (3-40 chars) per
		// refund attempt; reqId (a uuid) satisfies the length/charset constraint.
		const refundId = String(reqId || crypto.randomUUID())
			.replace(/[^a-zA-Z0-9]/g, '')
			.slice(0, 40);

		const body = {
			refund_amount: convertedAmount,
			refund_id: refundId,
			refund_note: `Refund for order ${order.trans_id}`,
		};

		try {
			const { data: result } = await axios.post(url, body, {
				headers,
				metadata: {
					reqId,
					order,
					name: AcqName.cashfree,
					type: Type.nonseamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						const status = responseData?.refund_status;
						if (!['SUCCESS', 'PENDING', 'CANCELLED', 'ONHOLD', 'FAILED'].includes(status)) {
							return {
								customStatusCode: StepStatus.MISSING_REFERENCE,
							};
						} else if (status === 'SUCCESS') {
							return {
								customStatusCode: StepStatus.REFUND_SUCCESS,
							};
						} else if (status === 'PENDING' || status === 'ONHOLD') {
							return {
								customStatusCode: StepStatus.REFUND_PENDING,
							};
						}
						return {
							customStatusCode: StepStatus.REFUND_FAIL,
						};
					},
				},
			});

			return this.handleRefundResult(order, result);
		} catch (err) {
			return this.handleRefundError(err);
		}
	}

	handleRefundResult(order, r) {
		if (!['SUCCESS', 'PENDING', 'CANCELLED', 'ONHOLD', 'FAILED'].includes(r?.refund_status)) {
			return {
				success: false,
				message: 'Refund request failed or missing reference in response',
				error_code: 'NO_REFERENCE',
				raw_response: r,
			};
		}

		let refundFailureDetails = {};
		if (r.refund_status === 'FAILED' || r.refund_status === 'CANCELLED') {
			refundFailureDetails = toStatusFailureFields({
				source: FAILURE_SOURCES.ACQUIRER,
				code: r.refund_status,
				message: r.status_description || `Cashfree refund ${r.refund_status.toLowerCase()}`,
				step: 'REFUND',
			});
		}

		return {
			success: true,
			status_code: this.mapRefundStatus(r.refund_status),
			refundid: r.cf_refund_id || r.refund_id,
			payment_ref: r.order_id,
			payment_id: order.trans_id,
			raw_response: r,
			payment_gateway_response: {
				supplier_id: r.cf_payment_id || '',
				sub_supplier_id: '',
				created: r.created_at || '',
			},
			...refundFailureDetails,
		};
	}

	mapRefundStatus(status) {
		switch (status) {
			case 'FAILED':
			case 'CANCELLED':
				return 'REFUND_FAILED';
			case 'PENDING':
			case 'ONHOLD':
				return 'REFUND_PENDING';
			case 'SUCCESS':
				return 'REFUNDED';
			default:
				return status;
		}
	}

	handleRefundError(err) {
		console.error('Error in Cashfree refund:', err.response?.data || err.message);
		const cfError = err.response?.data;
		const message = cfError?.message || err.message || 'Unknown Cashfree refund error';
		const acquirerDown = Boolean(err.isAxiosError && !err.response);

		return {
			success: false,
			message,
			acquirer_down: acquirerDown,
			error_code: cfError?.code || err.response?.status || 'UNKNOWN_ERROR',
			raw_response: cfError || {},
			...toStatusFailureFields({
				source: acquirerDown ? FAILURE_SOURCES.OUR_END : FAILURE_SOURCES.ACQUIRER,
				code: cfError?.code || String(err.response?.status || 'REFUND_EXCEPTION'),
				message,
				step: 'REFUND',
			}),
		};
	}
}

module.exports = { CashfreeNonSeamlessClient };
