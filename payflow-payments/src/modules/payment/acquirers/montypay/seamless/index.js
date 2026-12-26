// src/modules/payment/acquirers/montypay/seamless/index.js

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

// MontyPay Direct API (seamless) card client (MENA / Jordan PCI gateway).
//
// Flow: card data is collected on the PayFlow host page and posted
// server-to-server to MontyPay's Direct API with a signed order hash. MontyPay
// either settles synchronously (success), returns a 3DS redirect URL (PayFlow
// drives the redirect), or declines. statusCheck queries the payment; refund
// posts a signed refund; webhooks carry the same order hash.
//
// BEST-EFFORT SCAFFOLD — MontyPay's integration docs are behind a partner
// login, so ALL specifics below are UNVERIFIED and must be confirmed against
// the merchant's MontyPay integration pack before go-live.
//
// TODO(go-live) — CRITICAL, verify against MontyPay partner docs:
//   - HASH ALGORITHM (top go-live risk): assumed
//     `base64( strToUpper( sha1( strToLower( md5( order_number + order_amount
//     + order_currency + order_description + PASSWORD ) ) ) ) )` in
//     `montypayOrderHash()`. Also verify the statusCheck / refund / webhook
//     hash inputs (refund assumed payment_id + amount + PASSWORD in
//     `montypayActionHash()`).
//   - BASE_URL: assumed `https://checkout.montypay.com` (credential.BASE_URL
//     override supported).
//   - Credential names: MERCHANT_KEY, PASSWORD.
//   - Endpoints: direct payment `POST /api/v1/payment`, status
//     `POST /api/v1/status`, refund `POST /api/v1/refund`.
//   - Card field names: `card.number/expiry_month/expiry_year/cvv/holder`
//     assumed; 3DS return URL field (`term_url_3ds`) assumed.
//   - 3DS response field: `redirect_url` (fallbacks `acs_url`,
//     `redirect.url`) assumed; status vocabulary assumed
//     success/settled/pending/redirect/3ds/declined/cancelled.
//   - Amount format: MAJOR units with 2 decimals (e.g. '49.90') assumed —
//     verify, incl. JOD (3-decimal currency) handling.
//   - convertRefundAmount has NO MONTYPAY entry -> default branch (amount
//     passed through as-is, major units); add an entry if MontyPay expects
//     otherwise.

const DEFAULT_BASE_URL = 'https://checkout.montypay.com';

// MontyPay payment status vocabulary (UNVERIFIED — see go-live notes above).
const MONTYPAY_SUCCESS_STATUSES = ['success', 'settled'];
const MONTYPAY_PENDING_STATUSES = ['pending', 'prepare', 'redirect', '3ds'];
const MONTYPAY_USER_CANCEL_STATUSES = ['cancel', 'canceled', 'cancelled'];

/** Format an amount in MAJOR units with 2 decimals (e.g. '49.90'). */
function formatAmount(amount) {
	return Number(amount).toFixed(2);
}

/** Parse "MM/YY" or "MM/YYYY" into { expiry_month, expiry_year } strings. */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		year = parseInt(yearStr, 10);
	}
	return { expiry_month: String(parseInt(month, 10)).padStart(2, '0'), expiry_year: String(year) };
}

/**
 * MontyPay order hash (UNVERIFIED — top go-live risk):
 * `base64( strToUpper( sha1( strToLower( md5( number + amount + currency +
 * description + password ) ) ) ) )`.
 * @param {string} number - Order number (our trans_id)
 * @param {string} amount - Order amount, major units, 2 decimals
 * @param {string} currency - ISO currency code, upper case
 * @param {string} description - Order description (must match the payload)
 * @param {string} password - MontyPay merchant password (never logged)
 * @returns {string} base64 hash
 */
function montypayOrderHash(number, amount, currency, description, password) {
	const md5Hex = crypto
		.createHash('md5')
		.update(`${number}${amount}${currency}${description}${password}`)
		.digest('hex');
	const sha1Hex = crypto.createHash('sha1').update(md5Hex.toLowerCase()).digest('hex');
	return Buffer.from(sha1Hex.toUpperCase()).toString('base64');
}

/**
 * MontyPay action hash for payment-id based operations (refund). Assumed to be
 * the same md5 -> sha1 -> uppercase -> base64 chain over
 * `payment_id + amount + password` (UNVERIFIED).
 * @param {string} paymentId - MontyPay payment id
 * @param {string} amount - Amount, major units, 2 decimals
 * @param {string} password - MontyPay merchant password (never logged)
 * @returns {string} base64 hash
 */
