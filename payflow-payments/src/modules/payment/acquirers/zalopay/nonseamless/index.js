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

// ZaloPay hosted-wallet (Gateway v2) non-seamless client (Vietnam, VND only).
//
// Flow: createOrder POSTs a form-urlencoded order to `/v2/create` signed with
// an HMAC-SHA256 `mac` (KEY1) and redirects the customer to the returned
// `order_url` (ZaloPay wallet page / QR). ZaloPay redirects back via the
// `redirecturl` in `embed_data` and confirms payment on `callback_url` with a
// `{ data, mac }` payload authenticated by HMAC-SHA256 over `data` keyed by
// KEY2. statusCheck polls `/v2/query`. Amounts are integer VND (zero-decimal
// currency — no minor units). Seamless is not applicable (wallet, no card).
//
// TODO(go-live): confirm against the merchant's ZaloPay onboarding pack —
// BASE_URL (sandbox `https://sb-openapi.zalopay.vn`, prod
// `https://openapi.zalopay.vn`), the APP_ID/KEY1/KEY2 credential names, the
// create mac field-concat order (KEY1 over the pipe-joined 7 fields
// app_id|app_trans_id|app_user|amount|app_time|embed_data|item), the callback
// mac (KEY2 over the raw `data` string), the refund mac field order, the
// `yyMMdd_` app_trans_id prefix (ZaloPay expects the GMT+7 calendar date), the
// return_code table (1=success, 2=fail, 3=processing) and the callback
// acknowledgement `{ return_code: 1 }` emitted by the webhook route.

const DEFAULT_BASE_URL = 'https://openapi.zalopay.vn';

/**
 * Formats a date as `yyMMdd` for the ZaloPay `app_trans_id` prefix.
 * TODO(go-live): ZaloPay expects the GMT+7 (Asia/Ho_Chi_Minh) calendar date —
 * confirm server timezone handling before enabling live traffic.
 * @param {Date} date - Date to format
 * @returns {string} `yyMMdd`
 */
function formatTransDate(date) {
	const yy = String(date.getFullYear()).slice(-2);
	const mm = String(date.getMonth() + 1).padStart(2, '0');
	const dd = String(date.getDate()).padStart(2, '0');
	return `${yy}${mm}${dd}`;
}

