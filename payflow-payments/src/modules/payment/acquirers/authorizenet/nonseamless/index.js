const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Authorize.Net "Accept Hosted" non-seamless client.
//
// Flow: createOrder POSTs `getHostedPaymentPageRequest` to the JSON transaction
// API and receives a one-time `token`; we POST that token as a form to the
// Accept Hosted payment page, which collects card data and 3DS off-site.
// Authorize.Net redirects the customer back to our response URL; statusCheck
// reads the transaction via `getTransactionDetailsRequest`. Webhooks are signed
// with `X-ANET-Signature` (HMAC-SHA512 over the raw body, hex, upper-cased).
//
// TODO(go-live): confirm the following against the merchant's Authorize.Net
// account before enabling in production:
//   - BASE_URL: sandbox `https://apitest.authorize.net`, prod
//     `https://api.authorize.net` (endpoint path `/xml/v1/request.api`).
//   - HOSTED_URL: sandbox `https://test.authorize.net/payment/payment`, prod
//     `https://accept.authorize.net/payment/payment`.
//   - Credentials: `API_LOGIN_ID`, `TRANSACTION_KEY`, `SIGNATURE_KEY` (webhook).
//     Never log TRANSACTION_KEY / SIGNATURE_KEY.
//   - Response-parsing quirk: Authorize.Net JSON responses are returned as text
//     prefixed with a UTF-8 BOM (\uFEFF). `_parseAnetResponse` strips it before
//     JSON.parse; if axios already deserialised the body we use it as-is.
//   - currencyCode: Accept Hosted settles in the merchant *account* currency;
//     `order.curr_code` is forwarded but the merchant must confirm their account
//     supports it, else Authorize.Net rejects the transaction.
//   - amount is sent in MAJOR units with 2 decimals (Number(amount).toFixed(2)).
//   - transactionStatus meanings (statusCheck):
//       authorizedPendingCapture / capturedPendingSettlement /
//       settledSuccessfully = SUCCESS; declined / generalError /
//       FDSPendingReview / voided = failure.
//     transaction.responseCode: 1 approved, 2 declined, 3 error, 4 held.
//   - webhook X-ANET-Signature scheme: header value is `sha512=<HEXUPPER>` where
//     <HEX> = HMAC_SHA512(rawBody, SIGNATURE_KEY). Verified with a length check
//     before crypto.timingSafeEqual (case-insensitive hex compare).

const DEFAULT_BASE_URL = 'https://apitest.authorize.net';
const DEFAULT_HOSTED_URL = 'https://test.authorize.net/payment/payment';

// Authorize.Net transaction.transactionStatus values that mean the payment
// succeeded (authorised, captured or settled). Everything else is treated as a
// non-success and classified as a failure.
const AUTHNET_SUCCESS_STATUSES = ['authorizedPendingCapture', 'capturedPendingSettlement', 'settledSuccessfully'];

// transactionStatus values that the customer / issuer terminated. 'voided' is a
// customer-side cancellation (USER); the rest are acquirer declines.
const AUTHNET_USER_STATUSES = ['voided'];

// Short transactionStatus → human message map for statusCheck. We prefer
// transaction.responseReasonDescription when present, then this map, then code.
const AUTHNET_STATUS_MESSAGES = {
	authorizedPendingCapture: 'Authorised, pending capture',
	capturedPendingSettlement: 'Captured, pending settlement',
	settledSuccessfully: 'Settled successfully',
	declined: 'Transaction declined by issuer',
	generalError: 'General processing error',
	FDSPendingReview: 'Held for fraud review',
	voided: 'Transaction voided',
};

// transaction.responseCode → human message (1 approved, 2 declined, 3 error,
// 4 held for review).
const AUTHNET_RESPONSE_CODE_MESSAGES = {
	1: 'Approved',
	2: 'Declined',
	3: 'Error',
	4: 'Held for review',
};

