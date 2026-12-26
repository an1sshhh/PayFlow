const jwt = require('jsonwebtoken');
const jose = require('node-jose');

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

// 2C2P PGW (Payment Gateway) v4.3 SEAMLESS (server-to-server) card + 3DS client.
//
// Flow (card data collected on the PayFlow host page, S2S to 2C2P, PayFlow drives 3DS):
//   1. Build a JWT-signed request (HS256) → POST /payment/4.3/paymentToken to
//      obtain a `paymentToken`.
//   2. JWE-encrypt the card details with the merchant's 2C2P public certificate
//      (RSA-OAEP-256 / A256GCM) — the raw PAN/CVV NEVER leaves the process
//      unencrypted.
//   3. POST /payment/4.3/payment with `{ payload: <signed JWT of { paymentToken,
//      payment: { code, data: { name, encCardData } } }> }`. respCode '0000' with
//      a redirect URL → drive the 3DS redirect; '0000' without a redirect →
//      hand control back to our own response handler; anything else → decline.
// statusCheck reuses the non-seamless /payment/4.3/paymentInquiry. All request/
// response bodies are a single JWT under `{ payload }`, signed/verified with the
// merchant SECRET_KEY.
//
// TODO(go-live): confirm the following against the merchant's 2C2P account:
//   - BASE_URL: prod `https://pgw.2c2p.com`, sandbox `https://sandbox-pgw.2c2p.com`.
//   - Credential names: MERCHANT_ID (merchantID), SECRET_KEY (JWT secret),
//     PUBLIC_KEY_PEM (2C2P card-encryption public cert), BASE_URL.
//   - **CRITICAL — JWE card encryption**: the exact scheme (alg/enc), the
//     certificate format, the encrypted-field name (`encCardData` vs
//     `encryptedCardInfo`) and the card-blob shape (whether 2C2P's my2c2p
//     browser lib bundles { cardnumber, month, year, cvv } into ONE compact JWE,
//     or expects separate encrypted fields) MUST be verified against the
//     merchant's 2C2P encryption spec / my2c2p.js. `_encryptCard` below uses
//     RSA-OAEP-256 / A256GCM over a single JSON blob as the assumed default. If
//     PUBLIC_KEY_PEM is absent we FAIL CLOSED — a raw PAN is never transmitted.
//   - JWT algorithm: HS256 assumed. Some merchants are provisioned for RS256 /
//     payload encryption instead — if so, jwt.sign/verify must switch keys/alg.
//   - JWT signature verification on the do-payment response + backend webhook is
//     mandatory (done via jwt.verify) — never trust an unverified payload.
//   - currencyCode is the ISO 4217 *numeric* code as a string. Only a subset is
//     hardcoded below — EXPAND/VERIFY the full set before go-live; unmapped
//     currencies fail closed.
//   - amount format: MAJOR units as a Number (e.g. 100.00 THB → 100), NOT minor
//     units. Confirm decimal handling for zero-decimal currencies if enabled.
//   - respCode / status meanings: respCode '0000' == OK; status 'A' (authorized)
//     / 'S' (settled) == success; 'V' (void) / 'F' (failed) / 'RJ' (rejected) ==
//     failure. Verify the merchant's enabled statuses.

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

/** Parse "MM/YY" or "MM/YYYY" into { exp_month, exp_year } (4-digit year). */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let exp_year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		exp_year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		exp_year = parseInt(yearStr, 10);
	}
	return { exp_month: parseInt(month, 10), exp_year };
}

