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

// Amazon Payment Services (PayFort / APS) — direct FortAPI, seamless (S2S raw
// card + 3DS). NOTE: distinct from the `afs` acquirer (Arab Financial Services).
//
// Flow: card data is collected on the PayFlow host page and POSTed S2S as a
// signed PURCHASE JSON to FortAPI. PayFort either returns a `3ds_url` (PayFlow
// redirects the customer, PayFort calls back our return_url with a signed
// response), a terminal success status ('14' purchase success), or a decline.
//
// TODO(go-live) — confirm against the merchant's APS account (built from public
// docs, not merchant specs):
//   - FortAPI URLs: sandbox 'https://sbpaymentservices.payfort.com/FortAPI/paymentApi',
//     prod 'https://paymentservices.payfort.com/FortAPI/paymentApi'.
//   - Credential field names: MERCHANT_IDENTIFIER, ACCESS_CODE,
//     SHA_REQUEST_PHRASE, SHA_RESPONSE_PHRASE (phrases must never be logged).
//     Optional: API_URL override, IS_LIVE, SHA_TYPE ('SHA-256' default,
//     'SHA-512' configurable per APS account).
//   - Signature: sort ALL sent params by key ascending, concatenate `key=value`
//     with NO separator, wrap with the SHA phrase on both sides, hash →
//     lowercase hex. Response signatures use SHA_RESPONSE_PHRASE. VERIFY whether
//     the merchant's channel excludes card fields (card_number/expiry_date/
//     card_security_code) from the signature base — this client signs all params.
//   - Raw-PAN S2S requires the merchant's own PCI DSS certification with APS.
//   - amount is MINOR units per ISO-4217 decimals (AED/USD ×100, KWD/BHD ×1000).
//   - expiry_date format 'YYMM'; 3DS via `3ds_url` in the PURCHASE response.
//   - status codes: '14' purchase success, '02' authorization success, '04'
//     capture success, '06' refund success, '19'/'20' pending/on-hold;
//     response_code = status(2) + reason(3).

const FORT_API_URL_SANDBOX = 'https://sbpaymentservices.payfort.com/FortAPI/paymentApi';
const FORT_API_URL_PROD = 'https://paymentservices.payfort.com/FortAPI/paymentApi';

// PayFort 2-digit transaction statuses that are terminal successes / still
// in-flight. Anything else on a response classifies as a failure.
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

