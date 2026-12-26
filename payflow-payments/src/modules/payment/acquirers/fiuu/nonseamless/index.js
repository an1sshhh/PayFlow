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

// Fiuu (formerly Razer Merchant Services / MOLPay) non-seamless client.
//
// Flow: createOrder builds an MD5-signed (`vcode`) POST_FORM that submits the
// customer to Fiuu's hosted payment page at `/RMS/pay/<MERCHANT_ID>/`. Fiuu
// POSTs the result back to our return/callback URLs with a double-MD5 `skey`;
// statusCheck verifies the skey and reads `status` ('00' success, '11' failed,
// '22' pending). When no callback data is present, statusCheck falls back to
// the server-side gate-query API.
//
// TODO(go-live) — built from PUBLIC Fiuu/RMS docs, NOT a live merchant spec.
// Verify ALL of the following against the merchant onboarding pack:
// - Base URL `https://pay.fiuu.com` (legacy `https://www.onlinepayment.com.my`)
//   and the hosted-page path `/RMS/pay/<MERCHANT_ID>/`.
// - Credential field names: MERCHANT_ID, VERIFY_KEY, SECRET_KEY.
// - vcode = MD5(`${amount}${MERCHANT_ID}${orderid}${VERIFY_KEY}`).
// - CRITICAL: the double-MD5 response `skey` formula and the key0/key1 input
//   order: key0 = MD5(tranID + orderid + status + domain + amount + currency),
//   skey = MD5(paydate + domain + key0 + appcode + SECRET_KEY).
// - Gate-query endpoint `/RMS/API/gate-query/index.php`, its skey formula
//   (assumed MD5(txID + domain + VERIFY_KEY + amount)) and response fields.
// - Refund endpoint `/RMS/API/refundAPI/index.php`, its Signature formula and
//   RefundType values — refunds may instead require the newer JSON refund API.
// - Status codes: '00' success, '11' failed, '22' pending.
// - Amounts are MAJOR units (e.g. MYR, 2dp string). `convertRefundAmount` has
//   NO FIUU entry (default pass-through) — verify refund units and add the
//   FIUU combos to shared/utils/common.js at go-live.
// - `country` default ('MY') and supported currency/country pairs.

const DEFAULT_BASE_URL = 'https://pay.fiuu.com';

const STATUS_SUCCESS = '00';
const STATUS_PENDING = '22';

// Fiuu transaction status codes seen on callbacks and the gate-query API.
const FIUU_STATUS_MESSAGES = Object.freeze({
	'00': 'Transaction successful',
	11: 'Transaction failed',
	22: 'Transaction pending',
});

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Fiuu transaction. Fiuu's `status` codes are proprietary (not ISO 8583), so
 * an explicit message is always passed. A cancellation/abandonment mentioned
 * in `error_desc` is customer-side (USER); everything else is ACQUIRER. Step
 * is '3DS' when the failure is authentication-related, otherwise
 * 'AUTHORIZATION'.
 * @param {string|null|undefined} status - Fiuu status code ('11', '22', ...)
 * @param {string|null|undefined} errorCode - Fiuu error_code, when present
 * @param {string|null|undefined} errorDesc - Fiuu error_desc, when present
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyFiuuFailure(status, errorCode, errorDesc) {
	const code = errorCode || status || null;
	const message = errorDesc || FIUU_STATUS_MESSAGES[String(status)] || 'Payment failed at Fiuu';
	const isCancelled = /cancel|abandon/i.test(String(errorDesc || ''));
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp|acs/i.test(String(errorDesc || ''));
	let source = FAILURE_SOURCES.ACQUIRER;
	if (isCancelled) {
		source = FAILURE_SOURCES.USER;
	}
	let step = FAILURE_STEPS.AUTHORIZATION;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	}
	return { source, code, message, step };
}

class FiuuNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.fiuu, Type.nonseamless);
	}

	/**
	 * Builds the vcode-signed POST_FORM that submits the customer to Fiuu's
	 * hosted payment page.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { MERCHANT_ID, VERIFY_KEY } = credential;
		const baseUrl = this._baseUrl(credential);

		if (!MERCHANT_ID || !VERIFY_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Fiuu credentials');
			return this._createErrorResponse('Fiuu configuration error');
		}

		try {
			// Fiuu amounts are MAJOR units, 2dp string (e.g. '10.50' MYR).
			const amount = Number(order.amount).toFixed(2);
			const orderid = order.trans_id;
			const vcode = this._md5(`${amount}${MERCHANT_ID}${orderid}${VERIFY_KEY}`);
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;

			const billName =
				`${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim() ||
				(order.billing_details ? order.billing_details.name : '');
			const billEmail = order.customer_email || (order.billing_details ? order.billing_details.email : '');
			const billMobile = order.customer_mobile || (order.billing_details ? order.billing_details.phone : '');

			await Order.updateOne({ _id: order._id }, { temp_order_id: orderid });

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.RENDER,
				render_data: {
					type: 'POST_FORM',
					view_name: 'post_form',
					action_url: `${baseUrl}/RMS/pay/${MERCHANT_ID}/`,
					method: 'POST',
					form_fields: {
						amount,
						orderid,
						bill_name: billName,
						bill_email: billEmail,
						bill_mobile: billMobile,
						bill_desc: order.desc || '',
						country: credential.COUNTRY || 'MY',
						currency: order.curr_code,
						vcode,
						returnurl: responseUrl,
						callbackurl: `${appUrl}/core/acquirer_webhook/fiuu`,
						cancelurl: responseUrl,
						_id: order._id,
					},
				},
				acquirer_type: `${AcqName.fiuu}_${Type.nonseamless}`,
			};
		} catch (e) {
			console.error('Error in createOrder fiuu_nonseamless', e.message);
			await this._persistCreateOrderFailure(
				order,
				'CREATE_ORDER_EXCEPTION',
				e.message || 'Fiuu transaction creation failed'
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Verifies the double-MD5 `skey` on the Fiuu return/callback payload and
	 * reads `status`. Falls back to the server-side gate-query API when no
	 * callback data is present.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { SECRET_KEY } = credential;
			const cb = order.callbackdata || {};

			if (!cb.skey || !cb.status) {
				// Await inside the try so a gate-query rejection is caught below.
				const gateResult = await this._gateQuery(reqId, order, credential, Type.nonseamless);
				return gateResult;
			}

			if (!SECRET_KEY || !this._verifySkey(cb, SECRET_KEY)) {
				return this._statusFailure('TAMPERED', 'Fiuu skey mismatch', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'SKEY_MISMATCH',
					message: 'Fiuu response skey verification failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			if (cb.tranID) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: cb.tranID });
			}

			const status = String(cb.status);
			const isSuccess = status === STATUS_SUCCESS;
			let failureDetails = {};
			if (!isSuccess && status !== STATUS_PENDING) {
				failureDetails = toStatusFailureFields(classifyFiuuFailure(status, cb.error_code, cb.error_desc));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: status,
					payment_ref: cb.orderid || order.trans_id,
					payment_id: cb.tranID || '',
					raw_response: cb,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Fiuu statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Fiuu status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Fiuu S2S callbacks (callbackurl / notification) carry the same skey-signed
	 * fields as the browser return, so we verify and classify them through the
	 * same path as statusCheck.
	 */
	async webhook(reqId, webhookData, credential) {
		const data = webhookData?.body || webhookData || {};
		// TODO(go-live): the generic webhook dispatcher calls
		// `client.webhook(webhookdata)` WITHOUT reqId/credentials and expects a
		// `transaction_id` on the response — the merchant SECRET_KEY must be
		// injected upstream before webhook skey verification can go live.
		return this.statusCheck(reqId, { _id: data._id, trans_id: data.orderid, callbackdata: data }, credential);
	}

	/**
	 * Refunds a captured Fiuu transaction (full or partial) via the refund API.
	 * TODO(go-live): endpoint, field names, Signature formula and RefundType
	 * values are UNVERIFIED public-doc assumptions.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { MERCHANT_ID, SECRET_KEY } = credential;
			const txnId = order.acquirer_transaction_id;
			if (!MERCHANT_ID || !SECRET_KEY) {
				return { success: false, message: 'Missing required Fiuu credentials', status_code: 'MISSING_CREDENTIALS' };
			}
			if (!txnId) {
				return {
					success: false,
					message: 'Missing Fiuu transaction id (acquirer_transaction_id) for refund',
					status_code: 'MISSING_TXN_ID',
				};
			}

			const converted = convertRefundAmount(refundAmount, AcqName.fiuu, Type.nonseamless);
			const amount = Number(converted).toFixed(2);
			const refundType = 'P'; // 'P' = partial (amount-based); 'F' = full.
			const refId = `RF-${order.trans_id}-${Date.now()}`;
			const signature = this._md5(`${refundType}${MERCHANT_ID}${refId}${txnId}${amount}${SECRET_KEY}`);

			const body = new URLSearchParams({
				RefundType: refundType,
				MerchantID: MERCHANT_ID,
				RefID: refId,
				TxnID: txnId,
				Amount: amount,
				Signature: signature,
			});

			const resp = await axios.post(`${this._baseUrl(credential)}/RMS/API/refundAPI/index.php`, body, {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.fiuu, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const d = resp.data || {};
			const statusCode = String(d.Status || d.StatCode || '');
			const isAccepted = [STATUS_SUCCESS, STATUS_PENDING, 'success', 'pending'].includes(statusCode);

			return {
				success: isAccepted,
				status_code: statusCode || 'UNKNOWN',
				refundid: d.RefundID || d.RefID || refId,
				raw_response: d,
			};
		} catch (err) {
			console.error('Fiuu refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.error_desc || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Queries the transaction status server-side via the gate-query API.
	 * TODO(go-live): the gate-query skey formula and response field names are
	 * UNVERIFIED public-doc assumptions.
	 */
	async _gateQuery(reqId, order, credential, type) {
		const { MERCHANT_ID, VERIFY_KEY } = credential;
		if (!MERCHANT_ID || !VERIFY_KEY) {
			return this._statusFailure('FAILED', 'Missing required Fiuu credentials', order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'MISSING_CREDENTIALS',
				message: 'Missing required Fiuu credentials for status check',
				step: FAILURE_STEPS.STATUS_CHECK,
			});
		}

		const amount = Number(order.amount).toFixed(2);
		const txId = order.temp_order_id || order.trans_id;
		const body = new URLSearchParams({
			amount,
			txID: txId,
			domain: MERCHANT_ID,
			skey: this._md5(`${txId}${MERCHANT_ID}${VERIFY_KEY}${amount}`),
		});

		const resp = await axios.post(`${this._baseUrl(credential)}/RMS/API/gate-query/index.php`, body, {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			metadata: { reqId, order, name: AcqName.fiuu, type, steps: Steps.statusCheck },
		});

		const d = resp.data || {};
		const status = String(d.StatCode || d.status || '');
		const tranId = d.TranID || d.tranID || '';

		if (tranId) {
			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: tranId });
		}

		const isSuccess = status === STATUS_SUCCESS;
		let failureDetails = {};
		if (!isSuccess && status !== STATUS_PENDING) {
			failureDetails = toStatusFailureFields(
				classifyFiuuFailure(status, d.ErrorCode || d.error_code, d.ErrorDesc || d.error_desc)
			);
		}

		return {
			success: isSuccess,
			data: {
				status: true,
				status_code: status || 'UNKNOWN',
				payment_ref: order.trans_id,
				payment_id: tranId,
				raw_response: d,
				...failureDetails,
			},
		};
	}

	/**
	 * Verifies Fiuu's double-MD5 response skey:
	 * key0 = MD5(tranID + orderid + status + domain + amount + currency)
	 * skey = MD5(paydate + domain + key0 + appcode + SECRET_KEY)
	 * TODO(go-live): CRITICAL — verify the exact key0/key1 input order.
	 */
	_verifySkey(data, secretKey) {
		const key0 = this._md5(
			`${data.tranID || ''}${data.orderid || ''}${data.status || ''}${data.domain || ''}${data.amount || ''}${data.currency || ''}`
		);
		const expected = this._md5(`${data.paydate || ''}${data.domain || ''}${key0}${data.appcode || ''}${secretKey}`);
		const expectedBuf = Buffer.from(expected.toLowerCase());
		const receivedBuf = Buffer.from(String(data.skey || '').toLowerCase());
		if (expectedBuf.length !== receivedBuf.length) {
			return false;
		}
		return crypto.timingSafeEqual(expectedBuf, receivedBuf);
	}

	_md5(input) {
		return crypto.createHash('md5').update(input).digest('hex'); //NOSONAR - MD5 is mandated by the Fiuu signature spec
	}

	_baseUrl(credential) {
		return String(credential.URL || DEFAULT_BASE_URL).replace(/\/$/, '');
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
			console.error('Failed to persist Fiuu createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { FiuuNonSeamlessClient };
