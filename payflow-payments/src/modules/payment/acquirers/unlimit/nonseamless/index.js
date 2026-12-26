// src/modules/payment/acquirers/unlimit/nonseamless/index.js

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

// Unlimit (ex-Cardpay) hosted non-seamless client.
//
// Flow: authenticate (OAuth password grant, terminal_code + password ->
// Bearer access_token) -> create a payment in gateway/PAYMENTPAGE mode ->
// redirect the customer to the returned `redirect_url`. Unlimit redirects
// back to our response URL; statusCheck re-reads the payment; callbacks are
// signed with a SHA-512 digest of `rawBody + callback secret`.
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
//   - Hosted redirect field: top-level `redirect_url` assumed; payment id at
//     `payment_data.id`.
//   - Status meanings: COMPLETED / AUTHORIZED = success; DECLINED / CANCELLED
//     / TERMINATED / VOIDED = failure; NEW / IN_PROGRESS = pending.
//   - Refund body: `payment_data: { id }` + `refund_data: { amount }` assumed;
//     UNLIMIT is not registered in `convertRefundAmount` maps, so the default
//     conversion applies — verify refund amount units at go-live.
//   - Callback signature header (`signature`) and digest algorithm
//     (SHA-512 of rawBody + callback secret) assumed.

const DEFAULT_BASE_URL = 'https://gateway.unlimit.com';

// Unlimit payment statuses.
const UNLIMIT_SUCCESS_STATUSES = ['COMPLETED', 'AUTHORIZED'];
const UNLIMIT_FAILURE_STATUSES = ['DECLINED', 'CANCELLED', 'TERMINATED', 'VOIDED'];

/**
 * Classifies a non-success Unlimit `payment_data` block. Unlimit surfaces
 * decline detail as `decline_code` / `decline_reason` (proprietary, not ISO
 * 8583), so an explicit message is always passed. CANCELLED maps to USER;
 * declines default to ACQUIRER; step is '3DS' when the decline text is
 * authentication-related.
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

class UnlimitNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.unlimit, Type.nonseamless);
	}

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
			metadata: { reqId, order, name: AcqName.unlimit, type: Type.nonseamless, steps: Steps.generateToken },
		});
		return response.data?.access_token;
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!credential.TERMINAL_CODE || !credential.PASSWORD) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Unlimit credentials');
			return this._createErrorResponse('Unlimit configuration error');
		}

		try {
			let token = null;
			try {
				token = await this.generateToken(reqId, order, credential);
			} catch (tokenErr) {
				console.error(
					'Unlimit token error:',
					tokenErr.response?.data?.error_description || tokenErr.response?.data?.message || tokenErr.message
				);
			}
			if (!token) {
				// OAuth/token failures are our configuration problem (OUR_END).
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Unlimit authentication failed');
				return this._createErrorResponse('Payment processing error');
			}

			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const payload = {
				request: this._requestEnvelope(order, 'create'),
				merchant_order: { id: order.trans_id, description: order.desc || order.ord_title || order.trans_id },
				payment_method: 'BANKCARD',
				payment_data: { amount: Number(order.amount), currency: (order.curr_code || '').toUpperCase() },
				customer: order.customer_email ? { email: order.customer_email, phone: order.customer_mobile } : undefined,
				return_urls: { success_url: responseUrl, decline_url: responseUrl, cancel_url: responseUrl },
			};

			const response = await axios.post(`${baseUrl}/api/payments`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.unlimit, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const paymentId = resp.payment_data?.id || resp.id || null;

			if (resp.redirect_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: paymentId });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: resp.redirect_url,
						form_fields: { payment_id: paymentId },
						method: 'GET',
					},
					acquirer_type: `${AcqName.unlimit}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but without a redirect URL — synchronous rejection.
			const failure = classifyUnlimitFailure(resp.payment_data || resp, FAILURE_STEPS.CREATE_ORDER);
			await this._persistCreateOrderFailure(order, failure.code || 'CREATE_PAYMENT_FAILED', failure.message, {
				source: failure.source,
				step: failure.step,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const apiError = e.response?.data?.message || e.message || 'Unlimit transaction creation failed';
			console.error('Error in createOrder unlimit_nonseamless:', apiError);
			await this._persistCreateOrderFailure(order, e.response?.data?.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.temp_order_id || order.callbackdata?.payment_id;
			if (!paymentId) {
				return this._statusFailure('FAILED', 'No Unlimit payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Unlimit payment id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const token = await this.generateToken(reqId, order, credential);
			const response = await axios.get(`${baseUrl}/api/payments/${paymentId}`, {
				headers: { Authorization: `Bearer ${token}` },
				metadata: { reqId, order, name: AcqName.unlimit, type: Type.nonseamless, steps: Steps.statusCheck },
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
					payment_id: paymentData.id || paymentId,
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Unlimit statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Unlimit status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/** Refund a captured Unlimit payment (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, order, credential);
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.unlimit, Type.nonseamless);

			const payload = {
				request: this._requestEnvelope(order, 'refund'),
				merchant_order: { id: order.trans_id },
				payment_data: { id: order.temp_order_id },
				refund_data: { amount: convertedAmount, reason: 'Merchant refund' },
			};

			const response = await axios.post(`${baseUrl}/api/refunds`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.unlimit, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const refundData = response.data?.refund_data || {};
			return {
				success: true,
				status_code: refundData.status,
				refundid: refundData.id,
				raw_response: response.data,
			};
		} catch (error) {
			console.error('Unlimit refund error:', error.response?.data?.message || error.message);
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
			console.error('Unlimit webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/** Unlimit request envelope — unique id + ISO timestamp on every mutating call. */
	_requestEnvelope(order, suffix) {
		return {
			id: `${order.trans_id}_${suffix}_${Date.now()}`,
			time: new Date().toISOString(),
		};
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
						step: overrides.step || FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Unlimit createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { UnlimitNonSeamlessClient };
