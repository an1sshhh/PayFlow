// src/modules/payment/acquirers/unlimit/seamless/index.js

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

// Unlimit (ex-Cardpay) server-to-server (seamless) card client.
//
// Flow: authenticate (OAuth password grant, terminal_code + password ->
// Bearer access_token) -> create a payment with the raw card collected on the
// PayFlow host page (`card_account.card`). Unlimit returns a `redirect_url` when
// 3DS is required (PayFlow drives the redirect); COMPLETED / AUTHORIZED hand
// control back to our own response handler. statusCheck re-reads the payment;
// refund posts against the payment id; callbacks are signed with a SHA-512
// digest of `rawBody + callback secret`.
//
// TODO(go-live): confirm against the merchant's Unlimit account:
//   - BASE_URL: prod `https://gateway.unlimit.com`, sandbox
//     `https://sandbox.cardpay.com`.
//   - Credential names: TERMINAL_CODE, PASSWORD, CALLBACK_SECRET.
//   - OAuth token flow: POST `/api/auth/token` x-www-form-urlencoded
//     `grant_type=password&terminal_code=...&password=...` -> `access_token`.
//   - Request envelope: `request: { id, time }` + `merchant_order: { id,
//     description }` on every mutating call; `request.id` uniqueness rules.
//   - `payment_data.amount` units: MAJOR units (decimal) assumed.
//   - Card block: `card_account.card { pan, holder, expiration: 'MM/YYYY',
//     security_code }` — expiration is MM/YYYY (converted from our MM/YY).
//   - Status meanings: COMPLETED / AUTHORIZED = success; DECLINED / CANCELLED
//     / TERMINATED / VOIDED = failure; 3DS signalled by a `redirect_url` in
//     the create response.
//   - Refund body: `payment_data: { id }` + `refund_data: { amount }` assumed;
//     UNLIMIT is not registered in `convertRefundAmount` maps, so the default
//     conversion applies — verify refund amount units at go-live.
//   - Callback signature header (`signature`) and digest algorithm
//     (SHA-512 of rawBody + callback secret) assumed.

const DEFAULT_BASE_URL = 'https://gateway.unlimit.com';

// Unlimit payment statuses (seamless / S2S card).
const UNLIMIT_SUCCESS_STATUSES = ['COMPLETED', 'AUTHORIZED'];
const UNLIMIT_FAILURE_STATUSES = ['DECLINED', 'CANCELLED', 'TERMINATED', 'VOIDED'];

/** Convert "MM/YY" or "MM/YYYY" into Unlimit's "MM/YYYY" expiration format. */
function toUnlimitExpiration(expDate) {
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
	return `${String(parseInt(month, 10)).padStart(2, '0')}/${year}`;
}