/**
 * Builds the partial failure input for a failed ZaloPay response/callback.
 * ZaloPay reports `return_code`/`return_message` plus more specific
 * `sub_return_code`/`sub_return_message` fields; return_code 1 means success
 * (never passed here). A message mentioning cancellation maps to USER; every
 * other decline is ACQUIRER-side.
 * @param {object} payload - ZaloPay response/callback payload
 * @param {string} step - FAILURE_STEPS value for the pipeline step
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyZalopayFailure(payload = {}, step = FAILURE_STEPS.AUTHORIZATION) {
	const code = payload.sub_return_code != null ? payload.sub_return_code : payload.return_code;
	const message = payload.sub_return_message || payload.return_message || 'Payment failed at ZaloPay';
	const source = /cancel/i.test(message) ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER;
	return {
		source,
		code: code != null ? String(code) : null,
		message,
		step,
	};
}

class ZalopayNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.zalopay, Type.nonseamless);
	}

	/**
	 * Creates a ZaloPay order and redirects the customer to the hosted
	 * `order_url` (wallet app / QR page).
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { APP_ID, KEY1 } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!APP_ID || !KEY1) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required ZaloPay credentials');
			return this._createErrorResponse('ZaloPay configuration error');
		}

		const appTime = Date.now();
		const appTransId = `${formatTransDate(new Date(appTime))}_${order.trans_id}`;
		const appUser = order.customer_email || 'user';
		// VND is a zero-decimal currency — ZaloPay takes an integer VND amount.
		const amount = Math.round(Number(order.amount));
		const embedData = JSON.stringify({ redirecturl: `${appUrl}/core/payment/response/${order._id}` });
		const item = '[]';
		const macInput = `${APP_ID}|${appTransId}|${appUser}|${amount}|${appTime}|${embedData}|${item}`;

		const payload = {
			app_id: APP_ID,
			app_trans_id: appTransId,
			app_user: appUser,
			amount,
			app_time: appTime,
			embed_data: embedData,
			item,
			description: order.desc || `Payment for order ${order.trans_id}`,
			bank_code: '',
			callback_url: `${appUrl}/core/acquirer_webhook/zalopay`,
			mac: this._hmac(macInput, KEY1),
		};

		try {
			const response = await axios.post(`${baseUrl}/v2/create`, new URLSearchParams(payload).toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.zalopay, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			if (Number(resp.return_code) === 1 && resp.order_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: appTransId });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: resp.order_url,
						form_fields: { app_trans_id: appTransId, zp_trans_token: resp.zp_trans_token || '' },
						method: 'GET',
					},
					acquirer_type: `${AcqName.zalopay}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but did not create the order.
			const failureInput = classifyZalopayFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			await this._persistCreateOrderFailure(order, failureInput.code || 'CREATE_ORDER_FAILED', failureInput.message, {
				source: failureInput.source,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError =
				errBody?.sub_return_message || errBody?.return_message || e.message || 'ZaloPay order creation failed';
			console.error('Error in createOrder zalopay_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Polls `/v2/query` for the final order status using the `app_trans_id`
	 * saved as `temp_order_id` during createOrder.
	 * return_code: 1 = success, 2 = failed, 3 = processing.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { APP_ID, KEY1 } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const appTransId = order.temp_order_id;

			if (!appTransId) {
				return this._statusFailure('FAILED', 'No ZaloPay transaction reference on order', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No app_trans_id recorded for ZaloPay order',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const payload = {
				app_id: APP_ID,
				app_trans_id: appTransId,
				mac: this._hmac(`${APP_ID}|${appTransId}|${KEY1}`, KEY1),
			};

			const response = await axios.post(`${baseUrl}/v2/query`, new URLSearchParams(payload).toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.zalopay, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			const returnCode = Number(resp.return_code);

			if (resp.zp_trans_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: String(resp.zp_trans_id) });
			}

			let statusCode = 'PENDING';
			let failureDetails = {};
			if (returnCode === 1) {
				statusCode = 'SUCCESS';
			} else if (returnCode === 2) {
				statusCode = 'FAILED';
				failureDetails = toStatusFailureFields(classifyZalopayFailure(resp, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: returnCode === 1,
				data: {
					status: true,
					status_code: statusCode,
					payment_ref: appTransId,
					payment_id: resp.zp_trans_id ? String(resp.zp_trans_id) : '',
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('ZaloPay statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'ZaloPay status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Verifies a ZaloPay payment callback: `{ data, mac }` where `mac` is
	 * HMAC-SHA256 over the raw `data` string keyed by KEY2. The callback route
	 * must acknowledge a verified callback with `{ return_code: 1 }`.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { KEY2 } = credential || {};
			const body = webhookData || {};
			if (!KEY2) {
				return { success: false, verified: false, message: 'Missing ZaloPay KEY2 for webhook verification' };
			}

			const dataStr = typeof body.data === 'string' ? body.data : JSON.stringify(body.data || {});
			const receivedMac = body.mac ? String(body.mac) : '';
			const computedMac = this._hmac(dataStr, KEY2);
			// timingSafeEqual throws on length mismatch, so length-check first.
			const verified =
				receivedMac.length === computedMac.length &&
				crypto.timingSafeEqual(Buffer.from(receivedMac), Buffer.from(computedMac));

			if (!verified) {
				return {
					success: false,
					verified: false,
					message: 'ZaloPay webhook mac verification failed',
					data: {
						raw_response: body,
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'MAC_MISMATCH',
							message: 'ZaloPay webhook mac verification failed',
							step: FAILURE_STEPS.WEBHOOK,
						}),
					},
				};
			}

			let callbackData = {};
			if (typeof body.data === 'string') {
				try {
					callbackData = JSON.parse(body.data);
				} catch (_parseErr) {
					callbackData = {};
				}
			} else {
				callbackData = body.data || {};
			}

			// ZaloPay only fires the callback on successful payment; treat an
			// explicit non-1 status/return_code in the payload as a failure.
			let isSuccess = true;
			if (callbackData.status !== undefined) {
				isSuccess = Number(callbackData.status) === 1;
			} else if (callbackData.return_code !== undefined) {
				isSuccess = Number(callbackData.return_code) === 1;
			}
			const statusCode = isSuccess ? 'CAPTURED' : 'FAIL';
			const paymentId = callbackData.zp_trans_id ? String(callbackData.zp_trans_id) : '';

			const update = { status: statusCode, acquirer_transaction_id: paymentId };
			if (!isSuccess) {
				update.failure_reason = normalizeFailure({
					...classifyZalopayFailure(callbackData, FAILURE_STEPS.WEBHOOK),
					raw: {
						return_code: callbackData.return_code != null ? callbackData.return_code : null,
						return_message: callbackData.return_message || callbackData.sub_return_message || null,
					},
				});
			}

			let order = null;
			if (callbackData.app_trans_id) {
				order = await Order.findOneAndUpdate({ temp_order_id: callbackData.app_trans_id }, update, { new: true });
			}

			return {
				success: true,
				verified: true,
				status: true,
				order,
				status_code: statusCode,
				transaction_id: order?.trans_id || '',
				pay_id: paymentId,
				data: {
					status_code: statusCode,
					payment_ref: callbackData.app_trans_id || '',
					payment_id: paymentId,
					raw_response: callbackData,
				},
				acqName: `${AcqName.zalopay}_${Type.nonseamless}`,
			};
		} catch (error) {
			console.error('ZaloPay webhook error:', error.message);
			return { success: false, verified: false, message: error.message };
		}
	}

	/**
	 * Refunds a captured ZaloPay payment via `/v2/refund`, keyed by the
	 * `zp_trans_id` saved as `acquirer_transaction_id`.
	 * TODO(go-live): confirm the refund mac field-concat order
	 * (app_id|zp_trans_id|amount|description|timestamp, keyed by KEY1) and the
	 * `m_refund_id` format against the live ZaloPay spec.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { APP_ID, KEY1 } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const zpTransId = order.acquirer_transaction_id;

			if (!zpTransId) {
				return {
					success: false,
					status_code: 'REFUND_NO_PAYMENT_ID',
					message: 'Missing ZaloPay zp_trans_id for refund',
				};
			}

			// VND is zero-decimal — the refund amount is an integer VND value.
			const amount = Math.round(Number(convertRefundAmount(refundAmount, AcqName.zalopay, Type.nonseamless)));
			const timestamp = Date.now();
			const mRefundId = `${formatTransDate(new Date(timestamp))}_${APP_ID}_${order.trans_id}${timestamp}`;
			const description = `Refund for order ${order.merchant_order_token || order.trans_id}`;

			const payload = {
				app_id: APP_ID,
				m_refund_id: mRefundId,
				zp_trans_id: zpTransId,
				amount,
				timestamp,
				description,
				mac: this._hmac(`${APP_ID}|${zpTransId}|${amount}|${description}|${timestamp}`, KEY1),
			};

			const response = await axios.post(`${baseUrl}/v2/refund`, new URLSearchParams(payload).toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.zalopay, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const returnCode = Number(resp.return_code);
			// 1 = refunded, 3 = refund processing (poll refund status) — both accepted.
			const accepted = returnCode === 1 || returnCode === 3;

			return {
				success: accepted,
				status_code: accepted ? 'REFUND_INITIATED' : 'REFUND_FAILED',
				message: resp.sub_return_message || resp.return_message || (accepted ? 'Refund initiated' : 'Refund failed'),
				payment_ref: resp.refund_id ? String(resp.refund_id) : mRefundId,
				payment_id: zpTransId,
				raw_response: resp,
			};
		} catch (error) {
			console.error('ZaloPay refund error:', error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_hmac(input, key) {
		return crypto.createHmac('sha256', key).update(input).digest('hex');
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
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist ZaloPay createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { ZalopayNonSeamlessClient };
