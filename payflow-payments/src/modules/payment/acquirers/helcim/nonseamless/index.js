// src/modules/payment/acquirers/helcim/nonseamless/index.js

const crypto = require('crypto');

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

// Helcim hosted-checkout (HelcimPay.js) non-seamless client.
//
// Flow: POST /helcim-pay/initialize with the purchase amount -> Helcim returns
// { checkoutToken, secretToken }. We persist the checkoutToken as
// temp_order_id and redirect the customer to the hosted pay page built from
// it. Helcim posts the transaction result back / statusCheck reads the card
// transaction. Amounts are MAJOR units with 2dp (e.g. 49.90).
//
// TODO(go-live): built from PUBLIC Helcim API v2 docs, NOT a merchant spec.
// Verify against the live Helcim account:
//   - BASE_URL: `https://api.helcim.com/v2` assumed (credential.BASE_URL override).
//   - Credential names: API_TOKEN (header `api-token`), WEBHOOK_VERIFIER_TOKEN.
//   - HOSTED REDIRECT MECHANISM (CRITICAL, UNVERIFIED): HelcimPay.js is
//     normally a JS overlay rendered on the merchant page via the
//     checkoutToken — Helcim does not publicly document a standalone hosted
//     redirect URL. DEFAULT_HOSTED_PAY_URL below is an assumption; confirm the
//     merchant's hosted redirect mechanism (credential.HOSTED_PAY_URL) or
//     switch to serving HelcimPay.js on a PayFlow-hosted page.
//   - statusCheck lookup: GET /card-transactions/{id} needs a card TRANSACTION
//     id — the checkoutToken is NOT one. We prefer acquirer_transaction_id /
//     callbackdata.transactionId and only fall back to temp_order_id; confirm
//     how the transaction id reaches us (webhook / return payload).
//   - Transaction statuses: 'APPROVED' / 'DECLINED' assumed.
//   - Refund: POST /payment/refund { amount, currency, originalTransactionId,
//     ipAddress } assumed; HELCIM_* has no convertRefundAmount entry so the
//     default (major-unit pass-through) branch applies — verify.
//   - Idempotency: Helcim expects a 25-char `idempotency-key` header; we derive
//     one deterministically (sha256 slice) — confirm accepted format.
//   - Webhook: standard-webhooks style HMAC-SHA256 base64 of
//     `id.timestamp.rawBody` keyed by the (base64-decoded) verifier token,
//     headers `webhook-id` / `webhook-timestamp` / `webhook-signature`
//     ('v1,<sig>') assumed. Webhook bodies carry { id, type } only — no
//     status; final status comes from statusCheck.

const DEFAULT_BASE_URL = 'https://api.helcim.com/v2';
// UNVERIFIED go-live-critical assumption — see header note on the hosted
// redirect mechanism.
const DEFAULT_HOSTED_PAY_URL = 'https://secure.helcim.app/helcim-pay';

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
 * Derives a deterministic 25-character idempotency key from a seed (Helcim
 * expects a 25-char `idempotency-key` header value).
 * @param {string} seed - Stable seed (e.g. trans_id + step)
 * @returns {string}
 */
function idempotencyKey(seed) {
	return crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, 25);
}

class HelcimNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.helcim, Type.nonseamless);
	}

	/**
	 * Initialise a HelcimPay checkout session and redirect the customer to the
	 * hosted pay page built from the returned checkoutToken.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_TOKEN } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const hostedPayUrl = credential.HOSTED_PAY_URL || DEFAULT_HOSTED_PAY_URL;

		if (!API_TOKEN) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Helcim credentials');
			return this._createErrorResponse('Helcim configuration error');
		}

		try {
			const payload = {
				paymentType: 'purchase',
				amount: Number(Number(order.amount).toFixed(2)),
				currency: (order.curr_code || '').toUpperCase(),
			};

			const response = await axios.post(`${baseUrl}/helcim-pay/initialize`, payload, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.helcim, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			if (resp.checkoutToken) {
				// secretToken is used server-side to validate the HelcimPay result
				// hash — never log it or send it to the browser.
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.checkoutToken });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: `${hostedPayUrl}/${resp.checkoutToken}`,
						form_fields: { checkoutToken: resp.checkoutToken },
						method: 'GET',
					},
					acquirer_type: `${AcqName.helcim}_${Type.nonseamless}`,
				};
			}

			const failureInput = classifyHelcimFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			if (!resp.errors) {
				failureInput.message = 'Helcim checkout initialization failed';
				failureInput.code = 'INITIALIZE_FAILED';
				failureInput.source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, failureInput.code, failureInput.message, {
				source: failureInput.source,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const apiError =
				flattenHelcimErrors(e.response?.data?.errors) || e.message || 'Helcim checkout initialization failed';
			console.error('Error in createOrder helcim_nonseamless:', apiError);
			await this._persistCreateOrderFailure(order, String(e.response?.status || 'CREATE_ORDER_EXCEPTION'), apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/** Query a Helcim card transaction's status. */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			// GET /card-transactions/{id} needs a card TRANSACTION id — the
			// checkoutToken saved by createOrder is not one; prefer the transaction
			// id from the webhook / return payload (see go-live header).
			const transactionId =
				order.acquirer_transaction_id ||
				order.callbackdata?.transactionId ||
				order.callbackdata?.cardTransactionId ||
				order.temp_order_id;
			if (!transactionId) {
				return this._statusFailure('FAILED', 'No Helcim transaction reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Helcim transaction id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/card-transactions/${transactionId}`, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.helcim, type: Type.nonseamless, steps: Steps.statusCheck },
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
			console.error('Helcim statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Helcim status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/** Refund a captured Helcim card transaction (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.helcim, Type.nonseamless);
			const payload = {
				amount: convertedAmount,
				currency: (order.curr_code || '').toUpperCase(),
				originalTransactionId: order.acquirer_transaction_id || order.temp_order_id,
				ipAddress: order.ipaddress || '0.0.0.0',
			};

			const response = await axios.post(`${baseUrl}/payment/refund`, payload, {
				headers: {
					...this._authHeaders(credential),
					'idempotency-key': idempotencyKey(`${order.trans_id}_refund_${Date.now()}`),
				},
				metadata: { reqId, order, name: AcqName.helcim, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: response.data?.status,
				refundid: response.data?.transactionId ? String(response.data.transactionId) : '',
				raw_response: response.data,
			};
		} catch (error) {
			const apiError = flattenHelcimErrors(error.response?.data?.errors) || error.message;
			console.error('Helcim refund error:', apiError);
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
	 * ('v1,<base64sig>', possibly space-separated list). Helcim webhook bodies
	 * carry only { id, type } — no status — so the final status must be
	 * reconciled via statusCheck.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const verified = this._verifyWebhookSignature(headers, rawBody, credential?.WEBHOOK_VERIFIER_TOKEN);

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
			console.error('Helcim webhook error:', error.message);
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

module.exports = { HelcimNonSeamlessClient };
