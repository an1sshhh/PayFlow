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

// Cellulant (Tingg) hosted-checkout non-seamless client — Kenya / pan-Africa.
//
// Flow (Express Checkout): authenticate via OAuth client_credentials
// (`/v1/oauth/token` → Bearer token) → POST an express charge → redirect the
// customer to the returned Tingg hosted checkout URL. Tingg redirects back to
// our response URL and posts a payment webhook; statusCheck queries by
// merchantTransactionID.
//
// TODO(go-live) — CRITICAL, public Tingg docs are thin; every item below was
// built from public API knowledge, NOT a live merchant spec:
// - BASE_URL: prod `https://api.tingg.africa`, sandbox
//   `https://api-approval.tingg.africa` (older stacks use
//   `https://developer.tingg.africa`) — confirm against the onboarding pack.
// - Charge endpoint `/v1/checkout/express/charge` and query endpoint
//   `/v1/checkout/express/query` are UNVERIFIED; some Tingg stacks use
//   `/checkout/v2/express` or an AES/RSA-encrypted `payload` + IV query-string
//   scheme instead of OAuth + JSON. Confirm the exact endpoint AND the
//   auth/encryption scheme before enabling live traffic.
// - Status vocabulary UNVERIFIED: numeric requestStatusCode map below
//   (178 = paid, 176 = partial, 129/180 = failed/expired) is from older
//   public docs; confirm the terminal codes/strings.
// - Credential field names CLIENT_ID / CLIENT_SECRET / SERVICE_CODE assumed.
// - Amounts are MAJOR units (e.g. KES 100.00 → 100). `convertRefundAmount`
//   has no CELLULANT_NSL entry (falls through to the default branch) — verify
//   the refund unit conversion in `shared/utils/common.js` at go-live.
// - Refund endpoint `/v1/checkout/refund` is UNVERIFIED — Tingg refunds may be
//   portal-only; disable automated refunds if no API exists.
// - No webhook signature scheme is publicly documented — webhook is accepted
//   unauthenticated (matches repo convention of verifying upstream); confirm
//   whether Tingg signs callbacks and add verification if so.

const DEFAULT_BASE_URL = 'https://api.tingg.africa';

// Tingg request status codes (UNVERIFIED — see go-live header).
const TINGG_SUCCESS_CODES = [178];
const TINGG_FAILURE_CODES = [129, 180];

/**
 * Normalises a Tingg charge/query/webhook payload to 'success' | 'failed' |
 * 'pending'. Supports both the numeric `requestStatusCode` vocabulary and
 * plain status strings.
 * @param {object} payload - Tingg results payload
 * @returns {'success'|'failed'|'pending'}
 */
function normalizeTinggStatus(payload = {}) {
	const code = payload.requestStatusCode != null ? Number(payload.requestStatusCode) : null;
	const text = String(payload.status || payload.paymentStatus || payload.requestStatusDescription || '').toLowerCase();
	if (TINGG_SUCCESS_CODES.includes(code) || text.includes('success') || text === 'paid') {
		return 'success';
	}
	if (TINGG_FAILURE_CODES.includes(code) || /fail|cancel|expire|reject|decline/.test(text)) {
		return 'failed';
	}
	return 'pending';
}

/**
 * Builds the partial failure input for a failed Tingg payment. Customer
 * cancellation/abandonment on the hosted page maps to USER; auth/validation
 * errors on our request (bad token, invalid service code, missing fields) map
 * to OUR_END; everything else is an acquirer-side decline.
 * @param {object} payload - Tingg results/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyCellulantFailure(payload = {}) {
	let code = null;
	if (payload.requestStatusCode != null) {
		code = String(payload.requestStatusCode);
	} else if (payload.statusCode != null) {
		code = String(payload.statusCode);
	}
	const message =
		payload.statusDescription || payload.requestStatusDescription || payload.message || 'Payment failed at Cellulant';
	const text = String(message + ' ' + (payload.status || '')).toLowerCase();
	let source = FAILURE_SOURCES.ACQUIRER;
	let finalMessage = message;
	if (/cancel|abandon/.test(text)) {
		source = FAILURE_SOURCES.USER;
		finalMessage = 'Payment cancelled by customer on Tingg page';
	} else if (/invalid|unauthori[sz]ed|authenticat|token|validation|missing/.test(text)) {
		source = FAILURE_SOURCES.OUR_END;
	}
	return {
		source,
		code,
		message: finalMessage,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

/**
 * Formats a Date as `YYYY-MM-DD HH:mm:ss` — the dueDate format used by the
 * Tingg checkout API (TODO(go-live): confirm format/timezone).
 * @param {Date} date - Date to format
 * @returns {string}
 */
