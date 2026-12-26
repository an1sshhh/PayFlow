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

// AlePay (Vietnam, installment / card redirect) non-seamless client.
//
// Flow: createOrder POSTs a payment request to AlePay and redirects the
// customer to the returned `checkoutUrl`. AlePay redirects back to our
// response URL; statusCheck queries the transaction by orderCode.
//
// TODO(go-live) — public AlePay docs are THIN; ALL of the following are
// UNVERIFIED and must be confirmed against the merchant's AlePay
// integration pack before enabling live traffic:
// - BASE_URL: prod `https://api.alepay.vn`, sandbox `https://sandbox.alepay.vn`,
//   v2 `https://okia.alepay.vn` — which host + path prefix applies is UNVERIFIED.
// - Credential names TOKEN_KEY / CHECKSUM_KEY (AlePay may also issue a separate
//   ENCRYPT_KEY).
// - **CRITICAL**: AlePay documentation indicates the request body may need to be
//   AES-encrypted with an encrypt key (and/or the checksum computed over the
//   encrypted blob). This client currently sends plain JSON with an
//   HMAC-SHA256 `checksum` over the sorted `key=value` pairs joined by `&`
//   (excluding `checksum` itself), keyed by CHECKSUM_KEY. The exact
//   encryption/signature scheme, endpoint paths (`/request-payment`,
//   `/get-transaction-info`, `/refund`) and response shapes
//   (`{ code: '000', data: { checkoutUrl } }`) are UNVERIFIED.
// - Amount is sent as an integer (VND has no minor units); `refundAmount`
//   conversion via convertRefundAmount must be re-checked for VND.
// - The error-code table (user-cancel codes, checksum-error codes) and the
//   transaction status strings are UNVERIFIED.
// Seamless mode is not applicable — AlePay is a hosted redirect gateway.

const DEFAULT_BASE_URL = 'https://api.alepay.vn';

// Transaction outcomes — UNVERIFIED, confirm against AlePay's status table.
const ALEPAY_SUCCESS_CODE = '000';
const ALEPAY_SUCCESS_STATUSES = ['000', 'SUCCESS', 'COMPLETED'];
const ALEPAY_PENDING_STATUSES = ['PENDING', 'PROCESSING', 'WAITING'];
const ALEPAY_USER_CANCEL_STATUSES = ['CANCEL', 'CANCELED', 'CANCELLED', 'USER_CANCEL'];
// Checksum/signature/token validation failures are our integration's fault.
const ALEPAY_OUR_END_PATTERN = /checksum|signature|invalid\s*token|token\s*key/i;