/** Parse "MM/YY" or "MM/YYYY" into PayFort's 'YYMM' expiry format. */
function toPayfortExpiry(expDate) {
	const [month, year] = String(expDate).replace(/\s+/g, '').split('/');
	return `${String(year).slice(-2)}${String(month).padStart(2, '0')}`;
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
 * @param {object} resp - PayFort response params (FortAPI or CHECK_STATUS shape)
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

class PayfortSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.payfort, Type.seamless);
	}

	/**
	 * Sends a signed PURCHASE with raw card data server-to-server to FortAPI
	 * (direct/seamless). Card data is collected on the PayFlow host page; PayFlow
	 * drives the 3DS redirect via the returned `3ds_url`. Only CARD is supported
	 * in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `PayFort seamless supports CARD only, got ${pt}` },
				};
			}

			const { ACCESS_CODE, MERCHANT_IDENTIFIER, SHA_REQUEST_PHRASE } = credential;
			if (!ACCESS_CODE || !MERCHANT_IDENTIFIER || !SHA_REQUEST_PHRASE) {
				await this._persistFailure(order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required PayFort credentials',
					step: FAILURE_STEPS.CREATE_ORDER,
					raw: null,
				});
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: 'PayFort configuration error' },
				};
			}

			const cd = order.payment_method_details.card_details;
			const params = compactParams({
				command: 'PURCHASE',
				access_code: ACCESS_CODE,
				merchant_identifier: MERCHANT_IDENTIFIER,
				merchant_reference: order.trans_id,
				amount: toMinorUnits(order.amount, order.curr_code),
				currency: String(order.curr_code || '').toUpperCase(),
				language: 'en',
				customer_email: order.customer_email || order.billing_details?.email || '',
				customer_ip: order.customer_ip || order.ip_address || '',
				card_number: cd.card_number,
				expiry_date: toPayfortExpiry(cd.exp_date),
				card_security_code: cd.card_cvv,
				card_holder_name: cd.card_holder_name || `${order.customer_first_name} ${order.customer_last_name}`,
				return_url: `${appUrl}/core/payment/response/${order._id}`,
			});
			params.signature = signPayfortParams(params, SHA_REQUEST_PHRASE, shaAlgo(credential));

			const resp = await this.purchase(reqId, order, params, credential);

			if (resp.fort_id) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.fort_id });
			}

			// PayFort signs its API responses too — never trust an unverified body.
			if (!verifyPayfortSignature(resp, credential.SHA_RESPONSE_PHRASE, shaAlgo(credential))) {
				await this._persistFailure(order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'SIGNATURE_MISMATCH',
					message: 'PayFort response signature verification failed',
					step: FAILURE_STEPS.CREATE_ORDER,
					raw: { status: resp.status || null, response_code: resp.response_code || null },
				});
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: 'PayFort response verification failed' },
				};
			}

			const status = String(resp.status || '');

			// 3DS required -> redirect the customer to PayFort's ACS page.
			const redirectUrl = resp['3ds_url'];
			if (redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			// Terminal-ish states ('14' purchase success, '02'/'04' auth/capture,
			// pending): hand control back to our own response handler to reconcile.
			if (PAYFORT_SUCCESS_STATUSES.includes(status) || PAYFORT_PENDING_STATUSES.includes(status)) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline. Persist acquirer-wise failure classification
			// (additive — status flow unchanged).
			await this._persistFailure(order, {
				...classifyPayfortFailure(resp, FAILURE_STEPS.CREATE_ORDER),
				raw: {
					status: resp.status || null,
					response_code: resp.response_code || null,
					response_message: resp.response_message || null,
					fort_id: resp.fort_id || null,
				},
			});
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: resp.response_message || `PayFort payment failed (status: ${status})`,
				},
			};
		} catch (e) {
			console.error('PayfortSeamlessClient createOrder error:', e.response?.data?.response_message || e.message);
			// A PayFort body with a response_code is a classified decline; anything
			// else (network, our exception) is OUR_END.
			const fortErr = e.response?.data;
			let failureInput;
			if (fortErr?.response_code || fortErr?.status) {
				failureInput = {
					...classifyPayfortFailure(fortErr, FAILURE_STEPS.CREATE_ORDER),
					raw: {
						status: fortErr.status || null,
						response_code: fortErr.response_code || null,
						response_message: fortErr.response_message || null,
					},
				};
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: e.message || 'PayFort payment failed',
					step: FAILURE_STEPS.CREATE_ORDER,
					raw: null,
				};
			}
			await this._persistFailure(order, failureInput);
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.response_message || e.message || 'PayFort payment failed',
				},
			};
		}
	}

	/**
	 * Verifies PayFort's signed 3DS return (on `order.callbackdata`) with the SHA
	 * response phrase, or queries the transaction via the FortAPI CHECK_STATUS
	 * command by merchant_reference.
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
				return {
					success: false,
					data: {
						status_code: 'SIGNATURE_MISMATCH',
						message: 'PayFort response signature verification failed',
						payment_ref: order.trans_id,
						raw_response: resp,
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'SIGNATURE_MISMATCH',
							message: 'PayFort response signature verification failed',
							step: FAILURE_STEPS.PAYMENT_RESPONSE,
						}),
					},
				};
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
				success: true,
				data: {
					status_code: status,
					payment_ref: resp.merchant_reference || order.trans_id,
					payment_id: resp.fort_id || '',
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('PayfortSeamlessClient statusCheck error:', err.response?.data?.response_message || err.message);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: err.message || 'Status check failed',
					raw_response: err.response?.data || { error: err.message },
				},
			};
		}
	}

	/**
	 * Refunds a captured/purchased transaction via the FortAPI REFUND command.
	 * PayFort refund amounts are minor units; status '06' is refund success.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.payfort, Type.seamless);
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
				metadata: { reqId, order, name: AcqName.payfort, type: Type.seamless, steps: Steps.refundOrder },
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
			console.error('PayfortSeamlessClient refund error:', err.response?.data?.response_message || err.message);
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
			console.error('PayfortSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/** POST the signed PURCHASE JSON to FortAPI and return the response body. */
	async purchase(reqId, order, params, credential) {
		const resp = await axios.post(this._apiUrl(credential), params, {
			headers: { 'Content-Type': 'application/json' },
			metadata: { reqId, order, name: AcqName.payfort, type: Type.seamless, steps: Steps.createOrder },
		});
		return resp.data;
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
			metadata: { reqId, order, name: AcqName.payfort, type: Type.seamless, steps: Steps.statusCheck },
		});
		return resp.data;
	}

	/**
	 * Persists a `failure_reason` write for createOrder failures. Additive — no
	 * status write, and DB errors never break the payment flow. Card data is
	 * never included in `raw`.
	 * @param {object} order - The order document (needs `_id`)
	 * @param {{ source: string, code: string|null, message: string, step: string, raw: object|null }} failureInput - Partial failure details
	 * @returns {Promise<void>}
	 */
	async _persistFailure(order, failureInput) {
		try {
			await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
		} catch (_dbErr) {
			console.error('Failed to persist PayFort createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PayfortSeamlessClient };
