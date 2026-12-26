const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

/**
 * GO-LIVE CHECKLIST — Pay10 is POORLY documented publicly; verify EVERYTHING
 * below against the Pay10 integration kit / merchant dashboard before go-live:
 *
 * 1. URL — hosted-checkout page endpoint (test + prod). UNVERIFIED.
 * 2. Credential names — this client expects `MERCHANT_ID`, `KEY` (AES
 *    encryption key) and `SALT` (checksum salt) plus `URL` on the credential
 *    document. Confirm the exact key material Pay10 issues. UNVERIFIED.
 * 3. **Signing/encryption scheme — CRITICAL, UNVERIFIED.** This client both
 *    AES-256-CBC-encrypts the payload (`encData`, key = SHA-256(KEY), static
 *    zero IV, hex output) and adds a SHA-256 checksum
 *    (`sha256(plainString + '|' + SALT)`, lowercase hex). Pay10 may use only
 *    one of these, a different cipher/IV/encoding (e.g. AES-128, base64,
 *    random IV prepended), HMAC instead of plain hash, or a different field
 *    order — confirm with their kit and adjust `_encryptAES`/`_checksum`.
 * 4. Request field set — merchantId/txnId/amount/currency/returnUrl/
 *    custEmail/custMobile are an educated guess from comparable Indian PGs.
 *    Confirm exact names, mandatory fields, and amount format. UNVERIFIED.
 * 5. Response — assumed the hosted page POSTs `encData` back to returnUrl,
 *    decrypting to a querystring with `status` (SUCCESS/FAILED/CANCELLED),
 *    `pgTxnId`, `respCode`, `respMessage` and an optional `checksum`.
 *    Confirm field names, status vocabulary, and how the response must be
 *    verified (decrypt vs checksum vs both). UNVERIFIED.
 * 6. Refunds — assumed dashboard-only (REFUND_NOT_SUPPORTED); confirm whether
 *    a refund API exists. UNVERIFIED.
 */

// Pay10 terminal failure `status` values (assumed vocabulary — UNVERIFIED).
// 'CANCELLED'/'ABORTED' are customer-side abandonment on the hosted page;
// 'FAILED'/'FAILURE' are acquirer-side outcomes. 'SUCCESS' and pending states
// never classify.
const PAY10_FAILURE_STATUSES = ['FAILED', 'FAILURE', 'CANCELLED', 'ABORTED'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Pay10 decrypted response. `respCode` is passed through so the shared
 * classifier can backfill an ISO 8583 description when Pay10 sends no
 * message. CANCELLED/ABORTED is a customer-side abandonment (USER);
 * everything else is ACQUIRER. Step is '3DS' when the failure is
 * authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} statusResp - Decrypted Pay10 response object
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyPay10Failure(statusResp = {}) {
	const status = String(statusResp.status || '').toUpperCase();
	const isCancelled = status === 'CANCELLED' || status === 'ABORTED';
	const code = statusResp.respCode || statusResp.status_code || null;
	const message =
		statusResp.respMessage ||
		statusResp.message ||
		(isCancelled && code == null ? 'Transaction cancelled by customer' : null);
	const is3dsFailure = ['T0', 'T2'].includes(String(code)) || /3-?d(s|\s?secure)|authenticat|otp/i.test(message || '');
	let source;
	if (isCancelled) {
		source = FAILURE_SOURCES.USER;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
	}
	let step;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = FAILURE_STEPS.AUTHORIZATION;
	}
	return { source, code, message, step };
}