/**
 * Builds the partial failure input for a failed AlePay payload (create-order
 * rejection, transaction-info status, or webhook data). AlePay result codes
 * are proprietary (not ISO 8583) so an explicit message is always passed.
 * Customer cancellation on the hosted page maps to USER; checksum/token
 * validation errors map to OUR_END; everything else is ACQUIRER. Callers
 * override `step` (CREATE_ORDER / STATUS_CHECK / WEBHOOK) as appropriate.
 * Code '000' means success and is never passed here.
 * @param {object} payload - AlePay response/webhook payload ({ code, errorCode, status, cancel, message, errorDescription, errorMessage })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAlepayFailure(payload = {}) {
	const code = payload.errorCode || payload.code || payload.status || null;
	const message = payload.errorDescription || payload.errorMessage || payload.message || null;
	const statusText = String(payload.status || code || '').toUpperCase();
	const isUserCancel =
		payload.cancel === true || payload.cancel === 'true' || ALEPAY_USER_CANCEL_STATUSES.includes(statusText);
	let source = FAILURE_SOURCES.ACQUIRER;
	if (isUserCancel) {
		source = FAILURE_SOURCES.USER;
	} else if (ALEPAY_OUR_END_PATTERN.test(String(message || ''))) {
		source = FAILURE_SOURCES.OUR_END;
	}
	let fallbackMessage = `AlePay payment failed (${code || 'FAILED'})`;
	if (source === FAILURE_SOURCES.USER) {
		fallbackMessage = 'Payment cancelled by customer on AlePay page';
	}
	return {
		source,
		code,
		message: message || fallbackMessage,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class AlepayNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.alepay, Type.nonseamless);
	}

	/**
	 * Creates an AlePay payment request and redirects the customer to the
	 * hosted `checkoutUrl`.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { TOKEN_KEY, CHECKSUM_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!TOKEN_KEY || !CHECKSUM_KEY) {
			await this._persistCreateOrderFailure(order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'MISSING_CREDENTIALS',
				message: 'Missing required AlePay credentials',
			});
			return this._createErrorResponse('AlePay configuration error');
		}

		const billing = order.billing_details || {};
		const returnUrl = `${appUrl}/core/payment/response/${order._id}`;
		const payload = {
			tokenKey: TOKEN_KEY,
			orderCode: order.trans_id,
			amount: Math.round(Number(order.amount)),
			currency: 'VND',
			orderDescription: order.desc || order.ord_title || order.trans_id,
			totalItem: 1,
			returnUrl,
			cancelUrl: returnUrl,
			buyerName: billing.name || `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim(),
			buyerEmail: billing.email || order.customer_email || '',
			buyerPhone: billing.phone || order.customer_mobile || '',
		};
		payload.checksum = this._computeChecksum(payload, CHECKSUM_KEY);

		try {
			const response = await axios.post(`${baseUrl}/request-payment`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.alepay, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const checkoutUrl = resp.data?.checkoutUrl;

			if (resp.code === ALEPAY_SUCCESS_CODE && checkoutUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: order.trans_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: checkoutUrl,
						form_fields: { orderCode: order.trans_id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.alepay}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but did not return a checkout URL.
			await this._persistCreateOrderFailure(order, {
				...classifyAlepayFailure(resp),
				step: FAILURE_STEPS.CREATE_ORDER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			console.error('Error in createOrder alepay_nonseamless', errBody || e.message);
			let failureInput = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message: e.message || 'AlePay order creation error',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			if (errBody) {
				failureInput = { ...classifyAlepayFailure(errBody), step: FAILURE_STEPS.CREATE_ORDER };
			}
			await this._persistCreateOrderFailure(order, failureInput);
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Fetches the transaction status by orderCode.
	 * TODO(go-live): endpoint (`/get-transaction-info`), request shape (signed
	 * by orderCode) and response shape are UNVERIFIED.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { TOKEN_KEY, CHECKSUM_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			if (!TOKEN_KEY || !CHECKSUM_KEY) {
				return this._statusFailure('FAILED', 'AlePay configuration error', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required AlePay credentials',
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			const payload = { tokenKey: TOKEN_KEY, orderCode: order.trans_id };
			payload.checksum = this._computeChecksum(payload, CHECKSUM_KEY);

			const response = await axios.post(`${baseUrl}/get-transaction-info`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.alepay, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			if (resp.code !== ALEPAY_SUCCESS_CODE) {
				// Lookup itself rejected (bad checksum/token or unknown order).
				return {
					success: false,
					data: {
						status_code: resp.code || 'FAILED',
						payment_ref: order.trans_id,
						payment_id: '',
						raw_response: resp,
						...toStatusFailureFields({ ...classifyAlepayFailure(resp), step: FAILURE_STEPS.STATUS_CHECK }),
					},
				};
			}

			const txn = resp.data || {};
			const status = String(txn.status || txn.transactionStatus || '').toUpperCase();
			const paymentId = txn.transactionCode || '';
			if (paymentId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: paymentId });
			}

			const isSuccess = ALEPAY_SUCCESS_STATUSES.includes(status);
			const isPending = ALEPAY_PENDING_STATUSES.includes(status);
			let failureDetails = {};
			if (!isSuccess && !isPending) {
				// Terminal failure — classify (USER on hosted-page cancel).
				failureDetails = toStatusFailureFields(classifyAlepayFailure(txn));
			}

			return {
				success: isSuccess,
				data: {
					status_code: status || 'UNKNOWN',
					payment_ref: order.trans_id,
					payment_id: paymentId,
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('AlePay statusCheck error:', error.message);
			const failureSource = error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END;
			return this._statusFailure('ERROR', error.message, order, {
				source: failureSource,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'AlePay status check failed',
				step: FAILURE_STEPS.STATUS_CHECK,
			});
		}
	}

	/**
	 * Refunds (or cancels) an AlePay transaction.
	 * TODO(go-live): the refund/cancel endpoint, request shape and whether
	 * partial refunds are supported are UNVERIFIED. `convertRefundAmount`
	 * behaviour for VND (no minor units) must be confirmed.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { TOKEN_KEY, CHECKSUM_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			if (!TOKEN_KEY || !CHECKSUM_KEY) {
				return {
					success: false,
					status_code: 'REFUND_MISSING_CREDENTIALS',
					message: 'Missing required AlePay credentials',
				};
			}
			const paymentId = order.acquirer_transaction_id;
			if (!paymentId) {
				return {
					success: false,
					status_code: 'REFUND_NO_PAYMENT_ID',
					message: 'Missing AlePay transaction code for refund',
				};
			}

			const payload = {
				tokenKey: TOKEN_KEY,
				transactionCode: paymentId,
				amount: Math.round(Number(convertRefundAmount(refundAmount, AcqName.alepay, Type.nonseamless))),
				reason: `Refund for order ${order.merchant_order_token || order.trans_id}`,
			};
			payload.checksum = this._computeChecksum(payload, CHECKSUM_KEY);

			const response = await axios.post(`${baseUrl}/refund`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.alepay, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const isSuccess = resp.code === ALEPAY_SUCCESS_CODE;
			let statusCode = 'REFUND_FAILED';
			let message = resp.errorDescription || resp.message || 'Refund failed';
			if (isSuccess) {
				statusCode = 'REFUND_INITIATED';
				message = 'Refund initiated';
			}
			return {
				success: isSuccess,
				status_code: statusCode,
				payment_ref: resp.data?.refundCode || paymentId,
				payment_id: paymentId,
				message,
				raw_response: resp,
			};
		} catch (error) {
			console.error('AlePay refund error:', error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	/**
	 * Verifies an AlePay webhook/callback by recomputing the checksum over the
	 * posted fields (excluding `checksum` itself) and classifies failures.
	 * TODO(go-live): the callback field names (orderCode / transactionCode /
	 * status / errorCode / cancel / checksum) and the checksum scheme are
	 * UNVERIFIED.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { CHECKSUM_KEY } = credential || {};
			const data = webhookData || {};
			if (!CHECKSUM_KEY) {
				return { success: false, message: 'Missing AlePay CHECKSUM_KEY for webhook verification' };
			}

			const receivedChecksum = data.checksum ? String(data.checksum) : '';
			const computedChecksum = this._computeChecksum(data, CHECKSUM_KEY);
			// timingSafeEqual throws on length mismatch, so length-check first.
			const verified =
				receivedChecksum.length === computedChecksum.length &&
				crypto.timingSafeEqual(Buffer.from(receivedChecksum), Buffer.from(computedChecksum));

			if (!verified) {
				return { success: false, verified: false, message: 'AlePay webhook checksum verification failed' };
			}

			const status = String(data.status || data.errorCode || '').toUpperCase();
			const isSuccess = ALEPAY_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields({ ...classifyAlepayFailure(data), step: FAILURE_STEPS.WEBHOOK });
			}

			return {
				success: true,
				verified: true,
				data: {
					status_code: status,
					payment_ref: data.orderCode || '',
					payment_id: data.transactionCode || '',
					raw_response: data,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('AlePay webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * HMAC-SHA256 (hex) over the sorted `key=value` pairs joined by `&`,
	 * excluding `checksum` itself, keyed by CHECKSUM_KEY.
	 * TODO(go-live): AlePay's exact checksum/AES scheme is UNVERIFIED — the
	 * body may need AES encryption with a separate encrypt key instead.
	 * Never log the key material.
	 */
	_computeChecksum(data, checksumKey) {
		const signable = Object.keys(data)
			.filter((key) => key !== 'checksum')
			.sort()
			.map((key) => `${key}=${data[key]}`)
			.join('&');
		return crypto.createHmac('sha256', checksumKey).update(signable).digest('hex');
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
				payment_id: '',
				...toStatusFailureFields(failureInput),
			},
		};
	}

	async _persistCreateOrderFailure(order, failureInput) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{
					failure_reason: normalizeFailure({
						...failureInput,
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist AlePay createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { AlepayNonSeamlessClient };
