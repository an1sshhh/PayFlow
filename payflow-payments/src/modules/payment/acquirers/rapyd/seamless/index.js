// src/modules/payment/acquirers/rapyd/seamless/index.js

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

// Rapyd server-to-server (seamless) card client.
//
// Flow: card data is collected on the PayFlow host page and sent to Rapyd
// directly (POST /v1/payments). Rapyd either settles synchronously (status
// `CLO`, `paid: true`) or returns a 3DS `redirect_url` (status `ACT`) that the
// customer must be redirected to. On 3DS completion Rapyd redirects back to our
// `complete_payment_url` and `statusCheck` (GET /v1/payments/{id}) reconciles.
// Every request is HMAC-SHA256 signed; webhooks carry a `signature` header
// signed over `url_path + salt + timestamp + access_key + secret_key + body`.
//
// TODO(go-live): confirm against the merchant's Rapyd account —
//  - BASE_URL: prod `https://api.rapyd.net`, sandbox `https://sandboxapi.rapyd.net`.
//  - credential key names: ACCESS_KEY / SECRET_KEY (secret must NEVER be logged).
//  - signature encoding: base64( hex( HMAC_SHA256(to_sign, SECRET_KEY) ) ),
//    to_sign = method + url_path + salt + timestamp + access_key + secret_key + body.
//  - payment_method `type`: `<country>_<scheme>_card` (e.g. `us_visa_card`). The
//    exact enabled method type is per Rapyd account/country — override via
//    credential.CARD_METHOD_TYPE. COUNTRY comes from credential.COUNTRY else the
//    order billing country (ISO-2, lower-cased); scheme is derived from the BIN.
//  - 3DS field: `redirect_url` on the payment object (may sit under
//    `payment_method_data.redirect_url` in some responses).
//  - money units: amount sent in MAJOR units (assumed). RAPYD_SL is not yet
//    mapped in convertRefundAmount — add it (divide by 100 for major units) if
//    the live refund spec expects major units.
//  - refund path `/v1/refunds` with `{ payment, amount }`.
//  - payment status codes: CLO=paid, ACT=pending/3DS, CAN=cancelled, EXP=expired,
//    ERR/REJ=declined, plus the `paid` boolean.

const DEFAULT_BASE_URL = 'https://sandboxapi.rapyd.net';
const PAYMENTS_PATH = '/v1/payments';
const REFUNDS_PATH = '/v1/refunds';
const WEBHOOK_PATH = '/core/acquirer_webhook/rapyd';

// Rapyd payment status codes.
const RAPYD_SUCCESS_STATUS = 'CLO';
const RAPYD_PENDING_STATUS = 'ACT';
const RAPYD_USER_STATUSES = ['CAN', 'EXP'];
const RAPYD_FAILURE_STATUSES = ['ERR', 'REJ', 'CAN', 'EXP'];

/** Parse "MM/YY" or "MM/YYYY" into Rapyd's { expiration_month, expiration_year } (2-digit strings). */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	const expiration_month = String(parseInt(month, 10)).padStart(2, '0');
	const year = String(yearStr || '');
	const expiration_year = year.length >= 4 ? year.slice(-2) : year.padStart(2, '0');
	return { expiration_month, expiration_year };
}

/**
 * Derives the Rapyd card scheme slug from the leading BIN digit
 * (4 = visa, 5 = mastercard, 3 = amex). Defaults to visa when unknown.
 * @param {string} cardNumber - PAN (never logged)
 * @returns {string}
 */
function detectScheme(cardNumber) {
	const first = String(cardNumber || '')
		.trim()
		.charAt(0);
	if (first === '4') {
		return 'visa';
	}
	if (first === '5') {
		return 'mastercard';
	}
	if (first === '3') {
		return 'amex';
	}
	return 'visa';
}

