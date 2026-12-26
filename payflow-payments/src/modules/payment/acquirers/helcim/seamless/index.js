// src/modules/payment/acquirers/helcim/seamless/index.js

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

// Helcim server-to-server (seamless) raw-card client — Helcim Payment API v2.
//
// Flow: card data is collected on the PayFlow host page and sent S2S via
// POST /payment/purchase with `cardData` -> Helcim responds synchronously with
// { transactionId, status: 'APPROVED' | 'DECLINED' }. Helcim direct card
// purchases normally do NOT involve a 3DS redirect (documented below); if a
// redirect URL ever appears on the response we honour it. statusCheck re-reads
// the card transaction; refund posts against the original transaction.
// Amounts are MAJOR units with 2dp (e.g. 49.90).
//
// TODO(go-live): built from PUBLIC Helcim API v2 docs, NOT a merchant spec.
// Verify against the live Helcim account:
//   - BASE_URL: `https://api.helcim.com/v2` assumed (credential.BASE_URL override).
//   - Credential names: API_TOKEN (header `api-token`), WEBHOOK_VERIFIER_TOKEN.
//   - Purchase body: { amount, currency, ipAddress, cardData: { cardNumber,
//     cardExpiry 'MMYY', cardCVV } } assumed; confirm field names and whether
//     billing address (AVS) fields are required by the account.
//   - cardExpiry format: 'MMYY' assumed (converted from our 'MM/YY').
//   - 3DS: Helcim direct API purchases are typically non-3DS (merchant bears
//     liability); no 3DS challenge flow is wired. If the account enforces 3DS
//     via Helcim.js tokens, this raw-card path must be revisited.
//   - Transaction statuses: 'APPROVED' / 'DECLINED' assumed.
//   - statusCheck: GET /card-transactions/{transactionId} assumed.
//   - Refund: POST /payment/refund { amount, currency, originalTransactionId,
//     ipAddress } assumed; HELCIM_SL has no convertRefundAmount entry so the
//     default (major-unit pass-through) branch applies — verify.
//   - Idempotency: Helcim expects a 25-char `idempotency-key` header; we derive
//     one deterministically (sha256 slice) — confirm accepted format.
//   - Webhook: standard-webhooks style HMAC-SHA256 base64 of
//     `id.timestamp.rawBody` keyed by the (base64-decoded) verifier token,
//     headers `webhook-id` / `webhook-timestamp` / `webhook-signature`
//     ('v1,<sig>') assumed. Webhook bodies carry { id, type } only — no
//     status; final status comes from statusCheck.

const DEFAULT_BASE_URL = 'https://api.helcim.com/v2';

const HELCIM_SUCCESS_STATUSES = ['APPROVED'];
const HELCIM_FAILURE_STATUSES = ['DECLINED'];

/**
 * Flattens a Helcim `errors` body (string, or object of field -> message(s))
 * into a single readable string.
 * @param {string|object|null|undefined} errors - Helcim error payload
 * @returns {string|null}
 */
function flattenHelcimErrors(errors) {
	if (!errors) {
		return null;
	}
	if (typeof errors === 'string') {
		return errors;
	}
	if (typeof errors === 'object') {
		return Object.entries(errors)
			.map(([field, msg]) => `${field}: ${Array.isArray(msg) ? msg.join(', ') : msg}`)
			.join('; ');
	}
	return String(errors);
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Helcim payload — a transaction with status 'DECLINED' or an error body with
 * `errors`. Helcim codes are proprietary (not ISO 8583), so an explicit
 * message is always passed. A genuine DECLINED transaction is an ACQUIRER
 * failure; validation `errors` without a declined status are OUR_END. Step is
 * '3DS' when the failure text is authentication-related, otherwise
 * `defaultStep`.
 * @param {object} payload - Helcim transaction / error body ({ status, errors, transactionId })
 * @param {string} defaultStep - Step to record when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyHelcimFailure(payload = {}, defaultStep) {
	const status = String(payload.status || '').toUpperCase();
	const errorText = flattenHelcimErrors(payload.errors);
	const isDeclined = HELCIM_FAILURE_STATUSES.includes(status);
	let source;
	let code;
	let message;
	if (isDeclined) {
		source = FAILURE_SOURCES.ACQUIRER;
		code = payload.status;
		message = errorText || 'Helcim payment declined';
	} else if (errorText) {
		source = FAILURE_SOURCES.OUR_END;
		code = 'VALIDATION_ERROR';
		message = errorText;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		code = payload.status || null;
		message = `Helcim payment failed (${payload.status || 'UNKNOWN'})`;
	}
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(String(message));
	return {
		source,
		code,
		message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : defaultStep || FAILURE_STEPS.AUTHORIZATION,
	};
}

/**
 * Converts our 'MM/YY' (or 'MM/YYYY') expiry into Helcim's 'MMYY' format.
 * @param {string} expDate - Expiry as collected on the host page
 * @returns {string}
 */
function toCardExpiry(expDate) {
	const digits = String(expDate || '').replace(/\D/g, '');
	const month = digits.slice(0, 2);
	const year = digits.slice(-2);
	return `${month}${year}`;
}

/**
 * Derives a deterministic 25-character idempotency key from a seed (Helcim
 * expects a 25-char `idempotency-key` header value).
 * @param {string} seed - Stable seed (e.g. trans_id + step)
 * @returns {string}
 */
function idempotencyKey(seed) {
	return crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, 25);
}

class HelcimSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.helcim, Type.seamless);
	}

	/**
	 * Run a Helcim card purchase server-to-server (seamless). Card data is
	 * collected on the PayFlow host page and sent to Helcim directly; the
	 * response is synchronous (APPROVED / DECLINED — 3DS is normally not part
	 * of Helcim's direct card API). Only CARD is supported.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const pt = order.payment_method_details?.type;
		if (pt !== 'CARD') {
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: `Helcim seamless supports CARD only, got ${pt}` },
			};
		}

		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			if (!credential.API_TOKEN) {
				await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Helcim credentials');
				return this._renderError('Helcim configuration error');
			}

			const cd = order.payment_method_details.card_details;
			const payload = {
				amount: Number(Number(order.amount).toFixed(2)),
				currency: (order.curr_code || '').toUpperCase(),
				ipAddress: order.ipaddress || '0.0.0.0',
				cardData: {
					cardNumber: cd.card_number,
					cardExpiry: toCardExpiry(cd.exp_date),
					cardCVV: cd.card_cvv,
				},
			};

			const response = await axios.post(`${baseUrl}/payment/purchase`, payload, {
				headers: {
					...this._authHeaders(credential),
					'idempotency-key': idempotencyKey(`${order.trans_id}_purchase`),
				},
				metadata: { reqId, order, name: AcqName.helcim, type: Type.seamless, steps: Steps.createOrder },
			});

			const txn = response.data || {};
			if (txn.transactionId) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: String(txn.transactionId) });
			}

			// Helcim direct purchases do not normally require 3DS; honour a
			// redirect if the account ever returns one.
			const redirectUrl = txn.redirectUrl || txn.redirect_url;
			if (redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			const status = String(txn.status || '').toUpperCase();
			if (HELCIM_SUCCESS_STATUSES.includes(status)) {
				// Approved -> hand control back to our own response handler.
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline / failure — persist acquirer-wise classification
			// (additive; the status flow is unchanged).
			const failureInput = classifyHelcimFailure(txn, FAILURE_STEPS.CREATE_ORDER);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								transactionId: txn.transactionId || null,
								status: txn.status || null,
								errors: flattenHelcimErrors(txn.errors),
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Helcim createOrder failure_reason to DB:', _dbErr.message);
			}
			return this._renderError(`Helcim payment failed (status: ${txn.status || 'UNKNOWN'})`);
		} catch (e) {
			const apiError = flattenHelcimErrors(e.response?.data?.errors) || e.message || 'Helcim payment failed';
			console.error('HelcimSeamlessClient createOrder error:', apiError);
			const errBody = e.response?.data;
			let failureInput;
			if (errBody && (errBody.errors || errBody.status)) {
				failureInput = classifyHelcimFailure(errBody, FAILURE_STEPS.CREATE_ORDER);
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: apiError,
					step: FAILURE_STEPS.CREATE_ORDER,
				};
			}
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: errBody ? { status: errBody.status || null, errors: flattenHelcimErrors(errBody.errors) } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Helcim createOrder failure_reason to DB:', _dbErr.message);
			}
			return this._renderError('Payment processing error');
		}
	}

	/** Query a Helcim card transaction's status. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			const response = await axios.get(`${baseUrl}/card-transactions/${order.temp_order_id}`, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.helcim, type: Type.seamless, steps: Steps.statusCheck },
			});

			const txn = response.data || {};
			if (txn.transactionId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: String(txn.transactionId) });
			}

			const status = String(txn.status || '').toUpperCase();
			const isSuccess = HELCIM_SUCCESS_STATUSES.includes(status);
			const failureDetails = isSuccess
				? {}
				: toStatusFailureFields(classifyHelcimFailure(txn, FAILURE_STEPS.AUTHORIZATION));

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: txn.status,
					payment_ref: txn.invoiceNumber || order.trans_id,
					payment_id: txn.transactionId ? String(txn.transactionId) : '',
					raw_response: txn,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('HelcimSeamlessClient statusCheck error:', error.message);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: error.message || 'Status check failed',
					payment_ref: order.trans_id,
					raw_response: error.response?.data || { error: error.message },
					...toStatusFailureFields({
						source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
						code: 'STATUS_CHECK_EXCEPTION',
						message: error.message || 'Helcim status check failed',
						step: FAILURE_STEPS.AUTHORIZATION,
					}),
				},
			};
		}
	}

	/** Refund a captured Helcim card transaction (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.helcim, Type.seamless);
			const payload = {
				amount: convertedAmount,
				currency: (order.curr_code || '').toUpperCase(),
				originalTransactionId: order.temp_order_id,
				ipAddress: order.ipaddress || '0.0.0.0',
			};

			const response = await axios.post(`${baseUrl}/payment/refund`, payload, {
				headers: {
					...this._authHeaders(credential),
					'idempotency-key': idempotencyKey(`${order.trans_id}_refund_${Date.now()}`),
				},
				metadata: { reqId, order, name: AcqName.helcim, type: Type.seamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: response.data?.status,
				refundid: response.data?.transactionId ? String(response.data.transactionId) : '',
				raw_response: response.data,
			};
		} catch (error) {
			const apiError = flattenHelcimErrors(error.response?.data?.errors) || error.message;
			console.error('HelcimSeamlessClient refund error:', apiError);
			return {
				success: false,
				message: apiError,
				error_code: error.response?.status,
				raw_response: error.response?.data || { error: error.message },
			};
		}
	}

	/**
	 * Verifies a Helcim webhook (standard-webhooks style): HMAC-SHA256 base64 of
	 * `webhook-id.webhook-timestamp.rawBody` keyed by the base64-decoded
	 * verifier token, compared against the `webhook-signature` header
	 * ('v1,<base64sig>', possibly space-separated list). The dispatcher passes
	 * the acquirer credential on `webhookData.credential`. Helcim webhook
	 * bodies carry only { id, type } — no status — so the final status must be
	 * reconciled via statusCheck.
	 */
	async webhook(webhookData) {
		try {
			const { headers = {}, rawBody = '', body = {}, credential = {} } = webhookData || {};
			const verified = this._verifyWebhookSignature(headers, rawBody, credential.WEBHOOK_VERIFIER_TOKEN);

			return {
				success: verified,
				verified,
				data: {
					status_code: body.type || 'PENDING',
					payment_id: body.id ? String(body.id) : '',
					payment_ref: '',
					raw_response: body,
				},
			};
		} catch (error) {
			console.error('HelcimSeamlessClient webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeaders(credential) {
		return {
			'api-token': credential.API_TOKEN,
			'Content-Type': 'application/json',
		};
	}

	_verifyWebhookSignature(headers, rawBody, verifierToken) {
		if (!verifierToken) {
			return false;
		}
		const webhookId = headers['webhook-id'] || '';
		const timestamp = headers['webhook-timestamp'] || '';
		const signatureHeader = headers['webhook-signature'] || '';
		if (!signatureHeader) {
			return false;
		}
		const secret = Buffer.from(String(verifierToken).replace(/^whsec_/, ''), 'base64');
		const expected = crypto
			.createHmac('sha256', secret)
			.update(`${webhookId}.${timestamp}.${rawBody}`)
			.digest('base64');
		const expectedBuf = Buffer.from(expected);
		return String(signatureHeader)
			.split(' ')
			.some((part) => {
				const sig = part.includes(',') ? part.split(',')[1] : part;
				const sigBuf = Buffer.from(String(sig || ''));
				return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
			});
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
			console.error('Failed to persist Helcim createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { HelcimSeamlessClient };