/**
 * Classifies a non-success 2C2P inquiry / webhook / do-payment payload into the
 * shared failure shape. 2C2P surfaces a `respCode` and a payment `status`;
 * declines default to ACQUIRER, a void/cancel maps to USER, and the step is 3DS
 * when the message is authentication-related. `respDesc` is preferred over the
 * mapped message when present.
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

class Twoc2pSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.twoc2p, Type.seamless);
	}

	/**
	 * Create a 2C2P payment token, JWE-encrypt the card, and submit it S2S. Card
	 * data is collected on the PayFlow host page; PayFlow drives the 3DS redirect.
	 * Only CARD is supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const pt = order?.payment_method_details?.type;
		if (pt !== 'CARD') {
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: `2C2P seamless supports CARD only, got ${pt}` },
			};
		}

		const { MERCHANT_ID, SECRET_KEY, PUBLIC_KEY_PEM } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!MERCHANT_ID || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required 2C2P credentials', {
				source: FAILURE_SOURCES.OUR_END,
			});
			return this._errorRender('2C2P configuration error');
		}

		// Fail closed: without the 2C2P card-encryption public certificate we cannot
		// JWE-encrypt the card, and we must NEVER fall back to sending a raw PAN.
		if (!PUBLIC_KEY_PEM) {
			await this._persistCreateOrderFailure(
				order,
				'MISSING_ENCRYPTION_KEY',
				'Missing 2C2P card-encryption public key (PUBLIC_KEY_PEM)',
				{ source: FAILURE_SOURCES.OUR_END }
			);
			return this._errorRender('2C2P configuration error');
		}

		const currencyCode = CURRENCY_NUMERIC[(order.curr_code || '').toUpperCase()];
		if (!currencyCode) {
			await this._persistCreateOrderFailure(
				order,
				'UNSUPPORTED_CURRENCY',
				`Unsupported 2C2P currency: ${order.curr_code}`,
				{ source: FAILURE_SOURCES.OUR_END }
			);
			return this._errorRender('2C2P configuration error');
		}

		try {
			// Step 1 — obtain a paymentToken for this invoice.
			const tokenPayloadObj = {
				merchantID: MERCHANT_ID,
				invoiceNo: order.trans_id,
				description: order.ord_title || order.desc || order.trans_id,
				amount: Number(order.amount),
				currencyCode,
			};
			const tokenReq = jwt.sign(tokenPayloadObj, SECRET_KEY, { algorithm: 'HS256' });

			const tokenResp = await axios.post(
				`${baseUrl}/payment/4.3/paymentToken`,
				{ payload: tokenReq },
				{
					headers: { 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.twoc2p, type: Type.seamless, steps: Steps.createOrder },
				}
			);

			const tokenRespPayload = tokenResp.data?.payload;
			if (!tokenRespPayload) {
				await this._persistCreateOrderFailure(
					order,
					'NO_RESPONSE_PAYLOAD',
					'No payload in 2C2P paymentToken response',
					{ source: FAILURE_SOURCES.ACQUIRER }
				);
				return this._errorRender('Payment processing error');
			}

			const decodedToken = jwt.verify(tokenRespPayload, SECRET_KEY);
			const paymentToken = decodedToken.paymentToken;
			if (String(decodedToken.respCode) !== '0000' || !paymentToken) {
				await this._persistCreateOrderFailure(
					order,
					decodedToken.respCode || 'TOKEN_FAILED',
					decodedToken.respDesc || '2C2P payment token creation failed',
					{ source: FAILURE_SOURCES.ACQUIRER }
				);
				return this._errorRender('Payment processing error');
			}

			await Order.updateOne({ _id: order._id }, { temp_order_id: paymentToken });

			// Step 2 — JWE-encrypt the card. Fail closed on ANY error: a raw PAN must
			// never be transmitted to the do-payment endpoint.
			const cardDetails = order.payment_method_details.card_details;
			let encCardData;
			try {
				encCardData = await this._encryptCard(cardDetails, PUBLIC_KEY_PEM);
			} catch (_encErr) {
				// Deliberately do NOT log the error object — it may embed card material.
				await this._persistCreateOrderFailure(order, 'CARD_ENCRYPTION_FAILED', 'Failed to encrypt card data for 2C2P', {
					source: FAILURE_SOURCES.OUR_END,
					step: FAILURE_STEPS.AUTHORIZATION,
				});
				return this._errorRender('Payment processing error');
			}

			// Step 3 — submit the encrypted card server-to-server.
			const cardHolderName =
				cardDetails.card_holder_name || `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim();
			const paymentReq = jwt.sign(
				{
					paymentToken,
					payment: {
						code: { channelCode: 'CC' },
						data: { name: cardHolderName, encCardData },
					},
				},
				SECRET_KEY,
				{ algorithm: 'HS256' }
			);

			const paymentResp = await axios.post(
				`${baseUrl}/payment/4.3/payment`,
				{ payload: paymentReq },
				{
					headers: { 'Content-Type': 'application/json' },
					metadata: {
						reqId,
						order,
						name: AcqName.twoc2p,
						type: Type.seamless,
						steps: Steps.processTransaction,
					},
				}
			);

			const paymentRespPayload = paymentResp.data?.payload;
			if (!paymentRespPayload) {
				await this._persistCreateOrderFailure(order, 'NO_RESPONSE_PAYLOAD', 'No payload in 2C2P payment response', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._errorRender('Payment processing error');
			}

			const decoded = jwt.verify(paymentRespPayload, SECRET_KEY);
			const respCode = decoded.respCode != null ? String(decoded.respCode) : '';
			const redirectUrl = decoded.webPaymentUrl || decoded.redirectUrl || decoded.data || '';

			// 3DS / additional authentication required -> redirect the customer.
			if (respCode === '0000' && redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			// Frictionless success -> hand control back to our response handler to
			// reconcile the final status via statusCheck.
			if (respCode === '0000') {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline — persist acquirer-wise failure classification.
			const failureInput = classifyTwoc2pFailure(decoded);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: {
								respCode: decoded.respCode ?? null,
								status: decoded.status ?? null,
								respDesc: decoded.respDesc ?? null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist 2C2P createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: failureInput.message },
			};
		} catch (e) {
			const apiError = e.response?.data?.message || e.message || '2C2P transaction creation failed';
			console.error('Error in createOrder 2c2p_seamless', apiError);
			await this._persistCreateOrderFailure(order, e.response?.data?.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				step: FAILURE_STEPS.AUTHORIZATION,
			});
			return this._errorRender('Payment processing error');
		}
	}

	/**
	 * Reuses the 2C2P non-seamless /payment/4.3/paymentInquiry to reconcile the
	 * final status after the 3DS return.
	 */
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
					metadata: { reqId, order, name: AcqName.twoc2p, type: Type.seamless, steps: Steps.statusCheck },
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
			const isSuccess = String(decoded.respCode) === '0000' && TWOC2P_SUCCESS_STATUSES.includes(status);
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
	 * Verifies a 2C2P backend webhook. 2C2P POSTs `{ payload: <JWT> }`; the JWT is
	 * verified with the merchant SECRET_KEY. The dispatcher calls
	 * `webhook(webhookData)` with a single argument, so the SECRET_KEY is read
	 * from `webhookData.credential.SECRET_KEY` (or `webhookData.SECRET_KEY`). When
	 * no secret is available we FAIL CLOSED (verified:false, OUR_END) rather than
	 * trust an unverified payload.
	 */
	async webhook(webhookData) {
		try {
			const data = webhookData || {};
			const body = data.body || data;
			const payload = body.payload || data.payload;
			const secretKey = data.credential?.SECRET_KEY || data.SECRET_KEY || body.SECRET_KEY;

			if (!payload) {
				return { success: false, verified: false, message: 'No 2C2P webhook payload received' };
			}

			if (!secretKey) {
				return {
					success: false,
					verified: false,
					data: {
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'WEBHOOK_NO_SECRET',
							message: 'No 2C2P secret available to verify webhook signature',
							step: FAILURE_STEPS.PAYMENT_RESPONSE,
						}),
					},
				};
			}

			let decoded;
			try {
				decoded = jwt.verify(payload, secretKey);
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
					},
				};
			}

			const status = String(decoded.status || '').toUpperCase();
			const isSuccess = String(decoded.respCode) === '0000' && TWOC2P_SUCCESS_STATUSES.includes(status);

			return {
				success: isSuccess,
				verified: true,
				data: {
					status_code: decoded.status || decoded.respCode,
					payment_ref: decoded.invoiceNo,
					payment_id: decoded.tranRef,
					raw_response: decoded,
					...(!isSuccess && (TWOC2P_FAILURE_STATUSES.includes(status) || String(decoded.respCode) !== '0000')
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

	/**
	 * JWE-encrypts the card details with the 2C2P public certificate.
	 *
	 * GO-LIVE CRITICAL: the exact JWE scheme, certificate format, encrypted-field
	 * name and card-blob shape MUST be verified against the merchant's 2C2P
	 * encryption spec (my2c2p.js). This implementation assumes 2C2P's my2c2p lib
	 * bundles the card into a SINGLE compact JWE (RSA-OAEP-256 key wrap +
	 * A256GCM content encryption) over a JSON blob `{ cardnumber, month, year,
	 * cvv }`. If the merchant expects separate encrypted fields, a different
	 * `enc`/`alg`, or a different blob shape, adjust here accordingly.
	 *
	 * NEVER logs card material. Throws on any failure so the caller fails closed.
	 * @param {{ card_number: string, exp_date: string, card_cvv: string }} cardDetails
	 * @param {string} publicKeyPem - 2C2P card-encryption public certificate (PEM)
	 * @returns {Promise<string>} Compact JWE string.
	 */
	async _encryptCard(cardDetails, publicKeyPem) {
		const { exp_month, exp_year } = parseExpiry(cardDetails.exp_date);
		const cardBlob = {
			cardnumber: cardDetails.card_number,
			month: String(exp_month).padStart(2, '0'),
			year: String(exp_year),
			cvv: cardDetails.card_cvv,
		};

		const key = await jose.JWK.asKey(publicKeyPem, 'pem');
		const jwe = await jose.JWE.createEncrypt(
			{ format: 'compact', contentAlg: 'A256GCM', fields: { alg: 'RSA-OAEP-256', enc: 'A256GCM' } },
			key
		)
			.update(Buffer.from(JSON.stringify(cardBlob), 'utf8'))
			.final();

		return jwe;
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
			console.error('Failed to persist 2C2P createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { Twoc2pSeamlessClient };