/**
 * Builds the Rapyd payment method type string for a given country and card.
 *
 * Rapyd uses country-specific naming conventions:
 *   - India (`in`): `in_credit_{scheme}_card` / `in_debit_{scheme}_card`
 *     (credit/debit distinction required). Defaults to `credit` since BIN-level
 *     credit-vs-debit detection is not available. Amex is always `in_amex_card`.
 *   - Other countries: `{country}_{scheme}_card` (e.g. `us_visa_card`).
 *
 * The `CARD_METHOD_TYPE` credential field is deprecated and ignored — the scheme
 * is always derived from the BIN. Merchants should configure supported card brands
 * via their Rapyd dashboard instead.
 *
 * @param {string} country - Lowercase ISO-2 country code.
 * @param {string} cardNumber - Card PAN (used for BIN-based scheme detection).
 * @returns {string} Rapyd payment method type, e.g. `us_visa_card` or `in_credit_mastercard_card`.
 */
function getPaymentMethodType(country, cardNumber) {
	const scheme = detectScheme(cardNumber);
	if (country === 'in') {
		// India requires credit/debit prefix.
		if (scheme === 'amex') {
			return 'in_amex_card';
		}
		// Default to credit; merchants can override via CARD_METHOD_TYPE.
		return `in_credit_${scheme}_card`;
	}
	return `${country}_${scheme}_card`;
}

