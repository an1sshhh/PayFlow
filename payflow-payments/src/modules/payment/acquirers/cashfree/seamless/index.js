const config = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	describeIso8583,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Cashfree terminal failure payment statuses (payment_status / entity_status).
const CASHFREE_FAILURE_STATUSES = ['FAILED', 'USER_DROPPED', 'CANCELLED', 'VOID', 'EXPIRED'];
// Statuses where Cashfree says the customer abandoned/cancelled the payment.
const CASHFREE_USER_STATUSES = ['USER_DROPPED', 'CANCELLED'];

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

class CashfreeSeamlessClient extends IAcquirerClient {
	/**
	 * Create a Cashfree order
	 * @param {string} reqId - Request identifier
	 * @param {object} ord_data - Order payload
	 * @param {object} credential - Merchant credentials
	 */
	async createOrder(reqId, ord_data, merchantInfo, credential) {
		try {
			const url = `${credential.URL}/pg/orders`;
			const response = await axios.post(url, ord_data, {
				headers: {
					'Content-Type': 'application/json',
					'x-api-version': '2025-01-01',
					'x-client-id': credential.APP_ID,
					'x-client-secret': credential.SECRET_KEY,
				},
				metadata: {
					reqId,
					name: AcqName.cashfree,
					type: Type.seamless,
					steps: Steps.createOrder,
				},
			});
			return response.data;
		} catch (e) {
			console.error(e);
			// Genuine Cashfree error body ({ code, message, type }) is an acquirer
			// failure; exceptions/network errors with no acquirer error body are OUR_END.
			const cfError = e.response?.data;
			const hasAcquirerError = !!(cfError && (cfError.message || cfError.code));
			// Identify the order: the generic S2S layer passes the order doc (has
			// `_id`); processTransaction passes the built Cashfree payload where
			// `order_id` is our trans_id. Skip the write when neither is present.
			let orderFilter = null;
			if (ord_data?._id) {
				orderFilter = { _id: ord_data._id };
			} else if (ord_data?.order_id) {
				orderFilter = { trans_id: ord_data.order_id };
			}
			if (orderFilter) {
				// Persist acquirer-wise failure classification (additive — status
				// flow unchanged; the return shape stays '' for the internal flow).
				try {
					await Order.updateOne(orderFilter, {
						failure_reason: normalizeFailure({
							source: hasAcquirerError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
							code: cfError?.code || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: cfError?.message || e.message || 'Cashfree order creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: hasAcquirerError
								? { code: cfError.code || null, message: cfError.message || null, type: cfError.type || null }
								: null,
						}),
					});
				} catch (_dbErr) {
					console.error('Failed to persist Cashfree createOrder failure_reason to DB:', _dbErr);
				}
			}
			return '';
		}
	}

