// src/modules/payment/acquirers/flutterwave/seamless/index.js

const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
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

// Flutterwave Direct card charge (seamless) client.
//
// Flow: card data is collected on the PayFlow host page -> the card payload is
// 3DES-encrypted with the merchant's ENCRYPTION_KEY -> `POST /charges?type=card`
// with `{ client: <encrypted> }` (Bearer secret key). When Flutterwave requires
// 3DS it returns `meta.authorization.mode === 'redirect'` with a redirect URL
// (PayFlow drives the redirect); a straight-through success hands control back to
// our own response handler. statusCheck verifies by transaction id / tx_ref;
// refund posts against the transaction id; webhooks carry a `verif-hash`
// header that must equal the merchant's configured secret hash.
//
// TODO(go-live): built from Flutterwave v3 PUBLIC docs — verify against the
// live merchant account before enabling:
//   - BASE_URL: `https://api.flutterwave.com/v3`.
//   - Credential names: SECRET_KEY (Bearer), ENCRYPTION_KEY (card payload
//     encryption), SECRET_HASH (webhook verif-hash).
//   - CRITICAL — card payload cipher: 3DES-ECB (`des-ede3`), key = the 24-char
//     ENCRYPTION_KEY verbatim, PKCS7 padding, base64 output, payload =
//     JSON string. Verify this exact scheme against Flutterwave's encryption
//     spec before sending live card data.
//   - `amount` units: MAJOR units assumed (e.g. 499.00), sent verbatim.
//   - Charge payload field names (card_number/cvv/expiry_month/expiry_year,
//     2-digit expiry) and the `meta.authorization.mode` values
//     ('redirect' | 'pin' | 'otp' | 'avs_noauth'). Only 'redirect' (3DS) is
//     supported here — pin/otp flows are NOT hosted by PayFlow and fail closed.
//   - Verify endpoints: GET /transactions/{id}/verify and
//     GET /transactions/verify_by_reference?tx_ref=... ; data.status is
//     'successful' | 'failed' | 'pending'.
//   - Refund: POST /transactions/{id}/refund with { amount } (MAJOR units).
//   - Webhook verification: `verif-hash` header equals SECRET_HASH verbatim.

const DEFAULT_BASE_URL = 'https://api.flutterwave.com/v3';
const DEFAULT_CURRENCY = 'KES';

// Flutterwave transaction statuses (charge data / verify data / webhooks).
const FLW_SUCCESS_STATUSES = ['successful'];
const FLW_FAILURE_STATUSES = ['failed', 'cancelled', 'canceled', 'aborted'];
// meta.authorization.mode values that require an interactive step we host.
const FLW_REDIRECT_MODES = ['redirect'];

/**
 * Maps a Flutterwave native refund status to a PayFlow internal status code.
 * Flutterwave refund statuses (from docs): COMPLETED, PENDING, PROCESSING,
 * FAILED — the API surfaces them lower-cased (e.g. 'completed').
 * @param {string} nativeStatus - Flutterwave refund status
 * @param {boolean} isPartial - Whether total refunded < order amount
 */
function mapFlutterwaveRefundStatus(nativeStatus, isPartial) {
	switch (String(nativeStatus || '').toUpperCase()) {
		case 'COMPLETED':
			return isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
		case 'PENDING':
		case 'PROCESSING':
			return 'REFUND_PENDING';
		case 'FAILED':
			return 'REFUND_FAILED';
		default:
			return nativeStatus;
	}
}

/** Parse "MM/YY" or "MM/YYYY" into 2-digit { expiry_month, expiry_year }. */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let year;
	if (yearStr && yearStr.length === 2) {
		year = parseInt(yearStr, 10);
	} else {
		year = parseInt(yearStr, 10) % 100;
	}
	return {
		expiry_month: String(parseInt(month, 10)).padStart(2, '0'),
		expiry_year: String(year).padStart(2, '0'),
	};
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Flutterwave charge/verify/webhook payload or API error body (mirrors the
 * NSL client). Flutterwave codes are proprietary — an explicit message is
 * always passed. Cancellation maps to USER; API validation/auth errors
 * (top-level status 'error') map to OUR_END; declines map to ACQUIRER. Step is
 * '3DS' when the failure text is authentication-related, else `defaultStep`.
 * @param {object} payload - Flutterwave transaction data or error body
 * @param {string} defaultStep - Step to record when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyFlutterwaveFailure(payload = {}, defaultStep) {
	const status = String(payload.status || '').toLowerCase();
	const code = payload.charge_response_code || payload.code || payload.processor_response || payload.status || null;
	const message = payload.processor_response || payload.message || payload.narration || 'Flutterwave payment failed';
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(String(message));
	let source;
	if (['cancelled', 'canceled', 'aborted', 'abandoned'].includes(status)) {
		source = FAILURE_SOURCES.USER;
	} else if (status === 'error') {
		// Top-level API error body (validation / auth) rather than a decline.
		source = FAILURE_SOURCES.OUR_END;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
	}
	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = defaultStep || FAILURE_STEPS.AUTHORIZATION;
	}
	let finalMessage = message;
	if (source === FAILURE_SOURCES.USER) {
		finalMessage = 'Payment cancelled by customer';
	}
	return { source, code, message: finalMessage, step };
}

class FlutterwaveSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.flutterwave, Type.seamless);
	}

	/**
	 * Charges the card server-to-server (Direct card charge). Card data is
	 * collected on the PayFlow host page, 3DES-encrypted, and sent to Flutterwave
	 * directly; PayFlow drives the 3DS redirect. Only CARD is supported.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const pt = order.payment_method_details?.type;
		if (pt !== 'CARD') {
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: `Flutterwave seamless supports CARD only, got ${pt}` },
			};
		}

		const { SECRET_KEY, ENCRYPTION_KEY } = credential;
		if (!SECRET_KEY || !ENCRYPTION_KEY) {
			// Fail closed — never send raw card data without the encryption key.
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Flutterwave credentials');
			return this._renderError('Flutterwave configuration error');
		}

		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const cd = order.payment_method_details.card_details;
			const { expiry_month, expiry_year } = parseExpiry(cd.exp_date);

			const chargePayload = {
				card_number: cd.card_number,
				cvv: cd.card_cvv,
				expiry_month,
				expiry_year,
				currency: (order.curr_code || DEFAULT_CURRENCY).toUpperCase(),
				amount: Number(order.amount),
				tx_ref: order.trans_id,
				email: order.customer_email,
				fullname: `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim(),
				phone_number: order.customer_mobile,
				redirect_url: `${appUrl}/core/payment/response/${order._id}`,
			};

			const response = await axios.post(
				`${baseUrl}/charges?type=card`,
				{ client: this._encryptPayload(chargePayload, ENCRYPTION_KEY) },
				{
					headers: { Authorization: `Bearer ${SECRET_KEY}`, 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.flutterwave, type: Type.seamless, steps: Steps.charge },
				}
			);

			const resp = response.data || {};
			const txn = resp.data || {};
			const update = { temp_order_id: order.trans_id };
			if (txn.id) {
				update.acquirer_transaction_id = String(txn.id);
			}
			await Order.updateOne({ _id: order._id }, update);

			// 3DS / additional authentication required -> redirect the customer.
			const authorization = resp.meta?.authorization || {};
			const mode = String(authorization.mode || '').toLowerCase();
			if (FLW_REDIRECT_MODES.includes(mode)) {
				const redirectUrl = authorization.redirect || authorization.redirect_url;
				if (redirectUrl) {
					return {
						status: true,
						type: viewTypes.POST_FORM,
						form: '',
						method: 'get',
						action_url: redirectUrl,
					};
				}
				await this._persistCreateOrderFailure(
					order,
					'NO_REDIRECT_URL',
					'Flutterwave requires 3DS but returned no redirect URL',
					{ source: FAILURE_SOURCES.ACQUIRER, step: FAILURE_STEPS.THREE_DS }
				);
				return this._renderError('Payment processing error');
			}
			if (mode && mode !== 'noauth') {
				// pin / otp / avs_noauth — interactive flows PayFlow does not host.
				await this._persistCreateOrderFailure(
					order,
					'UNSUPPORTED_AUTH_MODE',
					`Flutterwave requested unsupported authorization mode '${mode}'`,
					{ source: FAILURE_SOURCES.OUR_END, step: FAILURE_STEPS.AUTHORIZATION }
				);
				return this._renderError('Payment processing error');
			}

			// Straight-through success / pending -> hand control back to our own
			// response handler to reconcile via statusCheck.
			const txnStatus = String(txn.status || '').toLowerCase();
			if (resp.status === 'success' && !FLW_FAILURE_STATUSES.includes(txnStatus)) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline — persist acquirer-wise classification
			// (additive; the status flow is unchanged).
			const failureInput = classifyFlutterwaveFailure(
				FLW_FAILURE_STATUSES.includes(txnStatus) ? txn : resp,
				FAILURE_STEPS.CREATE_ORDER
			);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								id: txn.id || null,
								status: txn.status || resp.status || null,
								processor_response: txn.processor_response || null,
								message: resp.message || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Flutterwave createOrder failure_reason to DB:', _dbErr.message);
			}
			return this._renderError(`Flutterwave payment failed (status: ${txn.status || resp.status})`);
		} catch (e) {
			const apiError = e.response?.data?.message || e.message || 'Flutterwave transaction creation failed';
			console.error('FlutterwaveSeamlessClient createOrder error:', apiError);
			await this._persistCreateOrderFailure(order, e.response?.data?.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._renderError('Payment processing error');
		}
	}

	/**
	 * Verifies the transaction server-side — by Flutterwave transaction id when
	 * available, otherwise by tx_ref.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const transactionId = order.callbackdata?.transaction_id || order.acquirer_transaction_id;
			const txRef = order.temp_order_id || order.trans_id;
			if (!transactionId && !txRef) {
				throw new Error('Missing transaction reference for status check');
			}

			let url;
			if (transactionId) {
				url = `${baseUrl}/transactions/${transactionId}/verify`;
			} else {
				url = `${baseUrl}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`;
			}

			const response = await axios.get(url, {
				headers: { Authorization: `Bearer ${credential.SECRET_KEY}` },
				metadata: { reqId, order, name: AcqName.flutterwave, type: Type.seamless, steps: Steps.statusCheck },
			});

			const txn = response.data?.data || {};
			if (txn.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: String(txn.id) });
			}

			const status = String(txn.status || '').toLowerCase();
			const isSuccess = FLW_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (FLW_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyFlutterwaveFailure(txn, FAILURE_STEPS.AUTHORIZATION));
			}

			const paymentStatusData = {
				status: true,
				status_code: txn.status,
				payment_ref: txn.tx_ref || order.trans_id,
				payment_id: txn.id ? String(txn.id) : '',
				raw_response: response.data,
				...failureDetails,
			};

			// 2) Always fetch the refund status too (optional — present only when
			//    Flutterwave has refunds for the order).
			const refundStatus = await this.fetchRefundStatus(reqId, order, credential);

			// 3) Compose the response — refund status wins when a refund exists.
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

			return {
				success: isSuccess,
				data,
			};
		} catch (error) {
			console.error('FlutterwaveSeamlessClient statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: error.message || 'Status check failed',
					payment_ref: order.trans_id,
					raw_response: error.response?.data || { error: error.message },
					...toStatusFailureFields({
						source,
						code: 'STATUS_CHECK_EXCEPTION',
						message: error.message || 'Flutterwave status check failed',
						step: FAILURE_STEPS.PAYMENT_RESPONSE,
					}),
				},
			};
		}
	}

	/**
	 * Fetch refund status for an order by querying all refund records from the
	 * refund model and calling Flutterwave's GET /refunds/{id} for each one.
	 * Returns a normalized refund status object — or null when no refunds exist
	 * or the API fails (so statusCheck falls back to the payment status).
	 * status_code is the mapped PayFlow internal code via mapFlutterwaveRefundStatus().
	 */
	async fetchRefundStatus(reqId, order, credential) {
		try {
			const refundRecords = await Refund.find({ trans_id: order.trans_id }).lean();
			if (!refundRecords || refundRecords.length === 0) {
				return null;
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			// For each refund record with an acq_refund_id, call Flutterwave's
			// GET /refunds/{id} to get its current status from Flutterwave.
			const results = await Promise.all(
				refundRecords
					.filter((r) => r.acq_refund_id)
					.map(async (refund) => {
						try {
							const resp = await axios.get(`${baseUrl}/refunds/${refund.acq_refund_id}`, {
								headers: { Authorization: `Bearer ${credential.SECRET_KEY}` },
								metadata: {
									reqId,
									name: AcqName.flutterwave,
									type: Type.seamless,
									steps: Steps.fetchRefunds,
								},
							});
							// GET /refunds/{id} returns the refund object directly (no
							// { status, message, data } envelope). A refund object is
							// identified by an `id` — skip error bodies ({ status:'error' })
							// and defensively unwrap a documented success envelope if present.
							const body = resp.data || {};
							const refundData = body.data && typeof body.data === 'object' && body.data.id != null ? body.data : body;
							if (!refundData || refundData.id == null || refundData.status === 'error') {
								return null;
							}
							return refundData;
						} catch (err) {
							return null;
						}
					})
			);

			const flwRefunds = results.filter(Boolean);
			if (flwRefunds.length === 0) {
				return null;
			}

			// Use the latest refund's status as the aggregate status.
			const latest = flwRefunds[flwRefunds.length - 1];
			const nativeStatus = String(latest.status || '').toUpperCase();

			// Determine partial vs full refund. Flutterwave refund amounts come back
			// in MAJOR units (amount_refunded), while order.amount is stored in
			// MINOR units — compare in the same (major) units.
			const totalRefunded = flwRefunds.reduce((sum, r) => sum + Number(r.amount_refunded || r.amount || 0), 0);
			const isPartial = totalRefunded < Number(order.amount) / 100;
			const mappedStatus = mapFlutterwaveRefundStatus(nativeStatus, isPartial);

			return {
				status_code: mappedStatus,
				payment_ref: String(latest.id ?? ''),
				payment_id: String(latest.id ?? ''),
				refund_id: String(latest.id ?? ''),
				payment_type: 'refund',
				message: latest.comment || `Flutterwave refund ${mappedStatus}`,
				// Complete Flutterwave refund status data for all refunds.
				raw_response: flwRefunds,
			};
		} catch (error) {
			console.error('Error in Flutterwave refund status check:', error);
			return null;
		}
	}

	/** Refunds a captured transaction (full or partial) by transaction id. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const transactionId = order.acquirer_transaction_id || order.temp_order_id;
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.flutterwave, Type.seamless);

			const response = await axios.post(
				`${baseUrl}/transactions/${transactionId}/refund`,
				{ amount: convertedAmount },
				{
					headers: { Authorization: `Bearer ${credential.SECRET_KEY}`, 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.flutterwave, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			return {
				success: true,
				status_code: response.data?.data?.status || response.data?.status,
				refundid: response.data?.data?.id ? String(response.data.data.id) : '',
				raw_response: response.data,
			};
		} catch (error) {
			console.error('FlutterwaveSeamlessClient refund error:', error.response?.data?.message || error.message);
			return {
				success: false,
				message: error.response?.data?.message || error.message,
				error_code: error.response?.status,
				raw_response: error.response?.data || { error: error.message },
			};
		}
	}

	/**
	 * Verifies a Flutterwave webhook: the `verif-hash` header must equal the
	 * merchant's configured secret hash (SECRET_HASH). The dispatcher passes the
	 * acquirer credential on `webhookData.credential`.
	 */
	async webhook(webhookData) {
		try {
			const { headers = {}, body = {}, credential = {} } = webhookData || {};
			const signature = headers['verif-hash'] || webhookData.signature || '';
			const verified = this._verifyHash(signature, credential.SECRET_HASH);

			const txn = body.data || body;
			const status = String(txn.status || '').toLowerCase();
			const isSuccess = FLW_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (verified && FLW_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyFlutterwaveFailure(txn, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: txn.status,
					payment_ref: txn.tx_ref,
					payment_id: txn.id ? String(txn.id) : '',
					event_type: body.event,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('FlutterwaveSeamlessClient webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Encrypts the card charge payload per Flutterwave's spec: 3DES-ECB
	 * (`des-ede3`, no IV, PKCS7 padding) keyed by the 24-char ENCRYPTION_KEY,
	 * over the JSON-stringified payload, base64-encoded.
	 * TODO(go-live): CRITICAL — verify this exact cipher/key derivation against
	 * Flutterwave's current encryption spec before sending live card data.
	 * @param {object} payload - Plain charge payload (contains PAN/CVV — never log)
	 * @param {string} encryptionKey - Merchant's Flutterwave encryption key
	 * @returns {string} base64 ciphertext
	 */
	_encryptPayload(payload, encryptionKey) {
		const cipher = crypto.createCipheriv('des-ede3', Buffer.from(String(encryptionKey), 'utf8'), null);
		let encrypted = cipher.update(JSON.stringify(payload), 'utf8', 'base64');
		encrypted += cipher.final('base64');
		return encrypted;
	}

	/**
	 * Compares the webhook `verif-hash` header against the configured secret
	 * hash (length-checked timingSafeEqual — it throws on unequal lengths).
	 */
	_verifyHash(signature, secretHash) {
		if (!signature || !secretHash) {
			return false;
		}
		const expected = Buffer.from(String(secretHash));
		const provided = Buffer.from(String(signature));
		return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
	}

	_renderError(message) {
		return {
			status: false,
			type: viewTypes.RENDER,
			render_data: { view_name: 'error', message },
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
						step: overrides.step || FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Flutterwave createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { FlutterwaveSeamlessClient };
