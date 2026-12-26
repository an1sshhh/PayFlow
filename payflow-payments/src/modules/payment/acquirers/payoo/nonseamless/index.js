/**
 * Payoo (Vietnam) non-seamless (hosted checkout) acquirer client.
 *
 * =============================== GO-LIVE HEADER ===============================
 * Payoo's public integration docs are THIN — this is a best-effort scaffold and
 * EVERY item below MUST be verified against the official Payoo merchant
 * integration kit / sandbox before production traffic:
 *
 * - BASE URLs: sandbox `https://newsandbox.payoo.com.vn`, production
 *   `https://newpg.payoo.com.vn`; checkout endpoint assumed `${BASE}/paynow`
 *   (UNVERIFIED — pass the confirmed URL via `credential.URL`).
 * - Credential key names assumed: SHOP_ID, SECRET_KEY (payload encryption),
 *   CHECKSUM_KEY (signature), API_USERNAME (posted as `session`), optional URL
 *   (base override). UNVERIFIED.
 * - Payload encryption: AES-256-CBC with key = SHA-256(SECRET_KEY) and a random
 *   IV prepended to the ciphertext, base64-encoded. **CRITICAL — UNVERIFIED**:
 *   Payoo's exact cipher/key-derivation/IV/encoding scheme is not publicly
 *   documented and WILL likely need adjustment.
 * - Checksum: HMAC-SHA512(data, CHECKSUM_KEY), hex. **CRITICAL — UNVERIFIED**:
 *   some Payoo versions use SHA512(data + APIUsername + APIPassword) instead of
 *   an HMAC.
 * - Payload format assumed JSON (XML in some Payoo versions — UNVERIFIED) with
 *   fields shop_id / shop_title / order_no / amount / order_description /
 *   notify_url / return_url.
 * - Amount: VND integer (no minor units) — `Math.round(Number(order.amount))`.
 * - Status codes: '1'/'success' treated as paid; '0'/'pending'/'processing' as
 *   pending; everything else as failed. UNVERIFIED.
 * - Refund: Payoo refund API is not publicly documented — refund() returns
 *   REFUND_NOT_SUPPORTED (so `convertRefundAmount` is intentionally not used).
 * - Seamless (SL) mode is not applicable for Payoo — hosted redirect only.
 * ==============================================================================
 */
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

// UNVERIFIED (go-live): confirm the sandbox/production hosts and checkout path.
const PAYOO_SANDBOX_BASE = 'https://newsandbox.payoo.com.vn';
// Production base (pass via credential.URL): https://newpg.payoo.com.vn

// UNVERIFIED (go-live): Payoo payment status values. '1'/'success' assumed paid;
// '0'/'pending'/'processing' assumed still in-flight (never classified as failure).
const PAYOO_SUCCESS_STATUSES = ['1', 'success'];
const PAYOO_PENDING_STATUSES = ['0', 'pending', 'processing'];

/**
 * Normalises the Payoo payment status to a lower-cased string.
 * @param {object} statusResp - Decrypted Payoo response object
 * @returns {string}
 */
function getPayooStatus(statusResp = {}) {
	const status =
		statusResp.status !== undefined && statusResp.status !== null ? statusResp.status : statusResp.payment_status;
	return String(status !== undefined && status !== null ? status : '').toLowerCase();
}

/**
 * True when the decrypted Payoo response indicates a successful payment.
 * @param {object} statusResp - Decrypted Payoo response object
 * @returns {boolean}
 */
function isPayooSuccess(statusResp = {}) {
	return PAYOO_SUCCESS_STATUSES.includes(getPayooStatus(statusResp));
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Payoo response. Payoo codes are proprietary (not ISO 8583), so an explicit
 * message is always passed. Customer cancellation on the hosted page maps to
 * USER; everything else is ACQUIRER. Step is '3DS' when the failure text is
 * authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} statusResp - Decrypted Payoo response object
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPayooFailure(statusResp = {}) {
	const status = getPayooStatus(statusResp);
	const rawCode =
		statusResp.error_code !== undefined && statusResp.error_code !== null ? statusResp.error_code : statusResp.status;
	const code = rawCode !== undefined && rawCode !== null ? String(rawCode) : null;
	const message = statusResp.message || statusResp.error_message || statusResp.description || null;
	const isUserCancel = /cancel/i.test(status) || /cancel/i.test(message || '');
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(message || '');
	let step = FAILURE_STEPS.AUTHORIZATION;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	}
	let fallbackMessage = `Payoo payment failed (${code || 'FAILED'})`;
	if (isUserCancel) {
		fallbackMessage = 'Payment cancelled by customer on Payoo page';
	}
	return {
		source: isUserCancel ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: message || fallbackMessage,
		step,
	};
}

class PayooNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.payoo, Type.nonseamless);
	}

	/**
	 * Initiates a Payoo non-seamless (hosted) payment: builds the order payload,
	 * AES-encrypts it with SECRET_KEY, signs it with CHECKSUM_KEY and returns a
	 * POST_FORM render targeting Payoo's hosted checkout.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { SHOP_ID, SECRET_KEY, CHECKSUM_KEY, API_USERNAME, URL } = credential;
		if (!SHOP_ID || !SECRET_KEY || !CHECKSUM_KEY || !API_USERNAME) {
			// Persist acquirer-wise failure classification (additive — status flow unchanged).
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Payoo credentials');
			return {
				success: false,
				message: 'Missing required Payoo credentials',
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					errormsg: 'Payoo configuration error',
				},
			};
		}

		// UNVERIFIED (go-live): payload field names and JSON (vs XML) format.
		// Amount is a VND integer — Payoo has no minor units.
		const payload = {
			shop_id: SHOP_ID,
			shop_title: order.ord_title || '',
			order_no: order.trans_id,
			amount: Math.round(Number(order.amount)),
			order_description: order.desc || '',
			notify_url: `${appUrl}/core/acquirer_webhook/payoo`,
			return_url: `${appUrl}/core/payment/response/${order._id}`,
		};

		try {
			const data = this._encryptAES(JSON.stringify(payload), SECRET_KEY);
			if (!data) {
				await this._persistCreateOrderFailure(order, 'ENCRYPTION_FAILED', 'Payoo request encryption failed');
				return {
					success: false,
					message: 'Encryption failed',
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						errormsg: 'Payment processing error',
					},
				};
			}

			const checksum = this._checksum(data, CHECKSUM_KEY);
			// Payoo matches the notify/return callback to the order via order_no.
			await Order.updateOne({ _id: order._id }, { temp_order_id: payload.order_no });

			const formdata = {
				data,
				checksum,
				session: API_USERNAME,
				_id: order._id,
			};

			return {
				success: true,
				render_type: viewTypes.RENDER,
				render_data: {
					type: 'POST_FORM',
					view_name: 'post_form',
					action_url: `${URL || PAYOO_SANDBOX_BASE}/paynow`,
					method: 'POST',
					form_fields: formdata,
				},
			};
		} catch (e) {
			console.error('Error in createTransaction payoo_nonseamless', e);
			await this._persistCreateOrderFailure(
				order,
				'CREATE_ORDER_EXCEPTION',
				e.message || 'Payoo transaction creation failed'
			);
			return {
				success: false,
				message: 'Transaction creation failed',
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					errormsg: 'Payment processing error',
				},
			};
		}
	}

	/**
	 * Verifies + decrypts the response Payoo POSTed back to the return URL
	 * (stored on order.callbackdata as { data, checksum }).
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { SECRET_KEY, CHECKSUM_KEY } = credential;
			const data = order.callbackdata?.data;
			const checksum = order.callbackdata?.checksum;

			if (!data) {
				console.error('Payoo statusCheck error: No response data received');
				return {
					success: false,
					data: {
						status_code: 'FAILED',
						message: 'No response data received',
						payment_ref: order.trans_id,
						acquirer_transaction_id: '',
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'NO_RESPONSE_DATA',
							message: 'No response data received from Payoo',
							step: FAILURE_STEPS.PAYMENT_RESPONSE,
						}),
					},
				};
			}

			if (!this._verifyChecksum(data, checksum, CHECKSUM_KEY)) {
				console.error('Payoo statusCheck error: checksum verification failed');
				return {
					success: false,
					data: {
						status_code: 'FAILED',
						message: 'Checksum verification failed',
						payment_ref: order.trans_id,
						acquirer_transaction_id: '',
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'CHECKSUM_MISMATCH',
							message: 'Payoo response checksum verification failed',
							step: FAILURE_STEPS.PAYMENT_RESPONSE,
						}),
					},
				};
			}

			const statusResp = JSON.parse(this._decryptAES(data, SECRET_KEY));

			// UNVERIFIED (go-live): Payoo transaction reference field name.
			const acquirerTransactionId = statusResp.payment_id || statusResp.payoo_trans_id || null;
			if (acquirerTransactionId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: acquirerTransactionId });
			}

			// Acquirer-wise failure classification: only for terminal failures —
			// success and pending states never produce failure_* fields, so the
			// generic clear-on-success in the persistence layer keeps working.
			const success = isPayooSuccess(statusResp);
			const isPending = PAYOO_PENDING_STATUSES.includes(getPayooStatus(statusResp));
			let failureDetails = {};
			if (!success && !isPending) {
				failureDetails = toStatusFailureFields(classifyPayooFailure(statusResp));
			}

			const rawStatus =
				statusResp.status !== undefined && statusResp.status !== null ? statusResp.status : statusResp.payment_status;
			const resp = {
				status: true,
				status_code: rawStatus !== undefined && rawStatus !== null ? String(rawStatus) : 'UNKNOWN',
				payment_ref: statusResp.order_no || order.trans_id,
				payment_id: acquirerTransactionId || '',
				raw_response: statusResp,
				...failureDetails,
			};

			return {
				success,
				data: resp,
			};
		} catch (error) {
			console.error('Payoo checkstatusTransaction error:', error);
			return {
				success: false,
				data: {
					status_code: 'ERROR',
					message: error.message,
					payment_ref: order.trans_id,
					acquirer_transaction_id: '',
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: 'STATUS_CHECK_EXCEPTION',
						message: error.message || 'Payoo status check failed',
						step: FAILURE_STEPS.PAYMENT_RESPONSE,
					}),
				},
			};
		}
	}

	/**
	 * Payoo's refund API is not publicly documented — refunds are handled via
	 * the Payoo merchant dashboard until the signed refund endpoint is confirmed.
	 */
	async refund(reqId, order, credential, refundAmount) {
		return {
			success: false,
			message: 'Refund not implemented for Payoo',
			status_code: 'REFUND_NOT_SUPPORTED',
		};
	}

	/**
	 * Handles the Payoo server-to-server notify (webhook): verifies the
	 * checksum, decrypts the payload, maps the payment status and updates the
	 * order located via temp_order_id (= order_no).
	 */
	async webhook(webhookData, credential) {
		try {
			const { SECRET_KEY, CHECKSUM_KEY } = credential || {};
			const data = webhookData?.data;
			const checksum = webhookData?.checksum;

			if (!data || !this._verifyChecksum(data, checksum, CHECKSUM_KEY)) {
				console.error('Payoo webhook error: checksum verification failed');
				return { status: false, message: 'Payoo webhook checksum verification failed', raw_response: webhookData };
			}

			const statusResp = JSON.parse(this._decryptAES(data, SECRET_KEY));
			if (!statusResp.order_no) {
				throw new Error('Missing order_no in Payoo webhook data');
			}

			let status_code = 'FAIL';
			if (isPayooSuccess(statusResp)) {
				status_code = 'CAPTURED';
			} else if (PAYOO_PENDING_STATUSES.includes(getPayooStatus(statusResp))) {
				status_code = 'PENDING';
			}

			const acquirerTransactionId = statusResp.payment_id || statusResp.payoo_trans_id || '';
			// Acquirer-wise failure classification for failed payments only
			// (additive — status mapping above is unchanged).
			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: acquirerTransactionId,
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyPayooFailure(statusResp);
				let step = FAILURE_STEPS.WEBHOOK;
				if (failureInput.step === FAILURE_STEPS.THREE_DS) {
					step = FAILURE_STEPS.THREE_DS;
				}
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					step,
					raw: {
						status: statusResp.status !== undefined && statusResp.status !== null ? statusResp.status : null,
						error_code:
							statusResp.error_code !== undefined && statusResp.error_code !== null ? statusResp.error_code : null,
						message: statusResp.message || statusResp.error_message || null,
					},
				});
			}

			const order = await Order.findOneAndUpdate({ temp_order_id: statusResp.order_no }, webhookUpdate, { new: true });

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: acquirerTransactionId,
				req_body: webhookData,
				acqName: AcqName.payoo + '_' + Type.nonseamless,
			};
		} catch (err) {
			console.error('Payoo webhook error:', err);
			return { status: false, message: err.message, raw_response: webhookData };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Persists a `failure_reason`-only update for createOrder failures. Payoo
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
			console.error('Failed to persist Payoo createOrder failure_reason to DB:', _dbErr);
		}
	}

	/**
	 * Derives the AES-256 key from SECRET_KEY.
	 * UNVERIFIED (go-live): key-derivation scheme (SHA-256 of the secret).
	 * @param {string} secretKey - Payoo SECRET_KEY credential
	 * @returns {Buffer} 32-byte AES key
	 */
	_deriveKey(secretKey) {
		return crypto.createHash('sha256').update(String(secretKey), 'utf8').digest();
	}

	/**
	 * AES-256-CBC encrypts plainText; random 16-byte IV is prepended to the
	 * ciphertext and the whole blob is base64-encoded.
	 * UNVERIFIED (go-live): cipher/IV/encoding scheme.
	 * @param {string} plainText - UTF-8 payload
	 * @param {string} secretKey - Payoo SECRET_KEY credential
	 * @returns {string|null} base64(iv + ciphertext), or null on failure
	 */
	_encryptAES(plainText, secretKey) {
		try {
			const key = this._deriveKey(secretKey);
			const iv = crypto.randomBytes(16);
			const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
			const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
			return Buffer.concat([iv, encrypted]).toString('base64');
		} catch (e) {
			console.error('Payoo encryption error:', e);
			return null;
		}
	}

	/**
	 * Decrypts base64(iv + ciphertext) produced by _encryptAES / Payoo.
	 * UNVERIFIED (go-live): cipher/IV/encoding scheme.
	 * @param {string} encText - base64(iv + ciphertext)
	 * @param {string} secretKey - Payoo SECRET_KEY credential
	 * @returns {string} decrypted UTF-8 payload
	 */
	_decryptAES(encText, secretKey) {
		const key = this._deriveKey(secretKey);
		const buf = Buffer.from(String(encText), 'base64');
		const iv = buf.subarray(0, 16);
		const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv.length === 16 ? iv : Buffer.alloc(16));
		const decoded = Buffer.concat([decipher.update(buf.subarray(16)), decipher.final()]);
		return decoded.toString('utf8');
	}

	/**
	 * Computes the request/response signature.
	 * UNVERIFIED (go-live): HMAC-SHA512(data, CHECKSUM_KEY) hex — some Payoo
	 * versions use SHA512(data + APIUsername + APIPassword) instead.
	 * @param {string} data - Encrypted payload string
	 * @param {string} checksumKey - Payoo CHECKSUM_KEY credential
	 * @returns {string} lower-case hex digest
	 */
	_checksum(data, checksumKey) {
		return crypto.createHmac('sha512', String(checksumKey)).update(String(data), 'utf8').digest('hex');
	}

	/**
	 * Constant-time checksum comparison (length-checked before timingSafeEqual).
	 * @param {string} data - Encrypted payload string
	 * @param {string} receivedChecksum - Checksum received from Payoo
	 * @param {string} checksumKey - Payoo CHECKSUM_KEY credential
	 * @returns {boolean}
	 */
	_verifyChecksum(data, receivedChecksum, checksumKey) {
		if (!receivedChecksum || !checksumKey) {
			return false;
		}
		const expected = Buffer.from(this._checksum(data, checksumKey), 'utf8');
		const received = Buffer.from(String(receivedChecksum).toLowerCase(), 'utf8');
		if (expected.length !== received.length) {
			return false;
		}
		return crypto.timingSafeEqual(expected, received);
	}
}

module.exports = { PayooNonSeamlessClient };
