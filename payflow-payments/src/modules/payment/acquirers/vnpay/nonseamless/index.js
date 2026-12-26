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

// VNPay (Vietnam) hosted-gateway non-seamless client (pay v2.1.0).
//
// Flow: createOrder builds a signed vpcpay.html URL and redirects the customer
// to VNPay's hosted page (no API call — the redirect querystring IS the
// order). VNPay redirects back to our response URL with vnp_* query params
// signed with vnp_SecureHash, which statusCheck verifies and maps. The IPN
// webhook carries the same signed params. Refund/querydr go through the
// merchant_webapi transaction endpoint with a pipe-joined HMAC-SHA512.
// Seamless is not applicable — VNPay is redirect-only (no raw-card API).
//
// TODO(go-live) — verify against the merchant's VNPay onboarding pack:
// - BASE_URL: sandbox `https://sandbox.vnpayment.vn`, prod
//   `https://vnpayment.vn` (default below is sandbox; set BASE_URL in creds).
// - Credential names TMN_CODE / HASH_SECRET.
// - Signature: HMAC-SHA512 over the ASC-sorted, URL-encoded querystring
//   (encodeURIComponent with spaces as '+', per VNPay's Node sample) —
//   confirm the encode order; refund/querydr use pipe-joined field hashes.
// - Amount: VND only, multiplied by 100 to an integer (no decimals).
// - vnp_CreateDate format yyyyMMddHHmmss in GMT+7 (client formats UTC+7).
// - vnp_ResponseCode table (24 = customer cancel; 10/13/79 auth failures).
// - Refund vnp_TransactionType 02 (full) / 03 (partial) and vnp_CreateBy.

const DEFAULT_BASE_URL = 'https://sandbox.vnpayment.vn';

// VNPay response codes that indicate an authentication (OTP/password) failure.
const VNPAY_AUTH_FAILURE_CODES = ['10', '13', '79'];

// VNPay vnp_ResponseCode descriptions (public docs — proprietary, not ISO 8583).
const VNPAY_RESPONSE_CODE_MESSAGES = {
	'02': 'Order already confirmed or invalid',
	'04': 'Invalid amount',
	'05': 'Transaction is being processed by VNPay',
	'06': 'Refund request already sent to the bank',
	'07': 'Transaction suspected of fraud',
	'09': 'Card/account not registered for internet banking',
	10: 'Card/account authentication failed more than 3 times',
	11: 'Payment session expired',
	12: 'Card/account is locked',
	13: 'Incorrect OTP entered',
	24: 'Transaction cancelled by customer',
	51: 'Insufficient account balance',
	65: 'Account has exceeded its daily transaction limit',
	75: 'Payment bank is under maintenance',
	79: 'Incorrect payment password entered too many times',
	91: 'Transaction not found at VNPay',
	94: 'Duplicate request',
	97: 'Invalid checksum',
	99: 'Other error at VNPay',
};

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * VNPay payload (return/IPN/querydr data). `vnp_ResponseCode` '24' is a
 * customer cancellation on the hosted page (USER); everything else is
 * ACQUIRER with the raw response code as failure_code. Step is '3DS' for
 * authentication-related codes (wrong OTP / auth retries exceeded),
 * otherwise 'AUTHORIZATION'.
 * @param {object} payload - VNPay vnp_* payload ({ vnp_ResponseCode, vnp_Message, ... })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyVnpayFailure(payload = {}) {
	const code = payload.vnp_ResponseCode != null ? String(payload.vnp_ResponseCode) : null;
	const message =
		(code != null && VNPAY_RESPONSE_CODE_MESSAGES[code]) ||
		payload.vnp_Message ||
		`VNPay payment failed (${code || 'UNKNOWN'})`;
	let source = FAILURE_SOURCES.ACQUIRER;
	if (code === '24') {
		source = FAILURE_SOURCES.USER;
	}
	let step = FAILURE_STEPS.AUTHORIZATION;
	if (VNPAY_AUTH_FAILURE_CODES.includes(code)) {
		step = FAILURE_STEPS.THREE_DS;
	}
	return { source, code, message, step };
}

class VnpayNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.vnpay, Type.nonseamless);
	}

	/**
	 * Builds the signed VNPay hosted-page URL and redirects the customer. No
	 * acquirer API call is made here — the signed querystring is the order.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { TMN_CODE, HASH_SECRET } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!TMN_CODE || !HASH_SECRET) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required VNPay credentials');
			return this._createErrorResponse('VNPay configuration error');
		}

		try {
			const createDate = this._formatVnpDate(order.created_at ? new Date(order.created_at) : new Date());
			const params = {
				vnp_Version: '2.1.0',
				vnp_Command: 'pay',
				vnp_TmnCode: TMN_CODE,
				// VNPay amounts are VND multiplied by 100, as an integer.
				vnp_Amount: Math.round(Number(order.amount) * 100),
				vnp_CurrCode: 'VND',
				vnp_TxnRef: order.trans_id,
				vnp_OrderInfo: order.desc || `Payment for ${order.trans_id}`,
				vnp_OrderType: 'other',
				vnp_Locale: 'vn',
				vnp_ReturnUrl: `${appUrl}/core/payment/response/${order._id}`,
				vnp_IpAddr: order.customer_ip || '127.0.0.1',
				vnp_CreateDate: createDate,
			};

			const { query, hash } = this._buildSignedQuery(params, HASH_SECRET);
			const actionUrl = `${baseUrl}/paymentv2/vpcpay.html?${query}&vnp_SecureHash=${hash}`;

			await Order.updateOne({ _id: order._id }, { temp_order_id: order.trans_id });

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.REDIRECT,
				render_data: {
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: actionUrl,
					form_fields: { vnp_TxnRef: order.trans_id },
					method: 'GET',
				},
				acquirer_type: `${AcqName.vnpay}_${Type.nonseamless}`,
			};
		} catch (e) {
			// createOrder never contacts VNPay, so every exception here is OUR_END.
			console.error('Error in createOrder vnpay_nonseamless', e.message);
			await this._persistCreateOrderFailure(
				order,
				'CREATE_ORDER_EXCEPTION',
				e.message || 'VNPay transaction creation failed'
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Verifies the vnp_SecureHash on the return-URL callback data and maps the
	 * result. When no signed callback is present, falls back to the querydr
	 * transaction API.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { TMN_CODE, HASH_SECRET } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};

			if (callback.vnp_SecureHash) {
				if (!HASH_SECRET || !this._verifySecureHash(callback, HASH_SECRET)) {
					// A tampered/badly-recomputed signature is a verification failure
					// on our side of the trust boundary — never trust the payload.
					return this._statusFailure('HASH_MISMATCH', 'VNPay signature verification failed', order, {
						source: FAILURE_SOURCES.OUR_END,
						code: 'HASH_MISMATCH',
						message: 'VNPay secure hash verification failed on return data',
						step: FAILURE_STEPS.PAYMENT_RESPONSE,
					});
				}
				return this._buildStatusResult(order, callback);
			}

			// No signed callback — poll VNPay's querydr transaction API.
			if (!TMN_CODE || !HASH_SECRET) {
				return this._statusFailure('FAILED', 'Missing required VNPay credentials', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required VNPay credentials for status check',
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			const now = new Date();
			const requestId = crypto.randomUUID().replace(/-/g, '').slice(0, 32);
			const transactionDate = this._formatVnpDate(order.created_at ? new Date(order.created_at) : now);
			const createDate = this._formatVnpDate(now);
			const orderInfo = `Query transaction ${order.trans_id}`;
			const ipAddr = order.customer_ip || '127.0.0.1';
			const payload = {
				vnp_RequestId: requestId,
				vnp_Version: '2.1.0',
				vnp_Command: 'querydr',
				vnp_TmnCode: TMN_CODE,
				vnp_TxnRef: order.trans_id,
				vnp_OrderInfo: orderInfo,
				vnp_TransactionDate: transactionDate,
				vnp_CreateDate: createDate,
				vnp_IpAddr: ipAddr,
			};
			// querydr signature: pipe-joined raw field values (not the querystring).
			payload.vnp_SecureHash = this._hmac512(
				[requestId, '2.1.0', 'querydr', TMN_CODE, order.trans_id, transactionDate, createDate, ipAddr, orderInfo].join(
					'|'
				),
				HASH_SECRET
			);

			const response = await axios.post(`${baseUrl}/merchant_webapi/api/transaction`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.vnpay, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			return this._buildStatusResult(order, response.data || {});
		} catch (error) {
			console.error('VNPay statusCheck error:', error.message);
			let source = FAILURE_SOURCES.OUR_END;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'VNPay status check failed',
				step: FAILURE_STEPS.STATUS_CHECK,
			});
		}
	}

	/**
	 * Refunds via the merchant_webapi transaction endpoint (`vnp_Command:
	 * 'refund'`) with a pipe-joined HMAC-SHA512 signature.
	 * TODO(go-live): confirm vnp_TransactionType 02/03 semantics, vnp_CreateBy,
	 * and whether refundAmount arrives in minor units for VNPAY_NSL
	 * (convertRefundAmount currently passes it through unchanged).
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { TMN_CODE, HASH_SECRET } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			if (!TMN_CODE || !HASH_SECRET) {
				return {
					success: false,
					status_code: 'REFUND_MISSING_CREDENTIALS',
					message: 'Missing required VNPay credentials for refund',
				};
			}

			const amount = convertRefundAmount(refundAmount, AcqName.vnpay, Type.nonseamless);
			const vnpAmount = Math.round(Number(amount) * 100);
			const now = new Date();
			const requestId = crypto.randomUUID().replace(/-/g, '').slice(0, 32);
			const transactionDate = this._formatVnpDate(order.created_at ? new Date(order.created_at) : now);
			const createDate = this._formatVnpDate(now);
			const orderInfo = `Refund for ${order.trans_id}`;
			const transactionNo = order.acquirer_transaction_id || '';
			const ipAddr = '127.0.0.1';
			// 02 = full refund, 03 = partial refund.
			let transactionType = '03';
			if (Number(amount) >= Number(order.amount)) {
				transactionType = '02';
			}

			const payload = {
				vnp_RequestId: requestId,
				vnp_Version: '2.1.0',
				vnp_Command: 'refund',
				vnp_TmnCode: TMN_CODE,
				vnp_TransactionType: transactionType,
				vnp_TxnRef: order.trans_id,
				vnp_Amount: vnpAmount,
				vnp_OrderInfo: orderInfo,
				vnp_TransactionNo: transactionNo,
				vnp_TransactionDate: transactionDate,
				vnp_CreateBy: 'PayFlow',
				vnp_CreateDate: createDate,
				vnp_IpAddr: ipAddr,
			};
			payload.vnp_SecureHash = this._hmac512(
				[
					requestId,
					'2.1.0',
					'refund',
					TMN_CODE,
					transactionType,
					order.trans_id,
					vnpAmount,
					transactionNo,
					transactionDate,
					'PayFlow',
					createDate,
					ipAddr,
					orderInfo,
				].join('|'),
				HASH_SECRET
			);

			const response = await axios.post(`${baseUrl}/merchant_webapi/api/transaction`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.vnpay, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			if (String(resp.vnp_ResponseCode) === '00') {
				return {
					success: true,
					status_code: 'REFUND_INITIATED',
					payment_ref: order.trans_id,
					payment_id: resp.vnp_TransactionNo || transactionNo,
					raw_response: resp,
				};
			}
			return {
				success: false,
				status_code: 'REFUND_FAILED',
				message: resp.vnp_Message || `VNPay refund failed (${resp.vnp_ResponseCode || 'UNKNOWN'})`,
				raw_response: resp,
			};
		} catch (err) {
			console.error('VNPay refund error:', err.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: err.message };
		}
	}

	/**
	 * Handles the VNPay IPN. Verifies vnp_SecureHash exactly like the return
	 * URL, then maps vnp_ResponseCode/vnp_TransactionStatus '00'/'00' to
	 * CAPTURED, anything else terminal to FAIL. `ipn_response` carries the
	 * RspCode/Message body VNPay expects back on the IPN call.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const data = webhookData || {};
			const { HASH_SECRET } = credential;

			if (!HASH_SECRET || !data.vnp_SecureHash || !this._verifySecureHash(data, HASH_SECRET)) {
				return {
					status: false,
					message: 'VNPay IPN signature verification failed',
					raw_response: webhookData,
					ipn_response: { RspCode: '97', Message: 'Invalid Checksum' },
				};
			}
			if (!data.vnp_TxnRef) {
				throw new Error('Missing vnp_TxnRef in webhook data');
			}

			const responseCode = String(data.vnp_ResponseCode ?? '');
			const txnStatus = String(data.vnp_TransactionStatus ?? data.vnp_ResponseCode ?? '');
			let status_code = 'FAIL';
			if (responseCode === '00' && txnStatus === '00') {
				status_code = 'CAPTURED';
			}

			// Acquirer-wise failure classification for failed payments only
			// (additive — status mapping above is unchanged).
			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: data.vnp_TransactionNo || '',
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyVnpayFailure(data);
				let step = FAILURE_STEPS.WEBHOOK;
				if (failureInput.step === FAILURE_STEPS.THREE_DS) {
					step = FAILURE_STEPS.THREE_DS;
				}
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					step,
					raw: {
						vnp_ResponseCode: data.vnp_ResponseCode || null,
						vnp_TransactionStatus: data.vnp_TransactionStatus || null,
						vnp_TransactionNo: data.vnp_TransactionNo || null,
					},
				});
			}

			const order = await Order.findOneAndUpdate({ temp_order_id: data.vnp_TxnRef }, webhookUpdate, { new: true });

			let ipnResponse = { RspCode: '01', Message: 'Order not found' };
			if (order) {
				ipnResponse = { RspCode: '00', Message: 'Confirm Success' };
			}

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: data.vnp_TransactionNo || '',
				req_body: webhookData,
				acqName: `${AcqName.vnpay}_${Type.nonseamless}`,
				ipn_response: ipnResponse,
			};
		} catch (err) {
			console.error('VNPay webhook error:', err.message);
			return {
				status: false,
				message: err.message,
				raw_response: webhookData,
				ipn_response: { RspCode: '99', Message: 'Unknown error' },
			};
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Maps a verified VNPay payload (return callback or querydr response) to
	 * the standard statusCheck result. Success requires both
	 * vnp_ResponseCode === '00' and vnp_TransactionStatus === '00'.
	 * @param {object} order - The order document
	 * @param {object} payload - Verified vnp_* payload
	 * @returns {Promise<object>}
	 */
	async _buildStatusResult(order, payload) {
		const responseCode = String(payload.vnp_ResponseCode ?? '');
		const txnStatus = String(payload.vnp_TransactionStatus ?? payload.vnp_ResponseCode ?? '');
		const isSuccess = responseCode === '00' && txnStatus === '00';

		if (payload.vnp_TransactionNo) {
			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: payload.vnp_TransactionNo });
		}

		let failureDetails = {};
		if (!isSuccess) {
			failureDetails = toStatusFailureFields(classifyVnpayFailure(payload));
		}

		return {
			success: isSuccess,
			data: {
				status: true,
				status_code: txnStatus || responseCode,
				payment_ref: payload.vnp_TxnRef || order.trans_id,
				payment_id: payload.vnp_TransactionNo || '',
				raw_response: payload,
				...failureDetails,
			},
		};
	}

	/**
	 * Builds the ASC-sorted, URL-encoded querystring VNPay signs, and its
	 * HMAC-SHA512. Empty/null params are excluded (VNPay signs only sent
	 * fields); spaces encode as '+' per VNPay's reference implementation.
	 * @param {object} params - vnp_* request params
	 * @param {string} hashSecret - Merchant HASH_SECRET (never logged)
	 * @returns {{ query: string, hash: string }}
	 */
	_buildSignedQuery(params, hashSecret) {
		const query = Object.keys(params)
			.filter((key) => params[key] !== undefined && params[key] !== null && params[key] !== '')
			.sort()
			.map((key) => `${this._vnpEncode(key)}=${this._vnpEncode(params[key])}`)
			.join('&');
		return { query, hash: this._hmac512(query, hashSecret) };
	}

	/**
	 * Verifies the vnp_SecureHash on a return/IPN payload: drop vnp_SecureHash
	 * and vnp_SecureHashType, re-sort and re-encode the remaining vnp_* params,
	 * recompute the HMAC-SHA512, and compare in constant time.
	 * @param {object} data - Decoded vnp_* payload including vnp_SecureHash
	 * @param {string} hashSecret - Merchant HASH_SECRET (never logged)
	 * @returns {boolean}
	 */
	_verifySecureHash(data, hashSecret) {
		const received = String(data.vnp_SecureHash || '').toLowerCase();
		const params = {};
		for (const key of Object.keys(data)) {
			if (key !== 'vnp_SecureHash' && key !== 'vnp_SecureHashType' && key.startsWith('vnp_')) {
				params[key] = data[key];
			}
		}
		const { hash } = this._buildSignedQuery(params, hashSecret);
		// timingSafeEqual throws on length mismatch, so length-check first.
		return received.length === hash.length && crypto.timingSafeEqual(Buffer.from(received), Buffer.from(hash));
	}

	_hmac512(data, hashSecret) {
		return crypto.createHmac('sha512', hashSecret).update(Buffer.from(data, 'utf-8')).digest('hex');
	}

	_vnpEncode(value) {
		return encodeURIComponent(String(value)).replace(/%20/g, '+');
	}

	/**
	 * Formats a date as yyyyMMddHHmmss in GMT+7 (Vietnam time, per VNPay spec).
	 * @param {Date} date - Date to format
	 * @returns {string}
	 */
	_formatVnpDate(date) {
		const d = new Date(date.getTime() + 7 * 60 * 60 * 1000);
		const pad = (n) => String(n).padStart(2, '0');
		return (
			`${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
			`${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
		);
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
	 * Persists a `failure_reason`-only update for createOrder failures. VNPay
	 * createOrder never contacts the acquirer (it only builds the signed
	 * hosted-page URL), so every failure here is OUR_END. Additive — no status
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
			console.error('Failed to persist VNPay createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { VnpayNonSeamlessClient };
