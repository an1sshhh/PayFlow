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

// Authorize.Net SEAMLESS (server-to-server card) client.
//
// Flow: card data is collected on the PayFlow host page and POSTed directly to
// Authorize.Net's transaction API (`createTransactionRequest`,
// transactionType `authCaptureTransaction`). This is a synchronous auth+capture
// — the API returns the outcome inline (no hosted page, no redirect). On
// approval we hand control back to our own response handler; on decline/error we
// render the error view and persist an acquirer-wise `failure_reason`.
//
// TODO(go-live): confirm the following against the merchant's Authorize.Net
// account before enabling in production:
//   - BASE_URL: sandbox `https://apitest.authorize.net`, prod
//     `https://api.authorize.net` (endpoint path `/xml/v1/request.api`).
//   - Credentials: `API_LOGIN_ID`, `TRANSACTION_KEY`, `SIGNATURE_KEY` (webhook).
//     Never log TRANSACTION_KEY / SIGNATURE_KEY / PAN / CVV.
//   - Response-parsing quirk: Authorize.Net JSON responses are returned as text
//     prefixed with a UTF-8 BOM (U+FEFF). `_parseAnetResponse` strips it before
//     JSON.parse; if axios already deserialised the body we use it as-is.
//   - transactionResponse.responseCode meanings: 1 approved, 2 declined (issuer),
//     3 error (request/processor), 4 held for review (FDS/risk).
//   - amount is sent in MAJOR units with 2 decimals (Number(amount).toFixed(2));
//     expirationDate is `YYYY-MM`.
//   - Refund requires the card LAST-4 (`payment.creditCard.cardNumber`, expiry
//     may be masked `XXXX`) AND `refTransId` = the original settled transId.
//     Only settled transactions can be refunded; unsettled ones must be voided.
//     NOTE: `AUTHORIZENET_SL` is not registered in convertRefundAmount()'s
//     explicit lists, so it currently falls through to the fallback (amount
//     returned unchanged). Confirm the unit the refund pipeline passes and add
//     `AUTHORIZENET_SL` to common.js if a /100 conversion is needed — the API
//     wants MAJOR units with 2 decimals.
//   - 3DS / Cardholder Authentication (`cardholderAuthentication`) is NOT wired.
//     Authorize.Net direct card auth is synchronous and server-side 3DS is
//     uncommon; createTransactionResponse has no standard redirect field, so
//     there is no 3DS branch. If a merchant enables cardholder auth, a redirect
//     branch must be added here.
//   - webhook X-ANET-Signature scheme: header value is `sha512=<HEXUPPER>` where
//     <HEX> = HMAC_SHA512(rawBody, SIGNATURE_KEY). Verified with a length check
//     before crypto.timingSafeEqual (case-insensitive hex compare).

const DEFAULT_BASE_URL = 'https://apitest.authorize.net';

// Authorize.Net transaction.transactionStatus values that mean the payment
// succeeded (authorised, captured or settled). Everything else is a failure.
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

// transactionResponse.responseCode → human message (1 approved, 2 declined,
// 3 error, 4 held for review).
const AUTHNET_RESPONSE_CODE_MESSAGES = {
	1: 'Approved',
	2: 'Declined',
	3: 'Error',
	4: 'Held for review',
};

// responseCode 3 ("Error") errorCodes that are genuinely processor/acquirer-side
// rather than a bad request from us. Everything else on responseCode 3 is treated
// as OUR_END (invalid field / configuration). Refine per live Authorize.Net docs.
const AUTHNET_ACQUIRER_ERROR_CODES = new Set([
	'19',
	'20',
	'21',
	'22',
	'23',
	'25',
	'26',
	'57',
	'58',
	'59',
	'60',
	'61',
	'62',
	'63',
	'120',
	'121',
	'122',
]);

