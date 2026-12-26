const jwt = require('jsonwebtoken');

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

// BaoKim (Vietnam) hosted-checkout non-seamless client.
//
// Flow: createOrder signs the order payload as a JWT (HS256, keyed by the
// merchant SECRET_KEY) and POSTs it to BaoKim's order endpoint; the customer is
// redirected to the returned payment URL. BaoKim redirects back to our response
// URL and additionally notifies via webhook. statusCheck fetches the order
// detail with a signed request.
//
// TODO(go-live) — public BaoKim docs are THIN; ALL of the following are
// UNVERIFIED and must be confirmed against the merchant onboarding pack /
// BaoKim integration team before enabling live traffic:
// - BASE_URL: sandbox `https://sandbox.baokim.vn`, prod `https://api.baokim.vn`
//   (default below is prod; set credential.BASE_URL explicitly per env).
// - Credential names: API_KEY / SECRET_KEY / MERCHANT_ID (and optional BPM_ID).
// - JWT signing: HS256 with claims { iss, jti, api_key, ...form } — algorithm,
//   claim set, and whether BaoKim requires `exp`/`iat` are UNVERIFIED.
// - JWT placement: we send BOTH `?jwt=` query param AND `Authorization: Bearer`
//   header because docs are ambiguous — confirm which BaoKim expects (query
//   param also means the signed token appears in request-URL logs).
// - createOrder endpoint `/payment/order/version2` (alt: `/api/v4/order/send`),
//   request params, and response shape `{ code: 0, data: { payment_url|
//   redirect_url, order_id } }` are UNVERIFIED (critical).
// - statusCheck endpoint `/payment/order/detail` + its query params and the
//   order `stat` state strings (success / cancel tables below) are UNVERIFIED.
// - Refund endpoint `/payment/order/refund` is UNVERIFIED — BaoKim may not
//   expose merchant-API refunds at all; verify before enabling automated refunds.
// - Amounts are VND (zero-decimal): total_amount is sent as an integer via
//   Math.round(order.amount) — confirm order.amount arrives in whole VND.
// - Webhook signing: we verify a JWT in `jwt`/`sign`/`access_token` fields or
//   the Authorization header; the actual signing mechanism is UNVERIFIED.
// Seamless (SL) mode is not applicable for BaoKim — redirect only.

const DEFAULT_BASE_URL = 'https://api.baokim.vn';

// TODO(go-live): UNVERIFIED BaoKim order `stat` values — confirm the real
// state table. 'c'/'completed'/'paid'/'success' assumed terminal-success;
// 'd'/'canceled'/'cancelled'/'user_cancel' assumed customer cancellation.
const BAOKIM_SUCCESS_STATES = ['c', 'completed', 'paid', 'success'];
const BAOKIM_CANCEL_STATES = ['d', 'canceled', 'cancelled', 'user_cancel'];
const BAOKIM_FAILURE_STATES = ['f', 'failed', 'fail', 'expired', 'e'];

