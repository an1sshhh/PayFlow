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

// Amazon Payment Services (PayFort / APS) — Redirection, non-seamless (signed POST_FORM).
// NOTE: distinct from the `afs` acquirer (Arab Financial Services).
//
// Flow: createOrder builds the PURCHASE params, SHA-signs them and returns a
// self-submitting POST_FORM. The customer's browser POSTs the form to PayFort's
// hosted payment page, completes card entry + 3DS there, and PayFort POSTs a
// *signed* response back to our return_url. That POST body arrives on
// `order.callbackdata`; statusCheck verifies PayFort's `signature` (response
// phrase) before trusting `status`, or falls back to a CHECK_STATUS API query.
//
// TODO(go-live) — confirm against the merchant's APS account (built from public
// docs, not merchant specs):
//   - Redirection URLs: sandbox 'https://sbcheckout.payfort.com/FortAPI/paymentPage',
//     prod 'https://checkout.payfort.com/FortAPI/paymentPage'. FortAPI (JSON):
//     sandbox 'https://sbpaymentservices.payfort.com/FortAPI/paymentApi',
//     prod 'https://paymentservices.payfort.com/FortAPI/paymentApi'.
//   - Credential field names: MERCHANT_IDENTIFIER, ACCESS_CODE,
//     SHA_REQUEST_PHRASE, SHA_RESPONSE_PHRASE (phrases must never be logged).
//     Optional: URL / API_URL overrides, IS_LIVE, SHA_TYPE ('SHA-256' default,
//     'SHA-512' configurable per APS account).
//   - Signature: sort ALL sent params by key ascending, concatenate `key=value`
//     with NO separator, wrap with the SHA phrase on both sides, hash → lowercase
//     hex. Response signatures use SHA_RESPONSE_PHRASE.
//   - amount is MINOR units per ISO-4217 decimals (AED/USD ×100, KWD/BHD ×1000).
//   - status codes: '14' purchase success, '02' authorization success, '04'
//     capture success, '06' refund success, '19'/'20' pending/on-hold; response_code
//     = status(2) + reason(3); CHECK_STATUS returns transaction_status/_code/_message.

const REDIRECTION_URL_SANDBOX = 'https://sbcheckout.payfort.com/FortAPI/paymentPage';
const REDIRECTION_URL_PROD = 'https://checkout.payfort.com/FortAPI/paymentPage';
const FORT_API_URL_SANDBOX = 'https://sbpaymentservices.payfort.com/FortAPI/paymentApi';
const FORT_API_URL_PROD = 'https://paymentservices.payfort.com/FortAPI/paymentApi';

// PayFort 2-digit transaction statuses that are terminal successes / still
// in-flight. Anything else on a callback/CHECK_STATUS classifies as a failure.
const PAYFORT_SUCCESS_STATUSES = ['02', '04', '14'];
const PAYFORT_PENDING_STATUSES = ['01', '10', '19', '20'];

// ISO-4217 currencies whose minor unit is not 2 decimals (PayFort expects the
// amount multiplied by the currency's decimal factor).
const CURRENCY_DECIMALS = { BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3, JPY: 0, KRW: 0, VND: 0 };

/** Converts a major-unit order amount to PayFort's integer minor units. */
function toMinorUnits(amount, currCode) {
	const decimals = CURRENCY_DECIMALS[String(currCode || '').toUpperCase()] ?? 2;
	return Math.round(Number(amount) * Math.pow(10, decimals));
}

/** Removes undefined/null/empty params — PayFort signs exactly what is sent. */
function compactParams(params) {
	const compacted = {};
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined && value !== null && value !== '') {
			compacted[key] = value;
		}
	}
	return compacted;
}

/** 'sha512' when the APS account is configured for SHA-512, else 'sha256'. */
function shaAlgo(credential) {
	return /512/.test(String(credential.SHA_TYPE || '')) ? 'sha512' : 'sha256';
}

/**
 * Computes the PayFort signature: all params (except `signature`) sorted by key
 * ascending, concatenated as `key=value` with no separator, wrapped with the
 * SHA phrase on both sides, hashed to lowercase hex.
 * @param {object} params - Request/response params (already compacted)
 * @param {string} phrase - SHA_REQUEST_PHRASE or SHA_RESPONSE_PHRASE
 * @param {string} algo - 'sha256' (default) or 'sha512'
 * @returns {string} lowercase hex signature
 */
function signPayfortParams(params, phrase, algo) {
	const sorted = Object.keys(params)
		.filter((key) => key !== 'signature' && params[key] !== undefined && params[key] !== null && params[key] !== '')
		.sort()
		.map((key) => `${key}=${params[key]}`)
		.join('');
	return crypto
		.createHash(algo || 'sha256')
		.update(`${phrase}${sorted}${phrase}`)
		.digest('hex')
		.toLowerCase();
}