function montypayActionHash(paymentId, amount, password) {
	const md5Hex = crypto.createHash('md5').update(`${paymentId}${amount}${password}`).digest('hex');
	const sha1Hex = crypto.createHash('sha1').update(md5Hex.toLowerCase()).digest('hex');
	return Buffer.from(sha1Hex.toUpperCase()).toString('base64');
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * MontyPay payload (payment/status/webhook response). MontyPay decline codes
 * are treated as proprietary — an explicit message is always passed.
 * Customer cancellation maps to USER; hash/auth/validation errors map to
 * OUR_END; everything else is an ACQUIRER decline. Step is '3DS' when the
 * failure text is authentication-related, otherwise `defaultStep`.
 * @param {object} payload - MontyPay response/webhook payload
 * @param {string} defaultStep - Step to record when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyMontypayFailure(payload = {}, defaultStep) {
	const firstError = Array.isArray(payload.errors) && payload.errors.length > 0 ? payload.errors[0] : {};
	const status = String(payload.status || payload.result || '').toLowerCase();
	const code =
		payload.decline_reason_code ||
		payload.error_code ||
		firstError.error_code ||
		payload.code ||
		payload.status ||
		null;
	const acquirerText =
		payload.decline_reason || payload.error_message || firstError.error_message || payload.message || null;
	const text = `${acquirerText || ''} ${code || ''}`;
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(text);
	const isOurEnd = /hash|merchant_key|signature|unauthoriz|invalid request|validation|required field/i.test(text);

	let source = FAILURE_SOURCES.ACQUIRER;
	let message = acquirerText || `MontyPay payment failed (${code || status || 'FAILED'})`;
	if (MONTYPAY_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer';
	} else if (isOurEnd) {
		source = FAILURE_SOURCES.OUR_END;
	}

	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = defaultStep || FAILURE_STEPS.AUTHORIZATION;
	}
	return { source, code, message, step };
}

class MontypaySeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.montypay, Type.seamless);
	}

	/**
	 * Posts the raw card to MontyPay's Direct API server-to-server (seamless).
	 * Card data is collected on the PayFlow host page; PayFlow drives the 3DS
	 * redirect when MontyPay returns one. Only CARD is supported.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const pt = order.payment_method_details?.type;
		if (pt !== 'CARD') {
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: `MontyPay seamless supports CARD only, got ${pt}` },
			};
		}

		const { MERCHANT_KEY, PASSWORD } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		if (!MERCHANT_KEY || !PASSWORD) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required MontyPay credentials');
			return this._renderError('MontyPay configuration error');
		}

		try {
			const amount = formatAmount(order.amount);
			const currency = (order.curr_code || '').toUpperCase();
			const description = order.desc || order.ord_title || order.trans_id;
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const billing = order.billing_details || {};

			const cd = order.payment_method_details.card_details;
			const { expiry_month, expiry_year } = parseExpiry(cd.exp_date);
			const holder =
				cd.card_holder_name || `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim();

			const payload = {
				merchant_key: MERCHANT_KEY,
				operation: 'purchase',
				success_url: responseUrl,
				cancel_url: responseUrl,
				term_url_3ds: responseUrl,
				hash: montypayOrderHash(order.trans_id, amount, currency, description, PASSWORD),
				order: {
					number: order.trans_id,
					amount,
					currency,
					description,
				},
				customer: {
					name: holder || billing.name || 'Customer',
					email: order.customer_email || billing.email || '',
				},
				billing_address: {
					country: billing.country || '',
					state: billing.state || '',
					city: billing.city || '',
					address: billing.address || '',
					zip: billing.zip || billing.pincode || '',
					phone: order.customer_mobile || billing.phone || '',
				},
				card: {
					number: cd.card_number,
					expiry_month,
					expiry_year,
					cvv: cd.card_cvv,
					holder,
				},
			};

			const response = await axios.post(`${baseUrl}/api/v1/payment`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.montypay, type: Type.seamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const paymentId = resp.payment_id || resp.id || null;
			if (paymentId) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: paymentId });
			}

			const status = String(resp.status || resp.result || '').toLowerCase();
			const isSuccess = MONTYPAY_SUCCESS_STATUSES.includes(status);

			// 3DS / additional authentication required -> redirect the customer.
			const redirectUrl = resp.redirect_url || resp.acs_url || resp.redirect?.url;
			if (!isSuccess && redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			// Success / pending -> hand control back to our own response handler.
			if (isSuccess || status === 'pending' || status === 'prepare') {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: responseUrl,
				};
			}

			// Synchronous decline — persist acquirer-wise failure classification
			// (additive; the status flow is unchanged).
			const failureInput = classifyMontypayFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								payment_id: paymentId,
								status: resp.status || null,
								decline_reason_code: resp.decline_reason_code || resp.error_code || null,
								decline_reason: resp.decline_reason || resp.error_message || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist MontyPay createOrder failure_reason to DB:', _dbErr.message);
			}
			return this._renderError(`MontyPay payment failed (status: ${resp.status || 'declined'})`);
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.error_message || errBody?.message || e.message || 'MontyPay payment failed';
			console.error('MontypaySeamlessClient createOrder error:', apiError);
			let failureInput;
			if (errBody) {
				failureInput = classifyMontypayFailure(errBody, FAILURE_STEPS.CREATE_ORDER);
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: apiError,
					step: FAILURE_STEPS.CREATE_ORDER,
				};
			}
			await this._persistCreateOrderFailure(order, failureInput.code, failureInput.message, {
				source: failureInput.source,
				step: failureInput.step,
			});
			return this._renderError('Payment processing error');
		}
	}

	/** Queries a MontyPay payment's status by order number / payment id. */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.temp_order_id || order.acquirer_transaction_id || null;
			if (!paymentId && !order.trans_id) {
				return this._statusFailure('FAILED', 'No MontyPay payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No MontyPay payment reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const payload = {
				merchant_key: credential.MERCHANT_KEY,
				order_number: order.trans_id,
				hash: this._orderHash(order, credential),
			};
			if (paymentId) {
				payload.payment_id = paymentId;
			}

			const response = await axios.post(`${baseUrl}/api/v1/status`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.montypay, type: Type.seamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			const status = String(resp.status || resp.payment_status || '').toLowerCase();
			const acquirerPaymentId = resp.payment_id || resp.id || paymentId || '';
			if (acquirerPaymentId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: acquirerPaymentId });
			}

			const isSuccess = MONTYPAY_SUCCESS_STATUSES.includes(status);
			const isPending = MONTYPAY_PENDING_STATUSES.includes(status);
			let failureDetails = {};
			if (!isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(classifyMontypayFailure(resp, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: resp.status || resp.payment_status || 'UNKNOWN',
					payment_ref: resp.order?.number || order.trans_id,
					payment_id: acquirerPaymentId,
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('MontypaySeamlessClient statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'MontyPay status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/** Refunds a MontyPay payment (full or partial). Amount in MAJOR units. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.montypay, Type.seamless);
			const amount = formatAmount(convertedAmount);
			const paymentId = order.acquirer_transaction_id || order.temp_order_id;

			const payload = {
				merchant_key: credential.MERCHANT_KEY,
				payment_id: paymentId,
				amount,
				hash: montypayActionHash(paymentId, amount, credential.PASSWORD),
			};

			const response = await axios.post(`${baseUrl}/api/v1/refund`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.montypay, type: Type.seamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const result = String(resp.result || resp.status || '').toLowerCase();
			if (['success', 'accepted', 'refunded', 'refund', 'pending'].includes(result)) {
				return {
					success: true,
					status_code: resp.status || resp.result,
					refundid: resp.payment_id || resp.id || paymentId,
					raw_response: resp,
				};
			}
			return {
				success: false,
				message: resp.error_message || resp.decline_reason || resp.message || 'MontyPay refund failed',
				raw_response: resp,
			};
		} catch (error) {
			console.error('MontypaySeamlessClient refund error:', error.response?.data?.error_message || error.message);
			return {
				success: false,
				message: error.response?.data?.error_message || error.message,
				error_code: error.response?.status,
				raw_response: error.response?.data || { error: error.message },
			};
		}
	}

	/**
	 * Verifies a MontyPay callback: the body carries a `hash` computed with the
	 * same order-field chain (UNVERIFIED — see go-live notes). Length-checked
	 * before timingSafeEqual.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const body = webhookData?.body || webhookData || {};
			const receivedHash = body.hash || webhookData?.headers?.['x-signature'] || '';

			let verified = false;
			if (credential?.PASSWORD && receivedHash) {
				const expected = montypayOrderHash(
					body.order_number || body.order?.number || '',
					body.order_amount || body.order?.amount || body.amount || '',
					body.order_currency || body.order?.currency || body.currency || '',
					body.order_description || body.order?.description || body.description || '',
					credential.PASSWORD
				);
				const expectedBuf = Buffer.from(expected);
				const receivedBuf = Buffer.from(String(receivedHash));
				verified = expectedBuf.length === receivedBuf.length && crypto.timingSafeEqual(expectedBuf, receivedBuf);
			}

			const status = String(body.status || '').toLowerCase();
			const isSuccess = MONTYPAY_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (verified && !isSuccess && !MONTYPAY_PENDING_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyMontypayFailure(body, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: body.status,
					payment_ref: body.order_number || body.order?.number,
					payment_id: body.payment_id || body.id,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('MontypaySeamlessClient webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/** Builds the signed order hash from the order's payload fields. */
	_orderHash(order, credential) {
		const amount = formatAmount(order.amount);
		const currency = (order.curr_code || '').toUpperCase();
		const description = order.desc || order.ord_title || order.trans_id;
		return montypayOrderHash(order.trans_id, amount, currency, description, credential.PASSWORD);
	}

	_renderError(message) {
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
			console.error('Failed to persist MontyPay createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { MontypaySeamlessClient };
