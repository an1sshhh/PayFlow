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

// OnePay (Vietnam) hosted-page non-seamless client — MIGS-style vpc_* scheme.
//
// Flow: createOrder builds a signed vpc_* querystring and redirects (GET) the
// customer to OnePay's hosted payment page. OnePay redirects back to our
// response URL with the vpc_* result fields (incl. vpc_SecureHash), which
// statusCheck verifies and maps. The IPN webhook carries the same vpc_* fields
// and is verified the same way. Refunds use a signed vpc_Command=refund call.
//
// TODO(go-live) — verify against the OnePay onboarding pack before live traffic:
// - BASE_URL: sandbox `https://mtf.onepay.vn` / prod `https://onepay.vn`; the
//   INTERNATIONAL gateway uses the `/vpcpay/` path while DOMESTIC (ATM/internal
//   cards) uses `/onecomm-pay/vpc.op` — this client defaults to the domestic
//   path (`ONEPAY_PAY_PATH`).
// - Credential names: ACCESS_CODE / MERCHANT_ID / HASH_SECRET.
// - vpc_SecureHash algorithm: HMAC-SHA256 over the ASC-sorted `key=value&...`
//   string of vpc_*/user_* fields, keyed by the HEX-DECODED HASH_SECRET
//   (MIGS convention), hex digest UPPERCASE. Confirm the hex-decode of the key.
// - Amounts are VND minor-less ×100 (vpc_Amount = amount * 100, no decimals).
// - vpc_TxnResponseCode table ('0' approved, '99' customer cancel) and the
//   refund/queryDR endpoint + any extra vpc_User/vpc_Password refund creds.
// - Seamless (S2S card) mode is NOT applicable — OnePay is redirect-only here.

const DEFAULT_BASE_URL = 'https://mtf.onepay.vn';
const ONEPAY_PAY_PATH = '/onecomm-pay/vpc.op';

// OnePay vpc_TxnResponseCode values that indicate the customer cancelled or
// abandoned the hosted payment page.
const ONEPAY_USER_CANCEL_CODES = ['99'];

// OnePay/MIGS vpc_TxnResponseCode descriptions (proprietary, not ISO 8583).
// TODO(go-live): verify the full table from the OnePay integration guide.
const ONEPAY_RESPONSE_MESSAGES = {
	1: 'Bank declined the transaction',
	2: 'Bank declined — issuer rejected the transaction',
	3: 'No response from the issuing bank',
	4: 'Expired card — invalid expiry date',
	5: 'Insufficient funds',
	6: 'Error communicating with the issuing bank',
	7: 'Payment server processing error',
	8: 'Card type not supported',
	9: 'Card issuer declined the transaction',
	99: 'Payment cancelled by customer on OnePay page',
	B: '3-D Secure authentication failed',
	F: '3-D Secure authentication failed',
};

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * OnePay vpc_* payload (redirect callback or IPN webhook). vpc_TxnResponseCode
 * '99' is a customer cancellation on the hosted page (USER); every other
 * non-'0' code is an acquirer-side decline (ACQUIRER). Step is '3DS' when the
 * failure is authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} payload - OnePay vpc_* response object
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyOnepayFailure(payload = {}) {
	const code = payload.vpc_TxnResponseCode != null ? String(payload.vpc_TxnResponseCode) : null;
	const mappedMessage = code != null ? ONEPAY_RESPONSE_MESSAGES[code] : null;
	const message = payload.vpc_Message || mappedMessage || 'OnePay payment failed';
	const isUserCancel = ONEPAY_USER_CANCEL_CODES.includes(code);
	const is3dsFailure = ['B', 'F'].includes(code) || /3-?d(s|\s?secure)|authenticat|otp/i.test(message);
	let step = FAILURE_STEPS.AUTHORIZATION;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	}
	return {
		source: isUserCancel ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step,
	};
}

class OnepayNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.onepay, Type.nonseamless);
	}

	/**
	 * Builds the signed OnePay hosted-page URL and redirects the customer.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { ACCESS_CODE, MERCHANT_ID, HASH_SECRET } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!ACCESS_CODE || !MERCHANT_ID || !HASH_SECRET) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required OnePay credentials');
			return this._createErrorResponse('OnePay configuration error');
		}

		try {
			const params = {
				vpc_Version: '2',
				vpc_Command: 'pay',
				vpc_AccessCode: ACCESS_CODE,
				vpc_Merchant: MERCHANT_ID,
				vpc_MerchTxnRef: order.trans_id,
				vpc_OrderInfo: order.desc,
				// VND has no minor unit; OnePay still expects the amount ×100.
				vpc_Amount: String(Math.round(Number(order.amount) * 100)),
				vpc_ReturnURL: `${appUrl}/core/payment/response/${order._id}`,
				vpc_Currency: 'VND',
				vpc_Locale: 'vn',
				vpc_TicketNo: order.customer_ip || '127.0.0.1',
			};

			const secureHash = this._computeSecureHash(params, HASH_SECRET);
			const query = new URLSearchParams(params);
			query.append('vpc_SecureHash', secureHash);
			const actionUrl = `${baseUrl}${ONEPAY_PAY_PATH}?${query.toString()}`;

			await Order.updateOne({ _id: order._id }, { temp_order_id: params.vpc_MerchTxnRef });

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.REDIRECT,
				render_data: {
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: actionUrl,
					form_fields: { vpc_MerchTxnRef: params.vpc_MerchTxnRef },
					method: 'GET',
				},
				acquirer_type: `${AcqName.onepay}_${Type.nonseamless}`,
			};
		} catch (e) {
			// createOrder never contacts OnePay (redirect is browser-side), so any
			// exception here is on our end.
			console.error('Error in createOrder onepay_nonseamless', e.message);
			await this._persistCreateOrderFailure(
				order,
				'CREATE_ORDER_EXCEPTION',
				e.message || 'OnePay transaction creation failed'
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Verifies the vpc_SecureHash on the redirect callback data and maps
	 * vpc_TxnResponseCode ('0' = approved) to the payment status.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { HASH_SECRET } = credential;
			const callback = order.callbackdata || {};

			if (!callback.vpc_TxnResponseCode && !callback.vpc_SecureHash) {
				return this._statusFailure('FAILED', 'No response data received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No response data received from OnePay',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			if (!this._verifySecureHash(callback, HASH_SECRET)) {
				return this._statusFailure('FAILED', 'Secure hash verification failed', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'HASH_MISMATCH',
					message: 'OnePay secure hash verification failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const responseCode = String(callback.vpc_TxnResponseCode);
			const transactionNo = callback.vpc_TransactionNo || '';

			if (transactionNo) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: transactionNo });
			}

			const isSuccess = responseCode === '0';
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyOnepayFailure(callback));

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: responseCode,
					payment_ref: callback.vpc_MerchTxnRef || order.trans_id,
					payment_id: transactionNo,
					raw_response: callback,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('OnePay statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'OnePay status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Verifies an OnePay IPN webhook (same signed vpc_* fields as the redirect)
	 * and updates the order status.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const data = webhookData || {};
			const { HASH_SECRET } = credential || {};

			if (!data.vpc_MerchTxnRef) {
				throw new Error('Missing vpc_MerchTxnRef in webhook data');
			}
			if (!this._verifySecureHash(data, HASH_SECRET)) {
				return { status: false, message: 'OnePay webhook secure hash verification failed', raw_response: data };
			}

			const responseCode = String(data.vpc_TxnResponseCode);
			let status_code = 'FAIL';
			if (responseCode === '0') {
				status_code = 'CAPTURED';
			}

			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: data.vpc_TransactionNo || '',
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyOnepayFailure(data);
				let step = FAILURE_STEPS.WEBHOOK;
				if (failureInput.step === FAILURE_STEPS.THREE_DS) {
					step = FAILURE_STEPS.THREE_DS;
				}
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					step,
					raw: {
						vpc_TxnResponseCode: data.vpc_TxnResponseCode || null,
						vpc_Message: data.vpc_Message || null,
						vpc_TransactionNo: data.vpc_TransactionNo || null,
					},
				});
			}
			const order = await Order.findOneAndUpdate({ temp_order_id: data.vpc_MerchTxnRef }, webhookUpdate, {
				new: true,
			});

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: data.vpc_TransactionNo || '',
				req_body: webhookData,
				acqName: `${AcqName.onepay}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('OnePay webhook error:', err.message);
			return { status: false, message: err.message, raw_response: webhookData };
		}
	}

	/**
	 * Issues a signed OnePay refund (vpc_Command=refund) against the captured
	 * transaction. TODO(go-live): confirm the refund endpoint path and whether
	 * the merchant account needs separate vpc_User/vpc_Password refund creds.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { ACCESS_CODE, MERCHANT_ID, HASH_SECRET } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			if (!ACCESS_CODE || !MERCHANT_ID || !HASH_SECRET) {
				return { success: false, status_code: 'REFUND_CONFIG_ERROR', message: 'Missing required OnePay credentials' };
			}
			if (!order.acquirer_transaction_id) {
				return {
					success: false,
					status_code: 'REFUND_NO_PAYMENT_ID',
					message: 'Missing OnePay transaction number for refund',
				};
			}

			const amount = convertRefundAmount(refundAmount, AcqName.onepay, Type.nonseamless);
			const params = {
				vpc_Version: '2',
				vpc_Command: 'refund',
				vpc_AccessCode: ACCESS_CODE,
				vpc_Merchant: MERCHANT_ID,
				vpc_MerchTxnRef: `${order.trans_id}-R${crypto.randomInt(1000, 10000)}`,
				vpc_TransNo: order.acquirer_transaction_id,
				vpc_Amount: String(Math.round(Number(amount))),
			};
			params.vpc_SecureHash = this._computeSecureHash(params, HASH_SECRET);

			const response = await axios.post(`${baseUrl}${ONEPAY_PAY_PATH}`, new URLSearchParams(params).toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.onepay, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			// OnePay answers refund/queryDR calls with a urlencoded vpc_* body.
			const resp = typeof response.data === 'string' ? this._queryStringToObject(response.data) : response.data || {};
			const responseCode = String(resp.vpc_TxnResponseCode || '');

			if (responseCode === '0') {
				return {
					success: true,
					status_code: responseCode,
					payment_ref: resp.vpc_MerchTxnRef || params.vpc_MerchTxnRef,
					payment_id: resp.vpc_TransactionNo || order.acquirer_transaction_id,
					raw_response: resp,
				};
			}
			return {
				success: false,
				status_code: responseCode || 'REFUND_FAILED',
				message: resp.vpc_Message || ONEPAY_RESPONSE_MESSAGES[responseCode] || 'OnePay refund failed',
				raw_response: resp,
			};
		} catch (error) {
			console.error('OnePay refund error:', error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Computes the OnePay/MIGS vpc_SecureHash: HMAC-SHA256 over the ASC-sorted
	 * `key=value&...` string of non-empty vpc_-/user_-prefixed fields
	 * (excluding the hash fields themselves), keyed by the hex-decoded
	 * HASH_SECRET, hex digest UPPERCASE. Never logs the secret.
	 * @param {object} params - vpc_* request/response fields
	 * @param {string} hashSecret - Hex-encoded merchant hash secret
	 * @returns {string} Uppercase hex HMAC-SHA256 digest
	 */
	_computeSecureHash(params, hashSecret) {
		const signable = Object.keys(params)
			.filter(
				(key) =>
					(key.startsWith('vpc_') || key.startsWith('user_')) &&
					key !== 'vpc_SecureHash' &&
					key !== 'vpc_SecureHashType' &&
					params[key] != null &&
					String(params[key]).length > 0
			)
			.sort()
			.map((key) => `${key}=${params[key]}`)
			.join('&');
		return crypto.createHmac('sha256', Buffer.from(hashSecret, 'hex')).update(signable).digest('hex').toUpperCase();
	}

	/**
	 * Verifies the vpc_SecureHash on an OnePay callback/webhook payload.
	 * timingSafeEqual throws on length mismatch, so length-check first.
	 * @param {object} data - vpc_* payload including vpc_SecureHash
	 * @param {string} hashSecret - Hex-encoded merchant hash secret
	 * @returns {boolean}
	 */
	_verifySecureHash(data, hashSecret) {
		if (!hashSecret || !data.vpc_SecureHash) {
			return false;
		}
		const receivedHash = String(data.vpc_SecureHash).toUpperCase();
		const computedHash = this._computeSecureHash(data, hashSecret);
		return (
			receivedHash.length === computedHash.length &&
			crypto.timingSafeEqual(Buffer.from(receivedHash), Buffer.from(computedHash))
		);
	}

	_queryStringToObject(queryString) {
		const result = {};
		String(queryString)
			.split('&')
			.forEach((keyValue) => {
				const [key, value] = keyValue.split('=');
				if (key) {
					result[key] = decodeURIComponent(value || '');
				}
			});
		return result;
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
	 * Persists a `failure_reason`-only update for createOrder failures. OnePay
	 * createOrder never contacts the acquirer (it only builds the signed
	 * redirect URL), so every failure here is OUR_END. Additive — no status
	 * write, and DB errors never break the payment flow.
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
			console.error('Failed to persist OnePay createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { OnepayNonSeamlessClient };