/**
 * Classifies a non-approved synchronous `transactionResponse` from
 * createTransactionRequest. responseCode: 2 = issuer decline (ACQUIRER),
 * 3 = error (OUR_END unless the errorCode is a known processor error, then
 * ACQUIRER), 4 = held for review (RISK). Message/code come from `errors[0]`
 * when present, else `messages[0]`. Step is '3DS' when the message is
 * authentication-related, otherwise `defaultStep`.
 * @param {object} transactionResponse - Authorize.Net transactionResponse object
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAuthnetTransaction(transactionResponse = {}, defaultStep) {
	const responseCode = transactionResponse.responseCode != null ? String(transactionResponse.responseCode) : null;
	const err = (transactionResponse.errors && transactionResponse.errors[0]) || {};
	const msg = (transactionResponse.messages && transactionResponse.messages[0]) || {};
	const code = err.errorCode || responseCode;
	const message =
		err.errorText ||
		msg.description ||
		AUTHNET_RESPONSE_CODE_MESSAGES[responseCode] ||
		'Payment failed at Authorize.Net';
	const is3ds = /3-?d(s|secure)|authenticat|cardholder auth|cava|otp/i.test(message);

	let source = FAILURE_SOURCES.ACQUIRER;
	if (responseCode === '3') {
		source = AUTHNET_ACQUIRER_ERROR_CODES.has(String(code)) ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END;
	} else if (responseCode === '4') {
		source = FAILURE_SOURCES.RISK;
	}

	return {
		source,
		code,
		message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

/**
 * Classifies a top-level API error (messages.resultCode === 'Error' with no
 * transactionResponse) — typically bad credentials or a malformed request, so
 * OUR_END. Message/code come from `messages.message[0]`.
 * @param {object} messages - Authorize.Net top-level `messages` object
 * @param {string} defaultStep - Step to record
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAuthnetApiError(messages = {}, defaultStep) {
	const apiMsg = (messages.message && messages.message[0]) || {};
	return {
		source: FAILURE_SOURCES.OUR_END,
		code: apiMsg.code || 'CREATE_TRANSACTION_FAILED',
		message: apiMsg.text || 'Authorize.Net transaction request failed',
		step: defaultStep,
	};
}

/**
 * Classifies a non-success Authorize.Net transaction for statusCheck. The
 * outcome is surfaced via `transactionStatus`; 'voided' is a customer
 * cancellation (USER), everything else is an acquirer decline. Step is '3DS'
 * when the message is authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} transaction - Authorize.Net transaction detail object
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAuthnetStatus(transaction = {}) {
	const status = transaction.transactionStatus || null;
	const code = transaction.responseCode != null ? String(transaction.responseCode) : status;
	const message =
		transaction.responseReasonDescription ||
		(status && AUTHNET_STATUS_MESSAGES[status]) ||
		AUTHNET_RESPONSE_CODE_MESSAGES[transaction.responseCode] ||
		'Payment failed at Authorize.Net';
	const isUser = AUTHNET_USER_STATUSES.includes(status);
	const is3ds = /3-?d(s|secure)|authenticat|cardholder auth|cava|otp/i.test(message);
	return {
		source: isUser ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: isUser ? 'Transaction voided by customer' : message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

/** Convert an "MM/YY" or "MM/YYYY" expiry into Authorize.Net's "YYYY-MM". */
function toAnetExpiry(expDate) {
	const [monthStr, yearStr = ''] = String(expDate).replace(/\s+/g, '').split('/');
	const month = String(parseInt(monthStr, 10)).padStart(2, '0');
	let year;
	if (yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		year = parseInt(yearStr, 10);
	}
	return `${year}-${month}`;
}

class AuthorizenetSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.authorizenet, Type.seamless);
	}

	/**
	 * Create + capture an Authorize.Net transaction server-to-server (seamless).
	 * Card data is collected on the PayFlow host page and sent to Authorize.Net
	 * directly. Only CARD is supported in seamless mode. Auth+capture is
	 * synchronous — approval hands control back to our response handler; a
	 * decline/error renders the error view and persists failure_reason.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_LOGIN_ID, TRANSACTION_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_LOGIN_ID || !TRANSACTION_KEY) {
			await this._persistFailure(order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'MISSING_CREDENTIALS',
				message: 'Missing required Authorize.Net credentials',
				step: FAILURE_STEPS.CREATE_ORDER,
			});
			return this._errorRender('Authorize.Net configuration error');
		}

		const pt = order.payment_method_details?.type;
		if (pt !== 'CARD') {
			return this._errorRender(`Authorize.Net seamless supports CARD only, got ${pt}`);
		}

		const cd = order.payment_method_details.card_details || {};
		const billing = order.billing_details || {};

		const payload = {
			createTransactionRequest: {
				merchantAuthentication: { name: API_LOGIN_ID, transactionKey: TRANSACTION_KEY },
				refId: order.trans_id,
				transactionRequest: {
					transactionType: 'authCaptureTransaction',
					amount: Number(order.amount).toFixed(2),
					payment: {
						creditCard: {
							cardNumber: cd.card_number,
							expirationDate: toAnetExpiry(cd.exp_date),
							cardCode: cd.card_cvv,
						},
					},
					order: { invoiceNumber: order.trans_id },
					billTo: {
						firstName: order.customer_first_name,
						lastName: order.customer_last_name,
						email: order.customer_email,
						country: billing.country,
					},
				},
			},
		};

		try {
			const response = await axios.post(`${baseUrl}/xml/v1/request.api`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.authorizenet, type: Type.seamless, steps: Steps.createOrder },
			});

			const parsed = this._parseAnetResponse(response.data) || {};
			const resultCode = parsed?.messages?.resultCode;
			const txn = parsed.transactionResponse || {};
			const responseCode = txn.responseCode != null ? String(txn.responseCode) : null;

			// Approved (auth+capture succeeded) — persist the acquirer reference and
			// hand control back to our own response handler to reconcile status.
			if (resultCode === 'Ok' && responseCode === '1') {
				if (txn.transId) {
					await Order.updateOne(
						{ _id: order._id },
						{ temp_order_id: txn.transId, acquirer_transaction_id: txn.transId }
					);
				}
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// A transactionResponse is present but not approved (declined / error /
			// held) — classify off responseCode. Otherwise it is a top-level API error
			// (bad credentials / malformed request) — classify as OUR_END.
			const failureInput = responseCode
				? classifyAuthnetTransaction(txn, FAILURE_STEPS.CREATE_ORDER)
				: classifyAuthnetApiError(parsed.messages, FAILURE_STEPS.CREATE_ORDER);

			await this._persistFailure(order, {
				...failureInput,
				raw: {
					resultCode: resultCode || null,
					responseCode: responseCode || null,
					transId: txn.transId || null,
					code: failureInput.code || null,
					message: failureInput.message || null,
				},
			});
			return this._errorRender(failureInput.message);
		} catch (e) {
			const apiMsg =
				e.response?.data?.messages?.message?.[0]?.text || e.message || 'Authorize.Net transaction creation failed';
			console.error('Error in createOrder authorizenet_seamless', apiMsg);
			await this._persistFailure(order, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: e.response?.data?.messages?.message?.[0]?.code || 'CREATE_ORDER_EXCEPTION',
				message: apiMsg,
				step: FAILURE_STEPS.CREATE_ORDER,
				raw: null,
			});
			return this._errorRender('Payment processing error');
		}
	}

	/** Query a transaction via getTransactionDetailsRequest. */
	async statusCheck(reqId, order, credential) {
		try {
			const { API_LOGIN_ID, TRANSACTION_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const transId = order.temp_order_id || order.callbackdata?.transId;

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
				metadata: { reqId, order, name: AcqName.authorizenet, type: Type.seamless, steps: Steps.statusCheck },
			});

			const parsed = this._parseAnetResponse(response.data) || {};
			const transaction = parsed.transaction || {};

			if (transaction.transId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: transaction.transId });
			}

			const isSuccess = AUTHNET_SUCCESS_STATUSES.includes(transaction.transactionStatus);
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyAuthnetStatus(transaction));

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
	 * Refund a settled transaction (refundTransaction). Authorize.Net requires
	 * the card LAST-4 (`payment.creditCard.cardNumber`) plus the original
	 * `refTransId`; the expiry may be masked (`XXXX`). Unsettled transactions
	 * cannot be refunded (they must be voided) — this call will error for them.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { API_LOGIN_ID, TRANSACTION_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.authorizenet, Type.seamless);
			const lastFour = String(
				order.card_last_four || order.payment_method_details?.card_details?.card_number || ''
			).slice(-4);

			const payload = {
				createTransactionRequest: {
					merchantAuthentication: { name: API_LOGIN_ID, transactionKey: TRANSACTION_KEY },
					refId: order.trans_id,
					transactionRequest: {
						transactionType: 'refundTransaction',
						amount: Number(convertedAmount).toFixed(2),
						payment: { creditCard: { cardNumber: lastFour, expirationDate: 'XXXX' } },
						refTransId: order.temp_order_id,
					},
				},
			};

			const response = await axios.post(`${baseUrl}/xml/v1/request.api`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.authorizenet, type: Type.seamless, steps: Steps.refundOrder },
			});

			const parsed = this._parseAnetResponse(response.data) || {};
			const txn = parsed.transactionResponse || {};
			const responseCode = txn.responseCode != null ? String(txn.responseCode) : null;

			if (parsed?.messages?.resultCode === 'Ok' && responseCode === '1') {
				return {
					success: true,
					status_code: txn.transactionStatus || 'refundPendingSettlement',
					refundid: txn.transId,
					raw_response: parsed,
				};
			}

			const failed = responseCode
				? classifyAuthnetTransaction(txn, FAILURE_STEPS.CAPTURE)
				: classifyAuthnetApiError(parsed.messages, FAILURE_STEPS.CAPTURE);
			return {
				success: false,
				message: failed.message,
				error_code: failed.code,
				raw_response: parsed,
			};
		} catch (err) {
			console.error('Authorize.Net refund error:', err.message);
			return {
				success: false,
				message: err.response?.data?.messages?.message?.[0]?.text || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Process an inbound Authorize.Net webhook. The `X-ANET-Signature` header
	 * carries `sha512=<HEX>` where <HEX> = HMAC-SHA512 of the raw request body
	 * keyed by SIGNATURE_KEY, upper-cased; compared with a length check before
	 * crypto.timingSafeEqual (case-insensitive hex). The signing credential is
	 * read from `webhookData.credential`.
	 */
	async webhook(webhookData) {
		try {
			const { headers = {}, rawBody = '', body = {}, credential = {} } = webhookData || {};
			const { SIGNATURE_KEY } = credential;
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
			const failureInput = classifyAuthnetStatus({
				responseCode: payload.responseCode,
				transactionStatus: Number(payload.responseCode) === 2 ? 'declined' : undefined,
			});
			const failureDetails = isSuccess ? {} : toStatusFailureFields({ ...failureInput, step: FAILURE_STEPS.WEBHOOK });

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

	_errorRender(message) {
		return {
			status: false,
			type: viewTypes.RENDER,
			render_data: { view_name: 'error', message },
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

	async _persistFailure(order, failureInput) {
		try {
			await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
		} catch (_dbErr) {
			console.error('Failed to persist Authorize.Net createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { AuthorizenetSeamlessClient };
