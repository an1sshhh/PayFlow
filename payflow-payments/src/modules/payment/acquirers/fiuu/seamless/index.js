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

// Fiuu (formerly Razer Merchant Services / MOLPay) seamless (Direct) client.
//
// Flow: card data is collected on the PayFlow host page and posted
// server-to-server to Fiuu's Direct API; PayFlow drives the 3DS redirect when
// Fiuu returns an ACS/redirect URL. Only CARD is supported in seamless mode.
// StatCode '00' = success, '11' = failed, '22' = pending.
//
// TODO(go-live) — built from PUBLIC Fiuu/RMS docs, NOT a live merchant spec.
// Verify ALL of the following against the merchant onboarding pack:
// - CRITICAL: the Direct/seamless endpoint `/RMS/API/Direct/1.4.0/index.php`
//   and its request Signature — assumed the vcode formula
//   MD5(`${Amount}${MERCHANT_ID}${RefNo}${VERIFY_KEY}`). Fiuu's seamless
//   integrations may instead require their hosted-token / RMS-seamless JS
//   flow — confirm raw-PAN S2S is enabled on the merchant profile (PCI).
// - Request field names (merchantID/RefNo/Amount/Currency/ChannelType/CardNo/
//   CardExp/CardCvv2) and ChannelType values ('CREDIT' = 3DS card,
//   'CREDITAN' = non-3DS auth) — this client defaults to 'CREDIT'.
// - CardExp format 'YYYYMM'.
// - 3DS response shape: the ACS/redirect URL field (tds2URL / RedirectURL /
//   TxnData.RequestURL) and whether a form POST to the ACS is required.
// - Base URL `https://pay.fiuu.com` (legacy `https://www.onlinepayment.com.my`).
// - Credential field names: MERCHANT_ID, VERIFY_KEY, SECRET_KEY.
// - Gate-query endpoint `/RMS/API/gate-query/index.php` and its skey formula
//   (assumed MD5(txID + domain + VERIFY_KEY + amount)).
// - Webhook double-MD5 skey key0/key1 input order (CRITICAL, see _verifySkey).
// - Refund endpoint `/RMS/API/refundAPI/index.php` + Signature formula.
// - Amounts are MAJOR units (e.g. MYR, 2dp string). `convertRefundAmount` has
//   NO FIUU entry (default pass-through) — verify refund units at go-live.

const DEFAULT_BASE_URL = 'https://pay.fiuu.com';

const STATUS_SUCCESS = '00';
const STATUS_PENDING = '22';

// Fiuu transaction status codes seen on Direct API responses and callbacks.
const FIUU_STATUS_MESSAGES = Object.freeze({
	'00': 'Transaction successful',
	11: 'Transaction failed',
	22: 'Transaction pending',
});

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Fiuu transaction. Fiuu's StatCode values are proprietary (not ISO 8583), so
 * an explicit message is always passed. A cancellation/abandonment mentioned
 * in the error description is customer-side (USER); everything else is
 * ACQUIRER. Step is '3DS' when the failure is authentication-related,
 * otherwise the provided default step.
 * @param {string|null|undefined} statCode - Fiuu StatCode/status ('11', ...)
 * @param {string|null|undefined} errorCode - Fiuu ErrorCode/error_code, when present
 * @param {string|null|undefined} errorDesc - Fiuu ErrorDesc/error_desc, when present
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyFiuuFailure(statCode, errorCode, errorDesc, defaultStep) {
	const code = errorCode || statCode || null;
	const message = errorDesc || FIUU_STATUS_MESSAGES[String(statCode)] || 'Payment failed at Fiuu';
	const isCancelled = /cancel|abandon/i.test(String(errorDesc || ''));
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp|acs/i.test(String(errorDesc || ''));
	let source = FAILURE_SOURCES.ACQUIRER;
	if (isCancelled) {
		source = FAILURE_SOURCES.USER;
	}
	let step = defaultStep;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	}
	return { source, code, message, step };
}

/** Parse "MM/YY" or "MM/YYYY" into Fiuu's 'YYYYMM' CardExp format. */
function toFiuuCardExp(expDate) {
	const [monthStr, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	const month = String(parseInt(monthStr, 10)).padStart(2, '0');
	let year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const fullYear = currentCentury + parseInt(yearStr, 10);
		year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		year = parseInt(yearStr, 10);
	}
	return `${year}${month}`;
}

class FiuuSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.fiuu, Type.seamless);
	}

	/**
	 * Posts the card server-to-server to Fiuu's Direct API (direct/seamless).
	 * Card data is collected on the PayFlow host page; PayFlow drives the 3DS
	 * redirect when Fiuu returns one. Only CARD is supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `Fiuu seamless supports CARD only, got ${pt}` },
				};
			}

			const { MERCHANT_ID, VERIFY_KEY } = credential;
			if (!MERCHANT_ID || !VERIFY_KEY) {
				await this._persistCreateOrderFailure(order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required Fiuu credentials',
					step: FAILURE_STEPS.CREATE_ORDER,
					raw: null,
				});
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: 'Fiuu configuration error' },
				};
			}

			const cd = order.payment_method_details.card_details;
			const amount = Number(order.amount).toFixed(2);
			const refNo = order.trans_id;
			// TODO(go-live): CRITICAL — verify the Direct API Signature formula.
			const signature = this._md5(`${amount}${MERCHANT_ID}${refNo}${VERIFY_KEY}`);
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;

			const body = new URLSearchParams({
				merchantID: MERCHANT_ID,
				RefNo: refNo,
				Amount: amount,
				Currency: order.curr_code,
				// 'CREDIT' = 3DS card channel; 'CREDITAN' = non-3DS auth.
				ChannelType: credential.CHANNEL_TYPE || 'CREDIT',
				CardNo: cd.card_number,
				CardExp: toFiuuCardExp(cd.exp_date),
				CardCvv2: cd.card_cvv,
				CardHolder: `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim(),
				CustEmail: order.customer_email || '',
				CustContact: order.customer_mobile || '',
				CustDesc: order.desc || '',
				ReturnURL: responseUrl,
				NotificationURL: `${appUrl}/core/acquirer_webhook/fiuu`,
				Signature: signature,
			});

			const resp = await axios.post(`${this._baseUrl(credential)}/RMS/API/Direct/1.4.0/index.php`, body, {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.fiuu, type: Type.seamless, steps: Steps.createOrder },
			});

			const d = resp.data || {};
			const statCode = String(d.StatCode || d.status || '');
			const tranId = d.TxnID || d.tranID || d.TranID || '';

			const orderUpdate = { temp_order_id: refNo };
			if (tranId) {
				orderUpdate.acquirer_transaction_id = tranId;
			}
			await Order.updateOne({ _id: order._id }, orderUpdate);

			// 3DS / additional authentication required -> redirect the customer.
			// TODO(go-live): verify the redirect URL field name(s).
			const redirectUrl = d.tds2URL || d.RedirectURL || d.TxnData?.RequestURL || '';
			if (redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			// Terminal-ish states (success / pending): hand control back to our
			// own response handler to reconcile status.
			if ([STATUS_SUCCESS, STATUS_PENDING].includes(statCode)) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: responseUrl,
				};
			}

			// Synchronous decline — persist acquirer-wise failure classification
			// (additive — status flow unchanged).
			const errorCode = d.ErrorCode || d.error_code;
			const errorDesc = d.ErrorDesc || d.error_desc;
			const failureInput = classifyFiuuFailure(statCode, errorCode, errorDesc, FAILURE_STEPS.CREATE_ORDER);
			await this._persistCreateOrderFailure(order, {
				...failureInput,
				raw: {
					StatCode: statCode || null,
					StatName: d.StatName || null,
					TxnID: tranId || null,
					ErrorCode: errorCode || null,
					ErrorDesc: errorDesc || null,
				},
			});
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: failureInput.message },
			};
		} catch (e) {
			console.error('FiuuSeamlessClient createOrder error:', e.response?.data?.ErrorDesc || e.message);
			// A Fiuu error body is a genuine decline (ACQUIRER); anything else
			// (bad request, network, our exception) is OUR_END.
			const errBody = e.response?.data;
			let failureInput;
			if (errBody && (errBody.StatCode || errBody.ErrorCode || errBody.error_code)) {
				failureInput = classifyFiuuFailure(
					errBody.StatCode || errBody.status,
					errBody.ErrorCode || errBody.error_code,
					errBody.ErrorDesc || errBody.error_desc,
					FAILURE_STEPS.CREATE_ORDER
				);
				failureInput.raw = {
					StatCode: errBody.StatCode || null,
					ErrorCode: errBody.ErrorCode || errBody.error_code || null,
					ErrorDesc: errBody.ErrorDesc || errBody.error_desc || null,
				};
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: e.message || 'Fiuu payment failed',
					step: FAILURE_STEPS.CREATE_ORDER,
					raw: null,
				};
			}
			await this._persistCreateOrderFailure(order, failureInput);
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.ErrorDesc || e.message || 'Fiuu payment failed',
				},
			};
		}
	}

	/**
	 * Queries the transaction status server-side via the gate-query API.
	 * TODO(go-live): the gate-query skey formula and response field names are
	 * UNVERIFIED public-doc assumptions.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { MERCHANT_ID, VERIFY_KEY } = credential;
			if (!MERCHANT_ID || !VERIFY_KEY) {
				throw new Error('Missing required Fiuu credentials for status check');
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
				metadata: { reqId, order, name: AcqName.fiuu, type: Type.seamless, steps: Steps.statusCheck },
			});

			const d = resp.data || {};
			const statCode = String(d.StatCode || d.status || '');
			const tranId = d.TranID || d.tranID || '';

			if (tranId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: tranId });
			}

			// Only terminal failure codes produce failure_* fields — success and
			// pending never do, so the generic clear-on-success keeps working.
			let failureDetails = {};
			if (statCode && statCode !== STATUS_SUCCESS && statCode !== STATUS_PENDING) {
				failureDetails = toStatusFailureFields(
					classifyFiuuFailure(
						statCode,
						d.ErrorCode || d.error_code,
						d.ErrorDesc || d.error_desc,
						FAILURE_STEPS.AUTHORIZATION
					)
				);
			}

			return {
				success: true,
				data: {
					status_code: statCode || 'UNKNOWN',
					payment_ref: order.trans_id,
					payment_id: tranId,
					raw_response: d,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('FiuuSeamlessClient statusCheck error:', err.response?.data || err.message);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: err.message || 'Status check failed',
					raw_response: err.response?.data || { error: err.message },
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: 'STATUS_CHECK_EXCEPTION',
						message: err.message || 'Fiuu status check failed',
						step: FAILURE_STEPS.STATUS_CHECK,
					}),
				},
			};
		}
	}

	/**
	 * Verifies the double-MD5 `skey` on a Fiuu notification and normalises the
	 * result. Same skey scheme as the non-seamless return/callback.
	 */
	async webhook(webhookData, credential) {
		try {
			const data = webhookData?.body || webhookData || {};
			// TODO(go-live): the generic webhook dispatcher calls
			// `client.webhook(webhookdata)` WITHOUT credentials — the merchant
			// SECRET_KEY must be injected into webhookdata upstream (like
			// HyperPay's WEBHOOK_DEC_KEYS) before this path can verify skeys.
			const secretKey = credential?.SECRET_KEY || data.SECRET_KEY;

			if (!secretKey || !this._verifySkey(data, secretKey)) {
				return {
					success: false,
					data: {
						status_code: 'TAMPERED',
						message: 'Fiuu webhook skey verification failed',
						payment_ref: data.orderid || '',
						payment_id: data.tranID || '',
						raw_response: data,
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'SKEY_MISMATCH',
							message: 'Fiuu webhook skey verification failed',
							step: FAILURE_STEPS.WEBHOOK,
						}),
					},
				};
			}

			const status = String(data.status || '');
			let failureDetails = {};
			if (status && status !== STATUS_SUCCESS && status !== STATUS_PENDING) {
				failureDetails = toStatusFailureFields(
					classifyFiuuFailure(status, data.error_code, data.error_desc, FAILURE_STEPS.WEBHOOK)
				);
			}

			return {
				success: true,
				data: {
					status_code: status || 'UNKNOWN',
					payment_ref: data.orderid || '',
					payment_id: data.tranID || '',
					raw_response: data,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('FiuuSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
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

			const converted = convertRefundAmount(refundAmount, AcqName.fiuu, Type.seamless);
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
				metadata: { reqId, order, name: AcqName.fiuu, type: Type.seamless, steps: Steps.refundOrder },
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
			console.error('FiuuSeamlessClient refund error:', err.response?.data || err.message);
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

	async _persistCreateOrderFailure(order, failureInput) {
		try {
			await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
		} catch (_dbErr) {
			console.error('Failed to persist Fiuu createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { FiuuSeamlessClient };