class Pay10NonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.pay10, Type.nonseamless);
	}

	/**
	 * Initiates a Pay10 non-seamless (hosted redirect) payment. Never contacts
	 * Pay10 server-to-server — it only builds the signed/encrypted POST_FORM
	 * for the browser to submit to the hosted page.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { MERCHANT_ID, KEY, SALT, URL } = credential;
		if (!MERCHANT_ID || !KEY || !SALT || !URL) {
			// Persist acquirer-wise failure classification (additive — status flow unchanged).
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Pay10 credentials');
			return this._createErrorResponse('Missing required Pay10 credentials', 'Pay10 configuration error');
		}

		const payload = {
			merchantId: MERCHANT_ID,
			txnId: order.trans_id,
			amount: Number(order.amount).toFixed(2),
			currency: order.curr_code,
			returnUrl: `${appUrl}/core/payment/response/${order._id}`,
			custEmail: order.billing_details ? order.billing_details.email : '',
			custMobile: order.billing_details ? order.billing_details.phone : '',
		};

		try {
			const plainString = this._generateString(payload);
			const encData = this._encryptAES(plainString, KEY);

			if (!encData || encData === '') {
				await this._persistCreateOrderFailure(order, 'ENCRYPTION_FAILED', 'Pay10 request encryption failed');
				return this._createErrorResponse('Encryption failed', 'Payment processing error');
			}

			const checksum = this._checksum(plainString, SALT);

			const formdata = {
				encData: encData,
				checksum: checksum,
				merchantId: MERCHANT_ID,
				_id: order._id,
			};

			return {
				success: true,
				render_type: viewTypes.RENDER,
				render_data: {
					type: 'POST_FORM',
					view_name: 'post_form',
					action_url: URL,
					method: 'POST',
					form_fields: formdata,
				},
			};
		} catch (e) {
			console.error('Error in createTransaction pay10_nonseamless', e);
			await this._persistCreateOrderFailure(
				order,
				'CREATE_ORDER_EXCEPTION',
				e.message || 'Pay10 transaction creation failed'
			);
			return this._createErrorResponse('Transaction creation failed', 'Payment processing error');
		}
	}

	/**
	 * Decrypts/verifies the response Pay10 POSTed back to the return URL
	 * (stored on `order.callbackdata`) and classifies the outcome.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { KEY, SALT } = credential;
			const encData = order.callbackdata?.encData || order.callbackdata?.encResponse;

			if (!encData) {
				console.error('Pay10 statusCheck error: No response data received');
				return this._statusFailure('FAILED', 'No response data received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No response data received from Pay10',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const decrypted = this._decryptAES(encData, KEY);
			const statusResp = this._queryStringToObject(decrypted);

			// Verify the response checksum when Pay10 includes one (response
			// verification scheme UNVERIFIED — see go-live checklist). The
			// checksum is assumed to cover the decrypted querystring minus the
			// `checksum` parameter itself.
			if (statusResp.checksum) {
				const signedString = this._stripChecksumParam(decrypted);
				const expected = this._checksum(signedString, SALT);
				if (statusResp.checksum !== expected) {
					console.error('Pay10 statusCheck error: response checksum mismatch');
					return this._statusFailure('FAILED', 'Response checksum verification failed', order, {
						source: FAILURE_SOURCES.OUR_END,
						code: 'CHECKSUM_MISMATCH',
						message: 'Pay10 response checksum verification failed',
						step: FAILURE_STEPS.PAYMENT_RESPONSE,
					});
				}
			}

			if (statusResp.pgTxnId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: statusResp.pgTxnId });
			}

			const status = String(statusResp.status || '').toUpperCase();

			// Acquirer-wise failure classification: only terminal failure
			// statuses produce failure_* fields, so the generic clear-on-success
			// in the persistence layer keeps working.
			const failureDetails = PAY10_FAILURE_STATUSES.includes(status)
				? toStatusFailureFields(classifyPay10Failure(statusResp))
				: {};

			return {
				success: status === 'SUCCESS',
				data: {
					status: true,
					status_code: statusResp.status,
					payment_ref: statusResp.txnId || order.trans_id,
					payment_id: statusResp.pgTxnId || '',
					raw_response: statusResp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Pay10 statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Pay10 status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Pay10 S2S notifications are assumed to carry the same encrypted payload
	 * as the return-URL POST, so we verify and classify them through the same
	 * path as statusCheck (webhook contract UNVERIFIED — see go-live checklist).
	 */
	async webhook(reqId, webhookData, credential) {
		const encData = webhookData?.encData || webhookData?.encResponse;
		return this.statusCheck(
			reqId,
			{ _id: webhookData?._id, trans_id: webhookData?.trans_id, callbackdata: { encData } },
			credential
		);
	}

	/**
	 * Pay10 refunds are assumed dashboard-only — no refund API is described in
	 * the public docs (UNVERIFIED; see go-live checklist).
	 */
	async refund(reqId, order, credential, refundAmount) {
		return {
			success: false,
			message: 'Refund not implemented for Pay10',
			status_code: 'REFUND_NOT_SUPPORTED',
		};
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Persists a `failure_reason`-only update for createOrder failures. Pay10
	 * createOrder never contacts the acquirer (it only builds the encrypted
	 * hosted-page form), so every failure here is OUR_END. Additive — no status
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
			console.error('Failed to persist Pay10 createOrder failure_reason to DB:', _dbErr);
		}
	}

	_createErrorResponse(message, errormsg) {
		return {
			success: false,
			message,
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

	_generateString(data) {
		const keyValuePairs = Object.entries(data).map(([key, value]) => `${key}=${value}`);
		return keyValuePairs.join('&').trim();
	}

	/**
	 * AES-256-CBC encryption of the payload string (scheme UNVERIFIED — see
	 * go-live checklist): key = SHA-256(merchant KEY), static zero IV, hex out.
	 */
	_encryptAES(plainText, merchantKey) {
		try {
			const key = crypto.createHash('sha256').update(merchantKey).digest();
			const iv = Buffer.alloc(16, 0); //NOSONAR // Static IV assumed from comparable hosted-page PGs — UNVERIFIED
			const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
			let encoded = cipher.update(plainText, 'utf8', 'hex');
			encoded += cipher.final('hex');
			return encoded;
		} catch (e) {
			console.error('Pay10 encryption error:', e);
			return null;
		}
	}

	_decryptAES(encText, merchantKey) {
		try {
			const key = crypto.createHash('sha256').update(merchantKey).digest();
			const iv = Buffer.alloc(16, 0); //NOSONAR // Static IV assumed from comparable hosted-page PGs — UNVERIFIED
			const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
			let decoded = decipher.update(encText, 'hex', 'utf8');
			decoded += decipher.final('utf8');
			return decoded;
		} catch (e) {
			console.error('Pay10 decryption error:', e);
			throw e;
		}
	}

	/**
	 * SHA-256 checksum over `plainString + '|' + salt` (scheme UNVERIFIED —
	 * Pay10 may require SHA-512, HMAC, or a different concatenation order).
	 */
	_checksum(plainString, salt) {
		return crypto.createHash('sha256').update(`${plainString}|${salt}`).digest('hex');
	}

	/**
	 * Removes the `checksum` parameter from a decrypted querystring so the
	 * response checksum can be recomputed over the signed portion.
	 */
	_stripChecksumParam(queryString) {
		return queryString
			.split('&')
			.filter((pair) => !pair.startsWith('checksum='))
			.join('&');
	}

	_queryStringToObject(queryString) {
		const keyValuePairs = queryString.split('&');
		const result = {};

		keyValuePairs.forEach((keyValue) => {
			const [key, value] = keyValue.split('=');
			result[key] = decodeURIComponent(value || '');
		});

		return result;
	}
}

module.exports = { Pay10NonSeamlessClient };