/**
 * Constant-time verification of a PayFort signed response. Recomputes the
 * signature over the response params with the SHA response phrase and compares
 * against the received `signature` (hex, case-insensitive). Length-checks
 * before `timingSafeEqual`.
 * @param {object} resp - Response params carrying `signature`
 * @param {string} phrase - SHA_RESPONSE_PHRASE
 * @param {string} algo - 'sha256' or 'sha512'
 * @returns {boolean}
 */
function verifyPayfortSignature(resp, phrase, algo) {
	if (!phrase || !resp || !resp.signature) {
		return false;
	}
	const expected = signPayfortParams(resp, phrase, algo);
	const receivedBuf = Buffer.from(String(resp.signature).toLowerCase());
	const expectedBuf = Buffer.from(expected);
	return expectedBuf.length === receivedBuf.length && crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * PayFort response. Customer cancellations/abandonments are USER; signature or
 * request-validation problems (invalid/missing parameter, signature mismatch)
 * are OUR_END; every other decline is a genuine acquirer-side failure
 * (ACQUIRER). Step is '3DS' when the failure is authentication-related,
 * otherwise the caller's default step.
 * @param {object} resp - PayFort response params (redirect, FortAPI or CHECK_STATUS shape)
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPayfortFailure(resp = {}, defaultStep) {
	const code = resp.response_code || resp.transaction_code || resp.status || null;
	const message = resp.response_message || resp.transaction_message || null;
	const text = String(message || '');
	let source = FAILURE_SOURCES.ACQUIRER;
	if (/cancel|abandon/i.test(text)) {
		source = FAILURE_SOURCES.USER;
	} else if (
		/signature|invalid (request|parameter|extra|payment option)|missing (parameter|mandatory)|parameter format/i.test(
			text
		)
	) {
		source = FAILURE_SOURCES.OUR_END;
	}
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(text);
	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = defaultStep || FAILURE_STEPS.AUTHORIZATION;
	}
	return {
		source,
		code: code != null ? String(code) : null,
		message: message || 'PayFort payment failed',
		step,
	};
}

class PayfortNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.payfort, Type.nonseamless);
	}

	/**
	 * Builds the signed PURCHASE POST_FORM for PayFort's hosted Redirection page.
	 * No S2S call — the browser submits the returned form to PayFort. Every
	 * posted field is covered by the signature, so no unsigned extras (like a
	 * local order id) may be added to `form_fields`; the order id travels in the
	 * return_url instead.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { ACCESS_CODE, MERCHANT_IDENTIFIER, SHA_REQUEST_PHRASE } = credential;
		if (!ACCESS_CODE || !MERCHANT_IDENTIFIER || !SHA_REQUEST_PHRASE) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required PayFort credentials');
			return this._createErrorResponse('PayFort configuration error');
		}

		try {
			const params = compactParams({
				command: 'PURCHASE',
				access_code: ACCESS_CODE,
				merchant_identifier: MERCHANT_IDENTIFIER,
				merchant_reference: order.trans_id,
				amount: toMinorUnits(order.amount, order.curr_code),
				currency: String(order.curr_code || '').toUpperCase(),
				language: 'en',
				customer_email: order.customer_email || order.billing_details?.email || '',
				return_url: `${appUrl}/core/payment/response/${order._id}`,
			});
			params.signature = signPayfortParams(params, SHA_REQUEST_PHRASE, shaAlgo(credential));

			let actionUrl = credential.URL;
			if (!actionUrl) {
				actionUrl = credential.IS_LIVE ? REDIRECTION_URL_PROD : REDIRECTION_URL_SANDBOX;
			}

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.RENDER,
				render_data: {
					type: 'POST_FORM',
					view_name: 'post_form',
					action_url: actionUrl,
					method: 'POST',
					form_fields: params,
				},
				acquirer_type: `${AcqName.payfort}_${Type.nonseamless}`,
			};
		} catch (e) {
			console.error('Error in createOrder payfort_nonseamless', e.message);
			await this._persistCreateOrderFailure(
				order,
				'CREATE_ORDER_EXCEPTION',
				e.message || 'PayFort transaction creation failed'
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Verifies PayFort's signed browser POST-back (on `order.callbackdata`) with
	 * the SHA response phrase, or falls back to a CHECK_STATUS FortAPI query, and
	 * maps the 2-digit `status` to the normalized status result.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { SHA_RESPONSE_PHRASE } = credential;
			const cb = order.callbackdata || {};

			let resp;
			let requireSignature;
			if (cb.status || cb.response_code) {
				resp = cb;
				requireSignature = true;
			} else {
				resp = await this._checkStatus(reqId, order, credential);
				requireSignature = resp.signature !== undefined;
			}

			if (requireSignature && !verifyPayfortSignature(resp, SHA_RESPONSE_PHRASE, shaAlgo(credential))) {
				return this._statusFailure('SIGNATURE_MISMATCH', 'Signature verification failed', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'SIGNATURE_MISMATCH',
					message: 'PayFort response signature verification failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			if (resp.fort_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: resp.fort_id });
			}

			const status = String(resp.transaction_status || resp.status || '');
			const isSuccess = PAYFORT_SUCCESS_STATUSES.includes(status);
			const isPending = PAYFORT_PENDING_STATUSES.includes(status);
			let failureDetails = {};
			if (!isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(classifyPayfortFailure(resp, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: status,
					payment_ref: resp.merchant_reference || order.trans_id,
					payment_id: resp.fort_id || '',
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('PayFort statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'PayFort status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Refunds a captured/purchased transaction via the FortAPI REFUND command.
	 * PayFort refund amounts are minor units; status '06' is refund success.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.payfort, Type.nonseamless);
			const params = compactParams({
				command: 'REFUND',
				access_code: credential.ACCESS_CODE,
				merchant_identifier: credential.MERCHANT_IDENTIFIER,
				merchant_reference: order.trans_id,
				fort_id: order.acquirer_transaction_id || order.temp_order_id,
				amount: convertedAmount,
				currency: String(order.curr_code || '').toUpperCase(),
				language: 'en',
			});
			params.signature = signPayfortParams(params, credential.SHA_REQUEST_PHRASE, shaAlgo(credential));

			const resp = await axios.post(this._apiUrl(credential), params, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.payfort, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			if (String(resp.data.status) === '06') {
				return {
					success: true,
					status_code: resp.data.status,
					refundid: resp.data.fort_id,
					raw_response: resp.data,
				};
			}
			return {
				success: false,
				message: resp.data.response_message || 'PayFort refund failed',
				status_code: resp.data.status,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('PayFort refund error:', err.response?.data?.response_message || err.message);
			return {
				success: false,
				message: err.response?.data?.response_message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Processes PayFort's Direct Transaction Feedback (S2S notification, same
	 * signed field set as the redirect response) into the normalized shape.
	 */
	async webhook(webhookData, credential) {
		try {
			const body = webhookData?.body || webhookData || {};

			if (!verifyPayfortSignature(body, credential?.SHA_RESPONSE_PHRASE, shaAlgo(credential || {}))) {
				return {
					success: false,
					data: {
						status_code: 'SIGNATURE_MISMATCH',
						message: 'PayFort webhook signature verification failed',
						raw_response: body,
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'SIGNATURE_MISMATCH',
							message: 'PayFort webhook signature verification failed',
							step: FAILURE_STEPS.WEBHOOK,
						}),
					},
				};
			}

			const status = String(body.transaction_status || body.status || '');
			let failureDetails = {};
			if (status && !PAYFORT_SUCCESS_STATUSES.includes(status) && !PAYFORT_PENDING_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyPayfortFailure(body, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: true,
				data: {
					status_code: status,
					payment_id: body.fort_id,
					payment_ref: body.merchant_reference,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('PayFort webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/** FortAPI JSON endpoint (credential override, else sandbox/prod by IS_LIVE). */
	_apiUrl(credential) {
		if (credential.API_URL) {
			return credential.API_URL;
		}
		return credential.IS_LIVE ? FORT_API_URL_PROD : FORT_API_URL_SANDBOX;
	}

	/** Queries the transaction via the FortAPI CHECK_STATUS command. */
	async _checkStatus(reqId, order, credential) {
		const params = compactParams({
			query_command: 'CHECK_STATUS',
			access_code: credential.ACCESS_CODE,
			merchant_identifier: credential.MERCHANT_IDENTIFIER,
			merchant_reference: order.trans_id,
			language: 'en',
		});
		params.signature = signPayfortParams(params, credential.SHA_REQUEST_PHRASE, shaAlgo(credential));

		const resp = await axios.post(this._apiUrl(credential), params, {
			headers: { 'Content-Type': 'application/json' },
			metadata: { reqId, order, name: AcqName.payfort, type: Type.nonseamless, steps: Steps.statusCheck },
		});
		return resp.data;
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
	 * Persists a `failure_reason`-only update for createOrder failures. PayFort
	 * non-seamless createOrder never contacts the acquirer (it only builds the
	 * signed hosted-page form), so every failure here is OUR_END. Additive — no
	 * status write, and DB errors never break the payment flow.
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
			console.error('Failed to persist PayFort createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PayfortNonSeamlessClient };
