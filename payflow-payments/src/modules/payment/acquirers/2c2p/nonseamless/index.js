const jwt = require('jsonwebtoken');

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

// 2C2P PGW (Payment Gateway) v4.3 hosted-payment-page non-seamless client.
//
// Flow: build a JWT-signed request (HS256) → POST /payment/4.3/paymentToken to
// obtain a `paymentToken` + `webPaymentUrl` → redirect the customer to the 2C2P
// hosted page. 2C2P redirects the browser back to `frontendReturnUrl` and POSTs
// a signed result JWT to `backendReturnUrl` (webhook). statusCheck queries
// /payment/4.3/paymentInquiry. All request/response bodies are a single JWT
// under `{ payload }`, signed/verified with the merchant SECRET_KEY.
//
// TODO(go-live): confirm the following against the merchant's 2C2P account:
//   - BASE_URL: prod `https://pgw.2c2p.com`, sandbox `https://sandbox-pgw.2c2p.com`.
//   - Credential names: MERCHANT_ID (merchantID), SECRET_KEY (JWT secret), BASE_URL.
//   - JWT algorithm: HS256 assumed. Some merchants are provisioned for RS256 /
//     PKCS#7 payload encryption instead — if so, jwt.sign/verify must switch to
//     the private/public key pair and algorithm from the merchant profile.
//   - JWT signature verification on the browser-return + backend webhook is
//     mandatory (done here via jwt.verify) — never trust an unverified payload.
//   - currencyCode is the ISO 4217 *numeric* code as a string (not the alpha
//     code). Only a few are hardcoded below — EXPAND/VERIFY the full set the
//     merchant transacts in before go-live; unmapped currencies fail closed.
//   - amount format: MAJOR units as a Number (e.g. 100.00 THB → 100), NOT minor
//     units. Confirm decimal handling for zero-decimal currencies if enabled.
//   - respCode / status code meanings: respCode '0000' == OK; status 'A'
//     (authorized) / 'S' (settled) == success; 'V' (void) / 'F' (failed) / 'RJ'
//     (rejected) == failure. Verify the merchant's enabled statuses.

const DEFAULT_BASE_URL = 'https://sandbox-pgw.2c2p.com';

// 2C2P payment statuses (paymentInquiry / webhook `status`).
const TWOC2P_SUCCESS_STATUSES = ['A', 'S'];
const TWOC2P_FAILURE_STATUSES = ['V', 'F', 'RJ'];
// Statuses that indicate the customer cancelled / the transaction was voided.
const TWOC2P_USER_STATUSES = ['V'];

// ISO 4217 numeric currency codes (string) keyed by alpha code. 2C2P wants the
// numeric code. Hardcoded subset — MUST be expanded/verified at go-live.
const CURRENCY_NUMERIC = Object.freeze({
	THB: '764',
	SGD: '702',
	INR: '356',
	USD: '840',
	MYR: '458',
	PHP: '608',
	IDR: '360',
	VND: '704',
	HKD: '344',
	JPY: '392',
	AED: '784',
	EUR: '978',
	GBP: '826',
	AUD: '036',
	CNY: '156',
});

// Common 2C2P respCode → message map. 2C2P codes are proprietary (not ISO 8583);
// `respDesc` from the acquirer is always preferred, this only fills the gap.
const TWOC2P_RESP_CODES = Object.freeze({
	'0000': 'Success',
	'0001': 'Transaction is pending',
	2001: 'Transaction declined by issuer',
	4001: 'Authentication failed',
	4002: 'Card authentication (3DS) failed',
});