/**
 * Classifies a non-success Rapyd payment. Customer cancellation ('CAN') and
 * expiry ('EXP') are USER; declines ('ERR'/'REJ') are ACQUIRER, using the
 * proprietary `failure_code` / `failure_message` when present. Step is 3DS when
 * the message is authentication-related, otherwise AUTHORIZATION.
 * @param {object} payment - Rapyd payment object ({ status, paid, failure_code, failure_message })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyRapydFailure(payment = {}) {
	const status = payment.status || null;
	const code = payment.failure_code || status || null;
	const message = payment.failure_message || payment.failure_message_detail || null;
	const isUser = RAPYD_USER_STATUSES.includes(status);
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(message || '');
	let resolvedMessage;
	if (isUser) {
		resolvedMessage = status === 'CAN' ? 'Payment cancelled by customer' : 'Payment expired before completion';
	} else {
		resolvedMessage = message || `Payment failed at Rapyd (${status || 'FAILED'})`;
	}
	return {
		source: isUser ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: resolvedMessage,
		step: is3ds ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class RapydSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.rapyd, Type.seamless);
	}

	/**
	 * Create a Rapyd payment server-to-server (direct/seamless). Card data is
	 * collected on the PayFlow host page and sent to Rapyd directly; PayFlow drives
	 * the 3DS redirect. Only CARD is supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {

		try {
			const pt = order.payment_method_details?.type;
			if (pt !== 'CARD') {
				return {
					success: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `Rapyd seamless supports CARD only, got ${pt}` },
					status: null,
				};
			}
			const cd = order.payment_method_details.card_details;
			const { expiration_month, expiration_year } = parseExpiry(cd.exp_date);
			const country = (credential.COUNTRY || order.billing_details?.address?.country || '').toLowerCase();
			// Derive the payment method type from the card number's BIN prefix and
			// country. India requires a credit/debit prefix (`in_credit_visa_card`)
			// while most other countries use the simpler `{country}_{scheme}_card`
			// format (e.g. `us_visa_card`). The `CARD_METHOD_TYPE` credential is
			// retained for backwards-compatibility but is deprecated and ignored.
			const methodType = getPaymentMethodType(country, cd.card_number);
			const returnUrl = `${appUrl}/core/payment/response/${order._id}`;

			const payload = {
				amount: Number(order.amount),
				currency: (order.curr_code || '').toUpperCase(),
				merchant_reference_id: order.trans_id,
				payment_method: {
					type: methodType,
					fields: {
						number: cd.card_number,
						expiration_month,
						expiration_year,
						cvv: cd.card_cvv,
						name: cd.card_holder_name || `${order.customer_first_name} ${order.customer_last_name}`,
					},
				},
				capture: true,
				complete_payment_url: returnUrl,
				error_payment_url: returnUrl,
			};

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const bodyString = JSON.stringify(payload);
			const headers = this._headers('post', PAYMENTS_PATH, bodyString, credential);

			const response = await axios.post(`${baseUrl}${PAYMENTS_PATH}`, bodyString, {
				headers,
				metadata: { reqId, order, name: AcqName.rapyd, type: Type.seamless, steps: Steps.createOrder },
			});

			const payment = response.data?.data || {};
			if (payment.id) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: payment.id });
			}

			// 3DS / additional authentication required -> redirect the customer.
			const redirectUrl = payment.redirect_url || payment.payment_method_data?.redirect_url;
			if (payment.status === RAPYD_PENDING_STATUS && redirectUrl) {
				return {
					success: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
					status: payment.status,
				};
			}

			// Settled synchronously — hand control back to our own response handler
			// to reconcile status.
			if (payment.status === RAPYD_SUCCESS_STATUS && payment.paid === true) {
				return {
					success: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: returnUrl,
					status: payment.status,
				};
			}

			// Synchronous failure — declined ('ERR'/'REJ') or cancelled/expired.
			// Persist acquirer-wise failure classification (additive — status flow
			// unchanged).
			const failureInput = classifyRapydFailure(payment);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								id: payment.id || null,
								status: payment.status || null,
								paid: payment.paid ?? null,
								failure_code: payment.failure_code || null,
								failure_message: payment.failure_message || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Rapyd createOrder failure_reason to DB:', _dbErr.message);
			}
			return {
				success: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: failureInput.message },
				status: payment.status || null,
			};
		} catch (e) {
			const errStatus = e.response?.data?.status;
			const errData = e.response?.data?.data || {};
			const apiError = errStatus?.message || e.message || 'Rapyd payment failed';
			console.error('RapydSeamlessClient createOrder error:', apiError);
			console.error('RapydSeamlessClient createOrder error_code:', errStatus?.error_code);
			console.error('RapydSeamlessClient createOrder error response data:', errData);
			let failureInput;
			if (errStatus) {
				failureInput = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: errStatus.error_code || 'CREATE_ORDER_FAILED',
					message: apiError,
					step: FAILURE_STEPS.CREATE_ORDER,
					raw: { error_code: errStatus.error_code || null, message: errStatus.message || null },
				};
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: apiError,
					step: FAILURE_STEPS.CREATE_ORDER,
					raw: null,
				};
			}
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
			} catch (_dbErr) {
				console.error('Failed to persist Rapyd createOrder failure_reason to DB:', _dbErr.message);
			}
			return {
				success: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: apiError },
				status: null,
			};
		}
	}

	/** Query a Rapyd payment's status. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const path = `${PAYMENTS_PATH}/${order.temp_order_id}`;
			const headers = this._headers('get', path, '', credential);

			const response = await axios.get(`${baseUrl}${path}`, {
				headers,
				metadata: { reqId, order, name: AcqName.rapyd, type: Type.seamless, steps: Steps.statusCheck },
			});

			const payment = response.data?.data || {};
			const paymentStatus = payment.status || '';

			// Only terminal failure states produce failure_* fields — pending ('ACT')
			// and success ('CLO' + paid) never do (the generic layer clears
			// failure_reason on terminal success).
			const failureDetails = RAPYD_FAILURE_STATUSES.includes(paymentStatus)
				? toStatusFailureFields(classifyRapydFailure(payment))
				: {};

			return {
				success: true,
				data: {
					status_code: paymentStatus,
					payment_ref: payment.merchant_reference_id || order.trans_id,
					payment_id: payment.id || '',
					raw_response: payment,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('RapydSeamlessClient statusCheck error:', err.response?.data?.status?.message || err.message);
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

	/** Refund a captured Rapyd payment (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.rapyd, Type.seamless);
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const payload = {
				payment: order.temp_order_id,
				amount: convertedAmount,
			};
			const bodyString = JSON.stringify(payload);
			const headers = this._headers('post', REFUNDS_PATH, bodyString, credential);

			const response = await axios.post(`${baseUrl}${REFUNDS_PATH}`, bodyString, {
				headers,
				metadata: { reqId, order, name: AcqName.rapyd, type: Type.seamless, steps: Steps.refundOrder },
			});
			const refundData = response.data?.data || {};
			return {
				success: true,
				status_code: refundData.status, // e.g. "COM" | "REJ" | "CLO"
				refundid: refundData.id,
				raw_response: refundData,
			};
		} catch (err) {
			console.error('RapydSeamlessClient refund error:', err.response?.data?.status?.message || err.message);
			return {
				success: false,
				message: err.response?.data?.status?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Verifies a Rapyd webhook: HMAC-SHA256 over
	 * `url_path + salt + timestamp + access_key + secret_key + rawBody`, encoded
	 * as base64(hex(...)) and compared against the `signature` header.
	 */
	async webhook(webhookData) {
		try {
			const { headers = {}, rawBody = '', body = {}, credential = {} } = webhookData || {};
			const { ACCESS_KEY, SECRET_KEY } = credential;
			const urlPath = credential.WEBHOOK_PATH || WEBHOOK_PATH;
			const salt = headers.salt || '';
			const timestamp = headers.timestamp || '';
			const signature = headers.signature || '';

			let verified = false;
			if (ACCESS_KEY && SECRET_KEY && signature) {
				const toSign = `${urlPath}${salt}${timestamp}${ACCESS_KEY}${SECRET_KEY}${rawBody}`;
				const hex = crypto.createHmac('sha256', SECRET_KEY).update(toSign).digest('hex');
				const expected = Buffer.from(hex).toString('base64');
				const expectedBuf = Buffer.from(expected);
				const signatureBuf = Buffer.from(String(signature));
				verified = expectedBuf.length === signatureBuf.length && crypto.timingSafeEqual(expectedBuf, signatureBuf);
			}

			const data = body.data || {};
			const isPaid = data.status === RAPYD_SUCCESS_STATUS && data.paid === true;

			return {
				success: verified && isPaid,
				verified,
				data: {
					status_code: data.status,
					payment_ref: data.merchant_reference_id,
					payment_id: data.id,
					raw_response: body,
					...(verified && !isPaid ? toStatusFailureFields(classifyRapydFailure(data)) : {}),
				},
			};
		} catch (error) {
			console.error('RapydSeamlessClient webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Builds the HMAC-SHA256 signature for a Rapyd request.
	 * to_sign = method + url_path + salt + timestamp + access_key + secret_key + body,
	 * signed with SECRET_KEY, hex-digested, then base64-encoded.
	 */
	_signature(method, path, bodyString, salt, timestamp, credential) {
		const toSign =
			method.toLowerCase() +
			path +
			salt +
			timestamp +
			credential.ACCESS_KEY +
			credential.SECRET_KEY +
			(bodyString || '');
		const hex = crypto.createHmac('sha256', credential.SECRET_KEY).update(toSign).digest('hex');
		return Buffer.from(hex).toString('base64');
	}

	/**
	 * Assembles the signed Rapyd request headers (access_key, salt, timestamp,
	 * signature, Content-Type). salt is 8 random bytes hex; timestamp is unix seconds.
	 */
	_headers(method, path, bodyString, credential) {
		const salt = crypto.randomBytes(8).toString('hex');
		const timestamp = Math.floor(Date.now() / 1000).toString();
		const signature = this._signature(method, path, bodyString, salt, timestamp, credential);
		return {
			access_key: credential.ACCESS_KEY,
			salt,
			timestamp,
			signature,
			'Content-Type': 'application/json',
		};
	}
}

module.exports = { RapydSeamlessClient };
