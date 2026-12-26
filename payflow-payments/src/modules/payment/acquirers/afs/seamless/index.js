// src/modules/payment/acquirers/afs/seamless/index.js
//
// Arab Financial Services (AFS, Bahrain) seamless / server-to-server card
// integration. Card data is collected on the PayFlow host page and posted
// directly to the AFS gateway; PayFlow drives the 3DS redirect. Only CARD is
// supported in seamless mode.
//
// AFS returns standard ISO 8583 bank response codes (e.g. '00' approved, '05'
// do not honour, '51' insufficient funds, '54' expired card, '82' CVV error),
// so failure messages are derived from the shared ISO 8583 map in
// failureClassifier.js rather than hard-coded here.
//
// NB: Built against public AFS gateway documentation. Endpoints, credential
// field names, the 3DS finalisation flow and the webhook payload shape MUST be
// verified against the live merchant configuration before go-live.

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

const BASE_URL = 'https://gateway.afs.com.bh/v1';
const ORDERS_URL = `${BASE_URL}/orders`;

// AFS/ISO 8583 response codes meaning "approved". Everything else is a decline.
const APPROVED_CODES = ['00', '000'];

/** Parse "MM/YY" or "MM/YYYY" into { expiryMonth, expiryYear } (4-digit year, both zero-padded strings). */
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
	return { expiryMonth: String(parseInt(month, 10)).padStart(2, '0'), expiryYear: String(year) };
}