/**
 * Builds the partial failure input for a failed BaoKim payload (createOrder
 * error response, order-detail state, or webhook data). BaoKim `code === 0`
 * means success, so this is only called for non-zero codes / non-success
 * states. Customer cancellation states map to USER; everything else is an
 * ACQUIRER failure carrying BaoKim's proprietary code + message (BaoKim codes
 * are not ISO 8583, so an explicit message is always passed).
 * @param {object} payload - BaoKim response/webhook payload
 * @param {string} step - FAILURE_STEPS value for where the failure surfaced
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyBaokimFailure(payload = {}, step = FAILURE_STEPS.AUTHORIZATION) {
	const data = payload.data || payload;
	const stat = String(data.stat || data.status || '').toLowerCase();
	const hasErrorCode = payload.code != null && Number(payload.code) !== 0;
	let code = null;
	if (hasErrorCode) {
		code = payload.code;
	} else if (stat) {
		code = stat;
	}
	const message = payload.message || data.message || data.stat_description || null;
	const isUserCancel = BAOKIM_CANCEL_STATES.includes(stat);
	let fallbackMessage = `BaoKim payment failed (${code || 'FAILED'})`;
	if (isUserCancel) {
		fallbackMessage = 'Payment cancelled by customer on BaoKim page';
	}
	return {
		source: isUserCancel ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: message || fallbackMessage,
		step,
	};
}

class BaokimNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.baokim, Type.nonseamless);
	}

	/**
	 * Creates a BaoKim order via the JWT-signed order endpoint and redirects the
	 * customer to the returned payment URL.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY, SECRET_KEY, MERCHANT_ID } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_KEY || !SECRET_KEY || !MERCHANT_ID) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required BaoKim credentials');
			return this._createErrorResponse('BaoKim configuration error');
		}

		const form = {
			mrc_order_id: order.trans_id,
			// VND is zero-decimal — BaoKim expects an integer amount (UNVERIFIED).
			total_amount: Math.round(Number(order.amount)),
			description: order.desc || order.ord_title || order.trans_id,
			url_success: `${appUrl}/core/payment/response/${order._id}`,
			url_detail: `${appUrl}/core/payment/response/${order._id}`,
			merchant_id: MERCHANT_ID,
			webhooks: `${appUrl}/core/acquirer_webhook/baokim`,
			lang: 'vi',
		};
		if (credential.BPM_ID) {
			form.bpm_id = credential.BPM_ID;
		}

		try {
			const token = this._buildJwt(credential, form);
			// TODO(go-live): jwt sent as BOTH query param and Authorization header
			// — confirm BaoKim's expected placement and drop the other.
			const response = await axios.post(`${baseUrl}/payment/order/version2?jwt=${token}`, form, {
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.baokim, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const data = resp.data || {};
			const redirectUrl = data.redirect_url || data.payment_url;

			if (Number(resp.code) === 0 && redirectUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: data.order_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: redirectUrl,
						form_fields: { order_id: data.order_id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.baokim}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but did not create an order (non-zero code or no
			// payment URL) — classify as an acquirer-side create-order failure.
			const failureInput = classifyBaokimFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			await this._persistCreateOrderFailure(order, failureInput.code || 'CREATE_ORDER_FAILED', failureInput.message, {
				source: failureInput.source,
				raw: {
					code: resp.code != null ? resp.code : null,
					message: resp.message || null,
				},
			});
			return {
				success: false,
				...toStatusFailureFields(failureInput),
				render_type: viewTypes.RENDER,
				render_data: { view_name: 'error', action_url: '', form_fields: {}, errormsg: 'Payment processing error' },
			};
		} catch (e) {
			const errBody = e.response?.data;
			const hasAcquirerError = !!(errBody && (errBody.code != null || errBody.message));
			const apiError = errBody?.message || e.message || 'BaoKim order creation failed';
			console.error('Error in createOrder baokim_nonseamless', apiError);
			const failureInput = {
				source: hasAcquirerError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: (hasAcquirerError && errBody.code != null && String(errBody.code)) || 'CREATE_ORDER_EXCEPTION',
				message: apiError,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			await this._persistCreateOrderFailure(order, failureInput.code, failureInput.message, {
				source: failureInput.source,
			});
			return {
				success: false,
				...toStatusFailureFields(failureInput),
				render_type: viewTypes.RENDER,
				render_data: { view_name: 'error', action_url: '', form_fields: {}, errormsg: 'Payment processing error' },
			};
		}
	}

	/**
	 * Fetches the BaoKim order detail with a signed request and maps the order
	 * state to success / user-cancel / acquirer-failure.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const mrcOrderId = order.trans_id;
			const bkOrderId = order.temp_order_id;

			if (!mrcOrderId && !bkOrderId) {
				return this._statusFailure('FAILED', 'No payment reference available', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No BaoKim order reference available for status check',
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			const form = { mrc_order_id: mrcOrderId };
			if (bkOrderId) {
				form.id = bkOrderId;
			}
			const token = this._buildJwt(credential, form);
			// TODO(go-live): order-detail endpoint + query params UNVERIFIED.
			const query = new URLSearchParams({ ...form, jwt: token }).toString();
			const response = await axios.get(`${baseUrl}/payment/order/detail?${query}`, {
				headers: { Authorization: `Bearer ${token}` },
				metadata: { reqId, order, name: AcqName.baokim, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			const data = resp.data || {};
			const stat = String(data.stat || data.status || '').toLowerCase();
			const isSuccess = Number(resp.code) === 0 && BAOKIM_SUCCESS_STATES.includes(stat);

			let failureDetails = {};
			if (!isSuccess) {
				const isTerminalFailure =
					BAOKIM_FAILURE_STATES.includes(stat) || BAOKIM_CANCEL_STATES.includes(stat) || Number(resp.code) !== 0;
				if (isTerminalFailure) {
					failureDetails = toStatusFailureFields(classifyBaokimFailure(resp, FAILURE_STEPS.AUTHORIZATION));
				}
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: stat || String(resp.code),
					payment_ref: data.mrc_order_id || mrcOrderId,
					payment_id: data.order_id || data.id || bkOrderId || '',
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('BaoKim statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'BaoKim status check failed',
				step: FAILURE_STEPS.STATUS_CHECK,
			});
		}
	}

	/**
	 * Attempts a JWT-signed refund.
	 * TODO(go-live): the `/payment/order/refund` endpoint is UNVERIFIED — BaoKim
	 * may not support merchant-API refunds; if not, this should return
	 * REFUND_NOT_SUPPORTED without calling out.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { API_KEY, SECRET_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			if (!API_KEY || !SECRET_KEY) {
				return {
					success: false,
					status_code: 'REFUND_NOT_SUPPORTED',
					message: 'Missing BaoKim credentials for refund',
				};
			}

			const amount = convertRefundAmount(refundAmount, AcqName.baokim, Type.nonseamless);
			const form = {
				mrc_order_id: order.trans_id,
				id: order.temp_order_id,
				// VND integer amount (UNVERIFIED).
				amount: Math.round(Number(amount)),
				description: `Refund for order ${order.merchant_order_token || order.trans_id}`,
			};
			const token = this._buildJwt(credential, form);
			const response = await axios.post(`${baseUrl}/payment/order/refund?jwt=${token}`, form, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.baokim, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const refunded = Number(resp.code) === 0;
			return {
				success: refunded,
				status_code: refunded ? 'REFUND_INITIATED' : 'REFUND_FAILED',
				payment_ref: order.trans_id,
				payment_id: order.temp_order_id || '',
				message: refunded ? 'Refund initiated' : resp.message || 'BaoKim refund failed',
				raw_response: resp,
			};
		} catch (error) {
			console.error('BaoKim refund error:', error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	/**
	 * Verifies a BaoKim webhook. BaoKim signs webhooks with a JWT keyed by the
	 * merchant SECRET_KEY (UNVERIFIED — token field/placement assumed to be
	 * `jwt` / `sign` / `access_token` on the payload).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { SECRET_KEY } = credential || {};
			const data = webhookData || {};
			if (!SECRET_KEY) {
				return { success: false, message: 'Missing BaoKim SECRET_KEY for webhook verification' };
			}

			const token = data.jwt || data.sign || data.access_token || '';
			let verified = false;
			if (token) {
				try {
					jwt.verify(String(token), SECRET_KEY, { algorithms: ['HS256'] });
					verified = true;
				} catch (_verifyErr) {
					console.error('BaoKim webhook JWT verification failed');
					verified = false;
				}
			}

			const orderData = data.order || data;
			const stat = String(orderData.stat || orderData.status || '').toLowerCase();
			let failureDetails = {};
			if (verified && !BAOKIM_SUCCESS_STATES.includes(stat)) {
				failureDetails = toStatusFailureFields(classifyBaokimFailure(data, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: verified,
				verified,
				data: {
					status_code: stat,
					payment_ref: orderData.mrc_order_id || '',
					payment_id: orderData.order_id || orderData.id || '',
					raw_response: data,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('BaoKim webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Signs a BaoKim request payload as an HS256 JWT keyed by SECRET_KEY.
	 * Claim shape per BaoKim's JWT auth convention (UNVERIFIED).
	 */
	_buildJwt(credential, form = {}) {
		return jwt.sign(
			{
				iss: credential.API_KEY,
				jti: `${credential.API_KEY}-${Date.now()}`,
				api_key: credential.API_KEY,
				...form,
			},
			credential.SECRET_KEY,
			{ algorithm: 'HS256' }
		);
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
						raw: overrides.raw,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist BaoKim createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { BaokimNonSeamlessClient };