/**
 * Classifies a non-success Unlimit `payment_data` block (mirrors the NSL
 * client). Unlimit surfaces decline detail as `decline_code` /
 * `decline_reason` (proprietary, not ISO 8583), so an explicit message is
 * always passed. CANCELLED maps to USER; declines default to ACQUIRER; step is
 * '3DS' when the decline text is authentication-related.
 * @param {object} paymentData - Unlimit payment_data ({ status, decline_code, decline_reason })
 * @param {string} defaultStep - Step to record when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyUnlimitFailure(paymentData = {}, defaultStep) {
	const status = String(paymentData.status || '').toUpperCase();
	const code = paymentData.decline_code || status || null;
	const declineText = paymentData.decline_reason || paymentData.note || null;
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(String(declineText || ''));
	let source = FAILURE_SOURCES.ACQUIRER;
	let message = declineText;
	if (status === 'CANCELLED') {
		source = FAILURE_SOURCES.USER;
		message = declineText || 'Payment cancelled by customer';
	} else if (!message) {
		message = `Unlimit payment failed (${status || 'FAILED'})`;
	}
	let step = defaultStep || FAILURE_STEPS.AUTHORIZATION;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	}
	return { source, code, message, step };
}

class UnlimitSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.unlimit, Type.seamless);
	}

	/**
	 * Create an Unlimit payment server-to-server (seamless). Card data is
	 * collected on the PayFlow host page and sent to Unlimit directly; PayFlow
	 * drives the 3DS redirect. Only CARD is supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const pt = order.payment_method_details?.type;
		if (pt !== 'CARD') {
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: `Unlimit seamless supports CARD only, got ${pt}` },
			};
		}

		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		if (!credential.TERMINAL_CODE || !credential.PASSWORD) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Unlimit credentials');
			return this._renderError('Unlimit configuration error');
		}

		try {
			let token = null;
			try {
				token = await this.generateToken(reqId, order, credential);
			} catch (tokenErr) {
				console.error(
					'UnlimitSeamlessClient token error:',
					tokenErr.response?.data?.error_description || tokenErr.response?.data?.message || tokenErr.message
				);
			}
			if (!token) {
				// OAuth/token failures are our configuration problem (OUR_END).
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Unlimit authentication failed');
				return this._renderError('Payment processing error');
			}

			const cd = order.payment_method_details.card_details;
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const holder =
				cd.card_holder_name || `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim();
			const payload = {
				request: this._requestEnvelope(order, 'create'),
				merchant_order: { id: order.trans_id, description: order.desc || order.ord_title || order.trans_id },
				payment_method: 'BANKCARD',
				payment_data: { amount: Number(order.amount), currency: (order.curr_code || '').toUpperCase() },
				card_account: {
					card: {
						pan: cd.card_number,
						holder,
						expiration: toUnlimitExpiration(cd.exp_date),
						security_code: cd.card_cvv,
					},
				},
				customer: order.customer_email ? { email: order.customer_email, phone: order.customer_mobile } : undefined,
				return_urls: { success_url: responseUrl, decline_url: responseUrl, cancel_url: responseUrl },
			};

			const response = await axios.post(`${baseUrl}/api/payments`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.unlimit, type: Type.seamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const paymentData = resp.payment_data || {};
			const paymentId = paymentData.id || resp.id || null;
			if (paymentId) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: paymentId });
			}

			// 3DS / additional authentication required -> redirect the customer.
			if (resp.redirect_url) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: resp.redirect_url,
				};
			}

			// Success / authorized -> hand control back to our own response handler.
			const status = String(paymentData.status || '').toUpperCase();
			if (UNLIMIT_SUCCESS_STATUSES.includes(status)) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: responseUrl,
				};
			}

			// Synchronous decline / failure — persist acquirer-wise classification
			// (additive; the status flow is unchanged).
			const failureInput = classifyUnlimitFailure(paymentData, FAILURE_STEPS.CREATE_ORDER);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								id: paymentId,
								status: paymentData.status || null,
								decline_code: paymentData.decline_code || null,
								decline_reason: paymentData.decline_reason || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Unlimit createOrder failure_reason to DB:', _dbErr.message);
			}
			return this._renderError(`Unlimit payment failed (status: ${status || 'UNKNOWN'})`);
		} catch (e) {
			const apiError = e.response?.data?.message || e.message || 'Unlimit transaction creation failed';
			console.error('UnlimitSeamlessClient createOrder error:', apiError);
			await this._persistCreateOrderFailure(order, e.response?.data?.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._renderError('Payment processing error');
		}
	}

	/** Query an Unlimit payment's status. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, order, credential);

			const response = await axios.get(`${baseUrl}/api/payments/${order.temp_order_id}`, {
				headers: { Authorization: `Bearer ${token}` },
				metadata: { reqId, order, name: AcqName.unlimit, type: Type.seamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			const paymentData = resp.payment_data || {};
			if (paymentData.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: paymentData.id });
			}

			const status = String(paymentData.status || '').toUpperCase();
			const isSuccess = UNLIMIT_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (!isSuccess && UNLIMIT_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyUnlimitFailure(paymentData, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: status,
					payment_ref: resp.merchant_order?.id || order.trans_id,
					payment_id: paymentData.id || order.temp_order_id,
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('UnlimitSeamlessClient statusCheck error:', error.message);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: error.message || 'Status check failed',
					payment_ref: order.trans_id,
					raw_response: error.response?.data || { error: error.message },
					...toStatusFailureFields({
						source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
						code: 'STATUS_CHECK_EXCEPTION',
						message: error.message || 'Unlimit status check failed',
						step: FAILURE_STEPS.AUTHORIZATION,
					}),
				},
			};
		}
	}

	/** Refund a captured Unlimit payment (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, order, credential);
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.unlimit, Type.seamless);

			const payload = {
				request: this._requestEnvelope(order, 'refund'),
				merchant_order: { id: order.trans_id },
				payment_data: { id: order.temp_order_id },
				refund_data: { amount: convertedAmount, reason: 'Merchant refund' },
			};

			const response = await axios.post(`${baseUrl}/api/refunds`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.unlimit, type: Type.seamless, steps: Steps.refundOrder },
			});

			const refundData = response.data?.refund_data || {};
			return {
				success: true,
				status_code: refundData.status,
				refundid: refundData.id,
				raw_response: response.data,
			};
		} catch (error) {
			console.error('UnlimitSeamlessClient refund error:', error.response?.data?.message || error.message);
			return {
				success: false,
				message: error.response?.data?.message || error.message,
				error_code: error.response?.status,
				raw_response: error.response?.data || { error: error.message },
			};
		}
	}

	/**
	 * Verifies an Unlimit callback: SHA-512 digest of `rawBody + callback
	 * secret`, compared against the `signature` header. The dispatcher may pass
	 * the acquirer credential either as the second argument or on
	 * `webhookData.credential`.
	 */
	async webhook(webhookData, credential) {
		try {
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const cred = credential || webhookData?.credential || {};
			const signature = headers['signature'] || webhookData?.signature || '';

			let verified = false;
			if (cred.CALLBACK_SECRET && signature) {
				const expected = crypto.createHash('sha512').update(`${rawBody}${cred.CALLBACK_SECRET}`).digest('hex');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const paymentData = body.payment_data || {};
			const status = String(paymentData.status || '').toUpperCase();
			const isSuccess = UNLIMIT_SUCCESS_STATUSES.includes(status);
			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: status,
					payment_ref: body.merchant_order?.id,
					payment_id: paymentData.id,
					raw_response: body,
					...(verified && !isSuccess && UNLIMIT_FAILURE_STATUSES.includes(status)
						? toStatusFailureFields(classifyUnlimitFailure(paymentData, FAILURE_STEPS.WEBHOOK))
						: {}),
				},
			};
		} catch (error) {
			console.error('UnlimitSeamlessClient webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Authenticates with Unlimit (OAuth password grant) and returns the Bearer
	 * access token. Never log the terminal password or the returned token.
	 */
	async generateToken(reqId, order, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const body = new URLSearchParams({
			grant_type: 'password',
			terminal_code: credential.TERMINAL_CODE,
			password: credential.PASSWORD,
		});
		const response = await axios.post(`${baseUrl}/api/auth/token`, body.toString(), {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			metadata: { reqId, order, name: AcqName.unlimit, type: Type.seamless, steps: Steps.generateToken },
		});
		return response.data?.access_token;
	}

	/** Unlimit request envelope — unique id + ISO timestamp on every mutating call. */
	_requestEnvelope(order, suffix) {
		return {
			id: `${order.trans_id}_${suffix}_${Date.now()}`,
			time: new Date().toISOString(),
		};
	}

	_renderError(message) {
		return {
			status: false,
			type: viewTypes.RENDER,
			render_data: { view_name: 'error', message },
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
			console.error('Failed to persist Unlimit createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { UnlimitSeamlessClient };