/**
 * Classifies a non-success 2C2P inquiry / webhook payload into the shared
 * failure shape. 2C2P surfaces a `respCode` and a payment `status`; declines
 * default to ACQUIRER, a void/cancel maps to USER, and the step is 3DS when the
 * message is authentication-related. `respDesc` is preferred over the mapped
 * message when present.
 * @param {object} decoded - Decoded 2C2P JWT ({ respCode, respDesc, status, ... })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyTwoc2pFailure(decoded = {}) {
	const code = decoded.respCode != null ? String(decoded.respCode) : null;
	const status = decoded.status != null ? String(decoded.status).toUpperCase() : '';
	const message =
		decoded.respDesc ||
		(code != null ? TWOC2P_RESP_CODES[code] : null) ||
		`2C2P payment failed (${code || status || 'FAILED'})`;
	const isUser = TWOC2P_USER_STATUSES.includes(status);
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(message);
	return {
		source: isUser ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: isUser ? 'Payment cancelled by customer' : message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class Twoc2pNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.twoc2p, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { MERCHANT_ID, SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!MERCHANT_ID || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required 2C2P credentials');
			return this._createErrorResponse('2C2P configuration error');
		}

		const currencyCode = CURRENCY_NUMERIC[(order.curr_code || '').toUpperCase()];
		if (!currencyCode) {
			await this._persistCreateOrderFailure(
				order,
				'UNSUPPORTED_CURRENCY',
				`Unsupported 2C2P currency: ${order.curr_code}`
			);
			return this._createErrorResponse('2C2P configuration error');
		}

		const frontendReturnUrl = `${appUrl}/core/payment/response/${order._id}`;
		const backendReturnUrl = `${appUrl}/core/acquirer_webhook/2c2p`;

		try {
			const payloadObj = {
				merchantID: MERCHANT_ID,
				invoiceNo: order.trans_id,
				description: order.ord_title || order.desc || order.trans_id,
				amount: Number(order.amount),
				currencyCode,
				frontendReturnUrl,
				backendReturnUrl,
			};
			const token = jwt.sign(payloadObj, SECRET_KEY, { algorithm: 'HS256' });

			const response = await axios.post(
				`${baseUrl}/payment/4.3/paymentToken`,
				{ payload: token },
				{
					headers: { 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.twoc2p, type: Type.nonseamless, steps: Steps.createOrder },
				}
			);

			const responsePayload = response.data?.payload;
			if (!responsePayload) {
				await this._persistCreateOrderFailure(
					order,
					'NO_RESPONSE_PAYLOAD',
					'No payload in 2C2P paymentToken response',
					{
						source: FAILURE_SOURCES.ACQUIRER,
					}
				);
				return this._createErrorResponse('Payment processing error');
			}

			const decoded = jwt.verify(responsePayload, SECRET_KEY);
			if (decoded.respCode === '0000' && decoded.webPaymentUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: decoded.paymentToken });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: decoded.webPaymentUrl,
						form_fields: { paymentToken: decoded.paymentToken },
						method: 'GET',
					},
					acquirer_type: `${AcqName.twoc2p}_${Type.nonseamless}`,
				};
			}

			await this._persistCreateOrderFailure(
				order,
				decoded.respCode || 'CREATE_ORDER_FAILED',
				decoded.respDesc || '2C2P payment token creation failed',
				{ source: FAILURE_SOURCES.ACQUIRER }
			);
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const apiError = e.response?.data?.message || e.message || '2C2P transaction creation failed';
			console.error('Error in createOrder 2c2p_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, e.response?.data?.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const { MERCHANT_ID, SECRET_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			if (!MERCHANT_ID || !SECRET_KEY) {
				return this._statusFailure('FAILED', 'Missing required 2C2P credentials', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required 2C2P credentials',
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			const token = jwt.sign({ merchantID: MERCHANT_ID, invoiceNo: order.trans_id, locale: 'en' }, SECRET_KEY, {
				algorithm: 'HS256',
			});

			const response = await axios.post(
				`${baseUrl}/payment/4.3/paymentInquiry`,
				{ payload: token },
				{
					headers: { 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.twoc2p, type: Type.nonseamless, steps: Steps.statusCheck },
				}
			);

			const responsePayload = response.data?.payload;
			if (!responsePayload) {
				return this._statusFailure('FAILED', 'No payload in 2C2P inquiry response', order, {
					source: FAILURE_SOURCES.ACQUIRER,
					code: 'NO_RESPONSE_DATA',
					message: 'No 2C2P inquiry payload received',
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			const decoded = jwt.verify(responsePayload, SECRET_KEY);
			if (decoded.tranRef) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: decoded.tranRef });
			}

			const status = String(decoded.status || '').toUpperCase();
			const isSuccess = decoded.respCode === '0000' && TWOC2P_SUCCESS_STATUSES.includes(status);
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyTwoc2pFailure(decoded));

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: decoded.status || decoded.respCode,
					payment_ref: decoded.invoiceNo || order.trans_id,
					payment_id: decoded.tranRef || '',
					raw_response: decoded,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('2C2P statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || '2C2P status check failed',
				step: FAILURE_STEPS.STATUS_CHECK,
			});
		}
	}

	/**
	 * Verifies a 2C2P backend webhook. 2C2P POSTs `{ payload: <JWT> }`; the JWT
	 * is verified with the merchant SECRET_KEY (jwt.verify throws on a bad
	 * signature → treated as unverified / OUR_END).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { SECRET_KEY } = credential;
			const body = (webhookData && webhookData.body) || webhookData || {};
			const payload = body.payload || (webhookData && webhookData.payload);

			if (!payload) {
				return { success: false, verified: false, message: 'No 2C2P webhook payload received' };
			}

			let decoded;
			try {
				decoded = jwt.verify(payload, SECRET_KEY);
			} catch (verifyErr) {
				console.error('2C2P webhook signature verification failed:', verifyErr.message);
				return {
					success: false,
					verified: false,
					data: {
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'WEBHOOK_VERIFY_FAILED',
							message: 'Unable to verify 2C2P webhook signature',
							step: FAILURE_STEPS.PAYMENT_RESPONSE,
						}),
						raw_response: body,
					},
				};
			}

			const status = String(decoded.status || '').toUpperCase();
			const isSuccess = decoded.respCode === '0000' && TWOC2P_SUCCESS_STATUSES.includes(status);

			return {
				success: isSuccess,
				verified: true,
				data: {
					status_code: decoded.status || decoded.respCode,
					payment_ref: decoded.invoiceNo,
					payment_id: decoded.tranRef,
					raw_response: decoded,
					...(!isSuccess && (TWOC2P_FAILURE_STATUSES.includes(status) || decoded.respCode !== '0000')
						? toStatusFailureFields(classifyTwoc2pFailure(decoded))
						: {}),
				},
			};
		} catch (error) {
			console.error('2C2P webhook error:', error.message);
			return { success: false, verified: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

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
			console.error('Failed to persist 2C2P createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { Twoc2pNonSeamlessClient };