/**
 * Builds the partial failure input (source/code/message/step) from an AFS
 * response or webhook item. AFS returns ISO 8583 response codes, so the numeric
 * `code` is passed through and the message is auto-filled from the shared ISO
 * 8583 map (`describeIso8583`) unless AFS supplied an explicit message.
 *   - a genuine decline response code -> issuer/acquirer decline (ACQUIRER)
 *   - a cancelled / timed-out / expired transaction -> shopper abandoned (USER)
 * A 3DS/authentication failure (code 'T0'/'T2', a FAILED authentication flag or
 * "3D"/"authenticat" in the message) maps to step '3DS'.
 * @param {object} data - AFS response/webhook fields ({ responseCode, status, message, authenticationStatus })
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyAfsFailure(data, defaultStep) {
	const d = data || {};
	const code = d.responseCode != null ? String(d.responseCode) : null;
	const status = String(d.status || '').toUpperCase();

	const is3dsFailure =
		code === 'T0' ||
		code === 'T2' ||
		String(d.authenticationStatus || '').toUpperCase() === 'FAILED' ||
		/3-?d|authenticat/i.test(String(d.message || ''));

	// Customer-side abandonment / timeout -> USER; otherwise a genuine decline.
	let source = FAILURE_SOURCES.ACQUIRER;
	if (['CANCELLED', 'CANCELED', 'TIMEOUT', 'EXPIRED', 'ABORTED'].includes(status)) {
		source = FAILURE_SOURCES.USER;
	}

	return {
		source,
		code,
		// Left null when AFS gives no message so describeIso8583 fills it from the code.
		message: d.message || null,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class AfsSeamlessClient extends IAcquirerClient {
	/**
	 * Create + authorise an AFS payment server-to-server (direct/seamless).
	 * Returns a 3DS redirect when the issuer requires authentication, an approved
	 * ('00') response hands control to our own response handler, and any other
	 * response code is a decline (classified via the ISO 8583 map).
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `AFS seamless supports CARD only, got ${pt}` },
				};
			}

			const cd = order.payment_method_details.card_details;
			const { expiryMonth, expiryYear } = parseExpiry(cd.exp_date);

			const paymentRequest = {
				merchantId: credential.MERCHANT_ID,
				terminalId: credential.TERMINAL_ID,
				orderId: order.trans_id,
				amount: Math.round(Number(order.amount) * 100),
				currency: order.curr_code.toUpperCase(),
				card: {
					number: cd.card_number,
					expiryMonth,
					expiryYear,
					cvv: cd.card_cvv,
					holderName: cd.card_holder_name || `${order.customer_first_name} ${order.customer_last_name}`,
				},
				returnUrl: `${appUrl}/core/payment/response/${order._id}`,
			};

			const resp = await this.createPayment(paymentRequest, credential);

			if (resp.transactionId) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.transactionId });
			}

			// 3DS / additional authentication required -> redirect the shopper to the
			// issuer ACS. The result is finalised via the returnUrl + webhook.
			const redirectUrl = resp.redirectUrl || resp.acsUrl;
			if (redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: (resp.redirectMethod || 'get').toLowerCase(),
					action_url: redirectUrl,
				};
			}

			// Approved without 3DS -> hand control back to our response handler.
			if (APPROVED_CODES.includes(String(resp.responseCode))) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline. Persist acquirer-wise failure classification
			// (additive — status flow unchanged); the message is auto-filled from the
			// ISO 8583 map when AFS omits one.
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...classifyAfsFailure(resp, FAILURE_STEPS.CREATE_ORDER),
							raw: {
								transactionId: resp.transactionId || null,
								responseCode: resp.responseCode || null,
								status: resp.status || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist AFS createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: resp.message || `AFS payment declined (${resp.responseCode || 'unknown'})`,
				},
			};
		} catch (e) {
			console.error('AfsSeamlessClient createOrder error:', e.response?.data || e.message);
			// A thrown request never reached a genuine issuer decision — this is a
			// technical / gateway / request error on our side (OUR_END).
			const afsErr = e.response?.data;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: afsErr?.errorCode || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: afsErr?.message || e.message || 'AFS payment failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: afsErr ? { errorCode: afsErr.errorCode || null, message: afsErr.message || null } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist AFS createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.message || e.message || 'AFS payment failed',
				},
			};
		}
	}

	/** Query a payment's status via GET {STATUS_URL}/{transactionId}. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}

			const base = credential.STATUS_URL || ORDERS_URL;
			const url = `${base.replace(/\/$/, '')}/${order.temp_order_id}`;
			const resp = await axios.get(url, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.afs, type: Type.seamless, steps: Steps.statusCheck },
			});

			const s = resp.data;
			const code = s.responseCode != null ? String(s.responseCode) : null;

			// A terminal (non-approved) response code produces failure_* fields with
			// the ISO 8583 message auto-filled; approved / pending states never do.
			let failureDetails = {};
			if (code != null && !APPROVED_CODES.includes(code)) {
				failureDetails = toStatusFailureFields(classifyAfsFailure(s, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: true,
				data: {
					status_code: s.responseCode || s.status,
					payment_ref: s.orderId || order.trans_id,
					payment_id: s.transactionId || order.temp_order_id,
					raw_response: s,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('AfsSeamlessClient statusCheck error:', err.response?.data || err.message);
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

	/** Refund a captured payment (full or partial) via the AFS refund endpoint. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const transactionId = order.acquirer_transaction_id || order.temp_order_id;
			if (!transactionId) {
				throw new Error('Missing transaction reference for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.afs, Type.seamless);
			const base = credential.ORDER_URL || ORDERS_URL;
			const url = credential.REFUND_URL || `${base.replace(/\/$/, '')}/${transactionId}/refunds`;
			const payload = {
				merchantId: credential.MERCHANT_ID,
				terminalId: credential.TERMINAL_ID,
				orderId: order.trans_id,
				amount: convertedAmount,
				currency: order.curr_code.toUpperCase(),
			};

			const resp = await axios.post(url, payload, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.afs, type: Type.seamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: resp.data.responseCode || resp.data.status,
				refundid: resp.data.refundId || resp.data.transactionId,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('AfsSeamlessClient refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/** Process an inbound AFS webhook notification into the normalized shape. */
	async webhook(webhookData) {
		try {
			const body = webhookData?.body || webhookData || {};
			const data = body.data || body;
			const code = data.responseCode != null ? String(data.responseCode) : null;
			const approved = code != null && APPROVED_CODES.includes(code);

			// Failure classification, gated on non-approved notifications only (additive —
			// approved events never produce failure_* fields).
			let failureDetails = {};
			if (!approved) {
				failureDetails = toStatusFailureFields(classifyAfsFailure(data, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: true,
				data: {
					status_code: approved ? data.status || 'SUCCESS' : 'FAILED',
					payment_id: data.transactionId,
					payment_ref: data.orderId,
					event_type: data.eventType || data.status,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('AfsSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/** Create + authorise a payment (Bearer auth, JSON). */
	async createPayment(data, credential) {
		const url = credential.ORDER_URL || ORDERS_URL;
		const resp = await axios.post(url, data, {
			headers: this.authHeaders(credential),
			metadata: { name: AcqName.afs, type: Type.seamless, steps: Steps.createOrder },
		});
		return resp.data;
	}

	/** Standard AFS auth headers (Bearer API key + JSON). */
	authHeaders(credential) {
		return {
			Authorization: `Bearer ${credential.API_KEY || credential.PASSWORD}`,
			'Content-Type': 'application/json',
		};
	}
}

module.exports = { AfsSeamlessClient };