	/**
	 * Pay a Cashfree order
	 * @param {string} reqId
	 * @param {object} payData
	 * @param {object} credential
	 * @param {object} orderResponse
	 */
	async payOrder(reqId, payData, credential, orderResponse) {
		try {
			const url = `${credential.URL}/pg/orders/${orderResponse.cf_order_id}/payments`;
			const response = await axios.post(url, payData, {
				headers: {
					'Content-Type': 'application/json',
					'x-api-version': '2025-01-01',
					'x-client-id': credential.APP_ID,
					'x-client-secret': credential.SECRET_KEY,
					'x-request-id': reqId,
				},
				metadata: {
					reqId,
					name: AcqName.cashfree,
					type: Type.seamless,
					steps: Steps.payOrder,
				},
			});
			return response.data;
		} catch (e) {
			console.error(e);
			// This is the actual authorization attempt — a genuine Cashfree error
			// body is an ACQUIRER decline; network/our exceptions are OUR_END.
			const cfError = e.response?.data;
			const hasAcquirerError = !!(cfError && (cfError.message || cfError.code));
			if (orderResponse?.order_id) {
				// Persist acquirer-wise failure classification (additive — status
				// flow unchanged; the return shape stays '' for the internal flow).
				try {
					await Order.updateOne(
						{ trans_id: orderResponse.order_id },
						{
							failure_reason: normalizeFailure({
								source: hasAcquirerError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
								code: cfError?.code || String(e.response?.status || 'PAY_ORDER_EXCEPTION'),
								message: cfError?.message || e.message || 'Cashfree payment failed',
								step: FAILURE_STEPS.AUTHORIZATION,
								raw: hasAcquirerError
									? { code: cfError.code || null, message: cfError.message || null, type: cfError.type || null }
									: null,
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist Cashfree payOrder failure_reason to DB:', _dbErr);
				}
			}
			return '';
		}
	}

	/**
	 * Fetch the payment status (always) plus the refund status (optional) for an
	 * order and return both — payment_status is always present, refund_status is
	 * included only when Cashfree has refunds for the order. The returned
	 * status_code is the refund status when a refund exists, otherwise the
	 * payment status.
	 */
	async statusCheck(reqId, order, credential) {
		// 1) Always fetch the payment status (GET /pg/orders/{order_id}/payments).
		let payment = null;
		try {
			const url = `${credential.URL}/pg/orders/${order.trans_id}/payments`;
			const response = await axios.get(url, {
				headers: {
					'x-api-version': '2025-01-01',
					'x-client-id': credential.APP_ID,
					'x-client-secret': credential.SECRET_KEY,
					'x-request-id': reqId,
				},
				metadata: {
					reqId,
					order,
					name: AcqName.cashfree,
					type: Type.seamless,
					steps: Steps.statusCheck,
				},
			});

			payment = response.data;
			if (!payment) {
				throw new Error('No payments found');
			}
		} catch (e) {
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: e.response?.data?.message || 'Status check failed',
					raw_response: e.response?.data || { error: e.message },
				},
			};
		}

		// 2) Always fetch the refund status too (GET /pg/orders/{order_id}/refunds).
		//    Optional — present only when Cashfree has refunds for the order.
		const refundRecord = await Refund.findOne({ trans_id: order.trans_id }).lean();
		const refundStatus = await this.fetchRefundStatus(reqId, order, credential, refundRecord);

		// 3) Build the payment_status object (always returned).
		let failureDetails = {};
		if (CASHFREE_FAILURE_STATUSES.includes(payment.payment_status)) {
			failureDetails = toStatusFailureFields(classifyCashfreeFailure(payment));
		}
		const paymentStatusData = {
			status_code: payment.payment_status,
			payment_ref: payment.cf_payment_id,
			payment_type: payment.payment_group,
			payment_id: payment.order_id,
			message: payment.payment_message,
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
	 * @param {object} credential  // must have APP_ID, SECRET_KEY, URL
	 * @param {object} refundRecord // optional refund record for order.trans_id (used to match acq_refund_id)
	 * @returns {Promise<object | null>}
	 */
	async fetchRefundStatus(reqId, order, credential, refundRecord) {
		//NOSONAR
		try {
			const url = `${credential.URL}/pg/orders/${order.trans_id}/refunds`;
			const response = await axios.get(url, {
				headers: {
					'x-api-version': '2025-01-01',
					'x-client-id': credential.APP_ID,
					'x-client-secret': credential.SECRET_KEY,
					'x-request-id': reqId,
				},
				metadata: {
					reqId,
					order,
					name: AcqName.cashfree,
					type: Type.seamless,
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
	 * Build and process a transaction
	 */
	async processTransaction(reqId, order, merchantInfo, credential) {
		// Construct payload based on payment type
		let ord_data = {};
		let payData = {};
		const amt = Number(order.amount) * 100;
		const baseUrl = config.location + '/core/payment/response/' + order._id;

		switch (order.payment_method_details.type) {
			case 'UPI':
				ord_data = {
					order_id: order.trans_id,
					order_amount: amt,
					order_currency: order.curr_code.toUpperCase(),
					order_note: 'Additional order info',
					customer_details: {
						customer_id: order.merchant_order_token,
						customer_name: order.customer_first_name + ' ' + order.customer_last_name,
						customer_email: order.customer_email,
						customer_phone: order.customer_mobile,
					},
					order_meta: {
						return_url: `${baseUrl}?order_id={order_id}&order_token={order_token}`,
						notify_url: `${baseUrl}/webhook.php`,
					},
				};
				payData = {
					order_token: null, // filled after createOrder
					payment_method: { upi: { channel: 'link', upi_id: order.payment_method_details.upi.vpa } },
				};
				break;
			case 'NETBANKING':
				ord_data = {
					order_id: order.trans_id,
					order_amount: amt,
					order_currency: order.curr_code.toUpperCase(),
					order_note: 'Additional order info',
					customer_details: {
						customer_id: order.merchant_order_token,
						customer_name: order.customer_first_name + ' ' + order.customer_last_name,
						customer_email: order.customer_email,
						customer_phone: order.customer_mobile,
					},
					order_meta: {
						return_url: baseUrl,
						notify_url: `${baseUrl}/webhook.php`,
					},
				};
				payData = {
					order_token: null,
					payment_method: {
						netbanking: {
							channel: 'link',
							netbanking_bank_code: Number(
								merchantInfo.services.banks.methods[order.payment_method_details.bank_code].mopcode
							),
							netbanking_bank_name: order.payment_method_details.bank_code,
						},
					},
				};
				break;
			case 'WL':
				ord_data = {
					order_id: order.trans_id,
					order_amount: amt,
					order_currency: order.curr_code.toUpperCase(),
					order_note: 'Additional order info',
					customer_details: {
						customer_id: order.merchant_order_token,
						customer_name: order.customer_first_name + ' ' + order.customer_last_name,
						customer_email: order.customer_email,
						customer_phone: order.customer_mobile,
					},
					order_meta: {
						return_url: baseUrl,
						notify_url: `${baseUrl}/webhook.php`,
					},
				};
				payData = {
					order_token: null,
					payment_method: {
						app: { channel: 'link', provider: order.payment_method_details.provider, phone: order.customer_mobile },
					},
				};
				break;
			default:
				ord_data = {
					order_id: order.trans_id,
					order_amount: amt,
					order_currency: order.curr_code.toUpperCase(),
					order_note: 'Additional order info',
					customer_details: {
						customer_id: order.merchant_order_token,
						customer_name: order.customer_first_name + ' ' + order.customer_last_name,
						customer_email: order.customer_email,
						customer_phone: order.customer_mobile,
					},
					order_meta: {
						return_url: baseUrl,
						notify_url: `${baseUrl}/webhook.php`,
					},
					payment_option: 'card',
					card: {
						number: order.payment_method_details.card_details.card_number,
						expiry_month: order.payment_method_details.card_details.exp_date.split('/')[0],
						expiry_year: '20' + order.payment_method_details.card_details.exp_date.split('/')[1],
						cvv: order.payment_method_details.card_details.card_cvv,
						name: order.payment_method_details.card_details.card_holder_name,
					},
				};
				payData = {
					order_token: null,
					payment_method: {
						card: {
							channel: 'link',
							card_number: ord_data.card.number,
							card_holder_name: ord_data.card.name,
							card_expiry_mm: ord_data.card.expiry_month,
							card_expiry_yy: ord_data.card.expiry_year.slice(-2),
							card_cvv: ord_data.card.cvv,
						},
					},
				};
		}

		try {
			// 1) Create order
			const orderResData = await this.createOrder(reqId, ord_data, credential);
			// 2) Attach token
			payData.order_token = orderResData.order_token;
			// 3) Pay order
			const payOrderRes = await this.payOrder(reqId, payData, credential, orderResData);

			if (payOrderRes) {
				const urlKey = payOrderRes.payment_method === 'upi' ? 'payload.default' : 'url';
				return {
					status: true,
					type: viewTypes.REDIRECT,
					action_url: payOrderRes.data[urlKey],
				};
			} else {
				// createOrder / payOrder swallow their own errors (returning '')
				// and persist the specific acquirer failure_reason themselves — no
				// DB write here, so a generic OUR_END does not clobber a richer
				// ACQUIRER decline. Flat fields are still spread for callers that
				// rebuild failure_reason from the return object.
				const failedStep = orderResData ? FAILURE_STEPS.AUTHORIZATION : FAILURE_STEPS.CREATE_ORDER;
				return {
					status: false,
					type: viewTypes.RENDER,
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: orderResData ? 'PAY_ORDER_FAILED' : 'CREATE_ORDER_FAILED',
						message: 'Payment processing failed',
						step: failedStep,
					}),
					render_data: { view_name: 'error', message: 'Payment processing failed' },
				};
			}
		} catch (e) {
			// Genuine Cashfree error body is an acquirer failure; exceptions in
			// our own orchestration (the helpers swallow axios errors) are OUR_END.
			const cfError = e.response?.data;
			const hasAcquirerError = !!(cfError && (cfError.message || cfError.code));
			const failureInput = {
				source: hasAcquirerError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: cfError?.code || 'PROCESS_TRANSACTION_EXCEPTION',
				message: cfError?.message || e.message || 'Cashfree payment failed',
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
				console.error('Failed to persist Cashfree processTransaction failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				...toStatusFailureFields(failureInput),
				render_data: { view_name: 'error', message: e.response?.data?.message || 'Cashfree payment failed' },
			};
		}
	}
}

module.exports = { CashfreeSeamlessClient };