function formatTinggDueDate(date) {
	const pad = (n) => String(n).padStart(2, '0');
	return (
		`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
		`${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
	);
}

class CellulantNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.cellulant, Type.nonseamless);
	}

	/**
	 * Authenticates with Tingg via OAuth client_credentials and returns a
	 * Bearer access token. `step` is the calling pipeline step, used only for
	 * axios logging metadata.
	 */
	async generateToken(reqId, order, credential, step) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const response = await axios.post(
			`${baseUrl}/v1/oauth/token`,
			{
				grant_type: 'client_credentials',
				client_id: credential.CLIENT_ID,
				client_secret: credential.CLIENT_SECRET,
			},
			{
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.cellulant, type: Type.nonseamless, steps: step },
			}
		);
		return response.data?.access_token || response.data?.token;
	}

	/**
	 * Creates a Tingg express-checkout charge and redirects the customer to
	 * the hosted checkout URL. Amounts are MAJOR units.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { CLIENT_ID, CLIENT_SECRET, SERVICE_CODE } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!CLIENT_ID || !CLIENT_SECRET || !SERVICE_CODE) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Cellulant credentials');
			return this._createErrorResponse('Cellulant configuration error');
		}

		try {
			const token = await this.generateToken(reqId, order, credential, Steps.createOrder);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Cellulant authentication failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._createErrorResponse('Payment processing error');
			}

			const payload = {
				merchantTransactionID: order.trans_id,
				requestAmount: Number(order.amount),
				currencyCode: (order.curr_code || 'KES').toUpperCase(),
				accountNumber: order.customer_mobile || order.trans_id,
				serviceCode: SERVICE_CODE,
				dueDate: formatTinggDueDate(new Date(Date.now() + 24 * 60 * 60 * 1000)),
				requestDescription: order.desc || order.ord_title || order.trans_id,
				countryCode: credential.COUNTRY_CODE || 'KE',
				customerFirstName: order.customer_first_name || '',
				customerLastName: order.customer_last_name || '',
				customerEmail: order.customer_email || '',
				MSISDN: order.customer_mobile || '',
				successRedirectUrl: `${appUrl}/core/payment/response/${order._id}`,
				failRedirectUrl: `${appUrl}/core/payment/response/${order._id}`,
				paymentWebhookUrl: `${appUrl}/core/acquirer_webhook/cellulant`,
			};

			// TODO(go-live): endpoint UNVERIFIED — may be `/checkout/v2/express`
			// or an encrypted-payload query-string flow (see header).
			const response = await axios.post(`${baseUrl}/v1/checkout/express/charge`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.cellulant, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const results = resp.results || resp.data || resp;
			const checkoutRequestID = results.checkoutRequestID || results.checkout_request_id || '';
			const redirectUrl = results.checkoutUrl || results.checkout_url || results.redirectUrl || resp.checkoutUrl;

			if (redirectUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: checkoutRequestID || order.trans_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: redirectUrl,
						form_fields: { checkout_request_id: checkoutRequestID || order.trans_id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.cellulant}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but returned no hosted-checkout URL.
			const message =
				results.statusDescription || resp.statusDescription || resp.message || 'Cellulant charge creation failed';
			let failCode = 'CREATE_CHARGE_FAILED';
			if (results.statusCode != null) {
				failCode = String(results.statusCode);
			} else if (resp.statusCode != null) {
				failCode = String(resp.statusCode);
			}
			await this._persistCreateOrderFailure(order, failCode, message, { source: FAILURE_SOURCES.ACQUIRER });
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError =
				errBody?.statusDescription || errBody?.message || e.message || 'Cellulant transaction creation failed';
			console.error('Error in createOrder cellulant_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, errBody?.statusCode || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Queries the Tingg charge by merchantTransactionID and normalises the
	 * result to success/failed/pending.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const merchantTransactionID = order.trans_id || order.temp_order_id;
			if (!merchantTransactionID) {
				return this._statusFailure('FAILED', 'No payment reference available', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Cellulant transaction reference available',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const token = await this.generateToken(reqId, order, credential, Steps.statusCheck);
			// TODO(go-live): query endpoint + request shape UNVERIFIED.
			const response = await axios.post(
				`${baseUrl}/v1/checkout/express/query`,
				{ merchantTransactionID, serviceCode: credential.SERVICE_CODE },
				{
					headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.cellulant, type: Type.nonseamless, steps: Steps.statusCheck },
				}
			);

			const resp = response.data || {};
			const results = resp.results || resp.data || resp;
			const payments = Array.isArray(results.payments) ? results.payments : [];
			const paymentId = payments[0]?.CPGTransactionID || results.receiptNumber || results.checkoutRequestID || '';

			if (paymentId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: paymentId });
			}

			const status = normalizeTinggStatus(results);
			let failureDetails = {};
			if (status === 'failed') {
				failureDetails = toStatusFailureFields(classifyCellulantFailure(results));
			}

			return {
				success: status === 'success',
				data: {
					status: true,
					status_code: status,
					payment_ref: results.merchantTransactionID || merchantTransactionID,
					payment_id: paymentId,
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Cellulant statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Cellulant status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Best-effort refund via the Tingg checkout refund API.
	 * TODO(go-live): the refund endpoint is UNVERIFIED and Tingg refunds may be
	 * portal-only — confirm before enabling automated refunds. Also verify the
	 * refund amount units (`convertRefundAmount` has no CELLULANT_NSL entry, so
	 * the amount passes through the default branch unchanged; Tingg expects
	 * MAJOR units).
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, order, credential, Steps.refundOrder);
			if (!token) {
				return { success: false, status_code: 'REFUND_AUTH_FAILED', message: 'Cellulant authentication failed' };
			}

			const payload = {
				merchantTransactionID: order.trans_id,
				checkoutRequestID: order.temp_order_id || '',
				serviceCode: credential.SERVICE_CODE,
				refundAmount: convertRefundAmount(refundAmount, AcqName.cellulant, Type.nonseamless),
				currencyCode: (order.curr_code || 'KES').toUpperCase(),
			};

			const response = await axios.post(`${baseUrl}/v1/checkout/refund`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.cellulant, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const results = resp.results || resp;
			const accepted = normalizeTinggStatus(results) === 'success' || Number(results.statusCode) === 200;
			let message = 'Refund initiated';
			if (!accepted) {
				message = results.statusDescription || resp.message || 'Refund failed';
			}
			return {
				success: accepted,
				status_code: accepted ? 'REFUND_INITIATED' : 'REFUND_FAILED',
				message,
				data: resp,
			};
		} catch (error) {
			console.error('Cellulant refund error:', error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	/**
	 * Handles the Tingg payment webhook. No signature scheme is publicly
	 * documented (see go-live header) — the payload is classified as-is.
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const data = webhookData || {};
			const status = normalizeTinggStatus(data);
			let failureDetails = {};
			if (status === 'failed') {
				failureDetails = toStatusFailureFields({
					...classifyCellulantFailure(data),
					step: FAILURE_STEPS.WEBHOOK,
				});
			}

			return {
				success: status === 'success',
				verified: true,
				data: {
					status_code: status,
					payment_ref: data.merchantTransactionID || data.checkoutRequestID,
					payment_id: data.receiptNumber || data.beepTransactionID || data.CPGTransactionID || '',
					raw_response: data,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Cellulant webhook error:', error.message);
			return { success: false, message: error.message };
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
			console.error('Failed to persist Cellulant createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { CellulantNonSeamlessClient };