/**
 * Classifies a non-success Authorize.Net transaction. Authorize.Net surfaces the
 * outcome via `transactionStatus` (+ responseCode) and human detail via
 * `responseReasonDescription`. 'voided' is a customer cancellation (USER);
 * everything else is an acquirer decline. Step is '3DS' when the message is
 * authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} transaction - Authorize.Net transaction detail object
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyAuthnetFailure(transaction = {}) {
	const status = transaction.transactionStatus || null;
	const code = transaction.responseCode != null ? String(transaction.responseCode) : status;
	const message =
		transaction.responseReasonDescription ||
		(status && AUTHNET_STATUS_MESSAGES[status]) ||
		AUTHNET_RESPONSE_CODE_MESSAGES[transaction.responseCode] ||
		'Payment failed at Authorize.Net';
	const isUser = AUTHNET_USER_STATUSES.includes(status);
	const is3ds = /3-?d(s|secure)|authenticat|otp/i.test(message);
	return {
		source: isUser ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: isUser ? 'Transaction voided by customer' : message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class AuthorizenetNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.authorizenet, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_LOGIN_ID, TRANSACTION_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const hostedUrl = credential.HOSTED_URL || DEFAULT_HOSTED_URL;

		if (!API_LOGIN_ID || !TRANSACTION_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Authorize.Net credentials');
			return this._createErrorResponse('Authorize.Net configuration error');
		}

		const returnUrl = `${appUrl}/core/payment/response/${order._id}`;

		const payload = {
			getHostedPaymentPageRequest: {
				merchantAuthentication: { name: API_LOGIN_ID, transactionKey: TRANSACTION_KEY },
				transactionRequest: {
					transactionType: 'authCaptureTransaction',
					amount: Number(order.amount).toFixed(2),
					// NOTE: Accept Hosted settles in the merchant's account currency;
					// forwarded for merchants whose account supports multi-currency.
					currencyCode: order.curr_code,
					order: { invoiceNumber: order.trans_id },
				},
				hostedPaymentSettings: {
					setting: [
						{
							settingName: 'hostedPaymentReturnOptions',
							settingValue: JSON.stringify({
								showReceipt: false,
								url: returnUrl,
								urlText: 'Continue',
								cancelUrl: returnUrl,
								cancelUrlText: 'Cancel',
							}),
						},
						{
							settingName: 'hostedPaymentButtonOptions',
							settingValue: JSON.stringify({ text: 'Pay' }),
						},
					],
				},
			},
		};

		try {
			const response = await axios.post(`${baseUrl}/xml/v1/request.api`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.authorizenet, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const parsed = this._parseAnetResponse(response.data);
			const resultCode = parsed?.messages?.resultCode;
			const token = parsed?.token;

			if (resultCode === 'Ok' && token) {
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.RENDER,
					render_data: {
						type: 'POST_FORM',
						view_name: 'post_form',
						action_url: hostedUrl,
						method: 'POST',
						form_fields: { token },
					},
					acquirer_type: `${AcqName.authorizenet}_${Type.nonseamless}`,
				};
			}

			// API responded but with resultCode 'Error' (or no token) — the acquirer
			// rejected the hosted-page request, so classify as ACQUIRER.
			const apiMsg = parsed?.messages?.message?.[0] || {};
			await this._persistCreateOrderFailure(
				order,
				apiMsg.code || 'CREATE_HOSTED_PAGE_FAILED',
				apiMsg.text || 'Authorize.Net hosted payment page creation failed',
				{ source: FAILURE_SOURCES.ACQUIRER }
			);
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const apiError = e.response?.data?.message || e.message || 'Authorize.Net transaction creation failed';
			console.error('Error in createOrder authorizenet_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, e.response?.data?.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const { API_LOGIN_ID, TRANSACTION_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const transId = order.callbackdata?.transId || order.temp_order_id;

			if (!transId) {
				return this._statusFailure('FAILED', 'No transaction reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Authorize.Net transaction id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const payload = {
				getTransactionDetailsRequest: {
					merchantAuthentication: { name: API_LOGIN_ID, transactionKey: TRANSACTION_KEY },
					transId,
				},
			};

			const response = await axios.post(`${baseUrl}/xml/v1/request.api`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.authorizenet, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const parsed = this._parseAnetResponse(response.data) || {};
			const transaction = parsed.transaction || {};

			if (transaction.transId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: transaction.transId });
			}

			const isSuccess = AUTHNET_SUCCESS_STATUSES.includes(transaction.transactionStatus);
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyAuthnetFailure(transaction));

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: transaction.transactionStatus || parsed.messages?.resultCode || 'UNKNOWN',
					payment_ref: transaction.order?.invoiceNumber || order.trans_id,
					payment_id: transaction.transId || '',
					raw_response: parsed,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Authorize.Net statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Authorize.Net status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Verifies an Authorize.Net webhook: the `X-ANET-Signature` header carries
	 * `sha512=<HEX>` where <HEX> = HMAC-SHA512 of the raw request body keyed by
	 * SIGNATURE_KEY, upper-cased. Compared with a length check before
	 * crypto.timingSafeEqual (case-insensitive hex).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { SIGNATURE_KEY } = credential;
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const headerSig = headers['x-anet-signature'] || headers['X-ANET-Signature'] || '';
			// Header form is `sha512=<HEX>`; strip the scheme prefix if present.
			const providedHex = String(headerSig)
				.replace(/^sha512=/i, '')
				.toUpperCase();

			let verified = false;
			if (SIGNATURE_KEY && providedHex && rawBody) {
				const expectedHex = crypto.createHmac('sha512', SIGNATURE_KEY).update(rawBody).digest('hex').toUpperCase();
				verified =
					expectedHex.length === providedHex.length &&
					crypto.timingSafeEqual(Buffer.from(expectedHex), Buffer.from(providedHex));
			}

			if (!verified) {
				return {
					success: false,
					verified: false,
					data: {
						status_code: 'SIGNATURE_MISMATCH',
						raw_response: body,
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'WEBHOOK_SIGNATURE_MISMATCH',
							message: 'Authorize.Net webhook signature verification failed',
							step: FAILURE_STEPS.WEBHOOK,
						}),
					},
				};
			}

			const payload = body.payload || {};
			// Webhook payload.responseCode: 1 approved, 2 declined, 3 error, 4 held.
			const isSuccess = Number(payload.responseCode) === 1;
			const failureInput = classifyAuthnetFailure({
				responseCode: payload.responseCode,
				transactionStatus: Number(payload.responseCode) === 2 ? 'declined' : undefined,
			});
			const failureDetails = isSuccess ? {} : toStatusFailureFields(failureInput);

			return {
				success: isSuccess,
				verified,
				data: {
					status_code: payload.responseCode != null ? String(payload.responseCode) : body.eventType || 'UNKNOWN',
					payment_ref: payload.invoiceNumber,
					payment_id: payload.id,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Authorize.Net webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Parses an Authorize.Net JSON response. The API returns JSON as text with a
	 * leading UTF-8 BOM, so JSON.parse throws on the raw body. If axios already
	 * deserialised it into an object we return it unchanged; otherwise we strip
	 * the BOM / leading whitespace and parse.
	 * @param {object|string} data - axios response body
	 * @returns {object|null}
	 */
	_parseAnetResponse(data) {
		if (data && typeof data === 'object') {
			return data;
		}
		if (typeof data !== 'string') {
			return null;
		}
		try {
			return JSON.parse(data.trim().replace(/^\uFEFF/, ''));
		} catch (e) {
			console.error('Failed to parse Authorize.Net response:', e.message);
			return null;
		}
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
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Authorize.Net createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { AuthorizenetNonSeamlessClient };
