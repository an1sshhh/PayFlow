const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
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

// dLocal direct (seamless) client.
//
// Flow: card data is collected on the PayFlow host page and sent
// server-to-server to POST /payments with payment_method_flow=DIRECT; PayFlow
// drives the 3DS redirect when dLocal answers PENDING with a
// three_dsecure.redirect_url. Every request carries the V2-HMAC-SHA256
// headers (signature over X_LOGIN + X_DATE + rawBody, hex, keyed by
// SECRET_KEY). Only CARD is supported in seamless mode.
//
// TODO(go-live): verify against the live dLocal account —
// - base URLs (prod `https://api.dlocal.com`, sandbox `https://sandbox.dlocal.com`)
//   and the credential names X_LOGIN / X_TRANS_KEY / SECRET_KEY / COUNTRY;
// - the V2-HMAC signing string exactness (X_LOGIN + X_DATE + rawBody, hex digest);
// - `amount` is MAJOR units (decimal) — confirm zero-decimal currency handling;
// - payment status meanings (PAID/AUTHORIZED success, PENDING + 3DS redirect,
//   REJECTED, CANCELLED, EXPIRED) and status_code/status_detail values;
// - `payer.document` (national id) is mandatory in several dLocal countries;
// - 3DS in DIRECT flow arrives as PENDING + three_dsecure.redirect_url.

const DEFAULT_BASE_URL = 'https://api.dlocal.com';

// dLocal payment statuses.
const DLOCAL_SUCCESS_STATUSES = ['PAID', 'AUTHORIZED'];
const DLOCAL_USER_FAILURE_STATUSES = ['CANCELLED', 'EXPIRED'];
const DLOCAL_FAILURE_STATUSES = ['REJECTED', ...DLOCAL_USER_FAILURE_STATUSES];

/**
 * Maps a dLocal native refund status to a PayFlow internal status code.
 * dLocal refund statuses (from docs): SUCCESS (200), PENDING (100),
 * REJECTED (300), CANCELLED (400).
 * @param {string} nativeStatus - dLocal refund status (uppercased)
 * @param {boolean} isPartial - Whether total refunded < order amount
 */
function mapDlocalRefundStatus(nativeStatus, isPartial) {
	switch (nativeStatus) {
		case 'SUCCESS':
			return isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
		case 'PENDING':
			return 'REFUND_PENDING';
		case 'REJECTED':
		case 'CANCELLED':
			return 'REFUND_FAILED';
		default:
			return nativeStatus;
	}
}

/** Parse "MM/YY" or "MM/YYYY" into { expiration_month, expiration_year } (4-digit year). */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let expiration_year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		expiration_year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		expiration_year = parseInt(yearStr, 10);
	}
	return { expiration_month: parseInt(month, 10), expiration_year };
}

/**
 * Builds the partial failure input (source/code/message/step) for a non-success
 * dLocal payment. dLocal surfaces the decline detail as `status_code` (numeric,
 * proprietary — not ISO 8583) and `status_detail` (text), so an explicit message
 * is always passed. REJECTED is a genuine issuer/acquirer decline (ACQUIRER);
 * CANCELLED / EXPIRED are customer-side (USER). Step is '3DS' when the detail
 * text is authentication-related, otherwise `defaultStep`.
 * @param {object} payment - dLocal payment object ({ status, status_code, status_detail })
 * @param {string} [defaultStep] - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyDlocalFailure(payment = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const status = String(payment.status || '').toUpperCase();
	const code = payment.status_code != null ? String(payment.status_code) : status || null;
	const detail = payment.status_detail || null;
	const is3ds = /3-?d(s|\s?secure)|authenticat/i.test(String(detail || ''));
	let source = FAILURE_SOURCES.ACQUIRER;
	if (DLOCAL_USER_FAILURE_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
	}
	let message = detail;
	if (!message) {
		if (status === 'CANCELLED') {
			message = 'Payment cancelled by customer';
		} else if (status === 'EXPIRED') {
			message = 'dLocal payment expired';
		} else {
			message = `dLocal payment failed (${code || 'FAILED'})`;
		}
	}
	let step = defaultStep;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	}
	return { source, code, message, step };
}

class DlocalSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.dlocal, Type.seamless);
	}

	/**
	 * Create a dLocal payment server-to-server (DIRECT flow). Card data is
	 * collected on the PayFlow host page and sent to dLocal directly; PayFlow drives
	 * the 3DS redirect. Only CARD is supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `dLocal seamless supports CARD only, got ${pt}` },
				};
			}

			const cd = order.payment_method_details.card_details;
			const { expiration_month, expiration_year } = parseExpiry(cd.exp_date);
			const billing = order.billing_details || {};

			const payload = {
				amount: Number(order.amount),
				currency: (order.curr_code || '').toUpperCase(),
				country: credential.COUNTRY || billing.country || '',
				payment_method_id: 'CARD',
				payment_method_flow: 'DIRECT',
				payer: {
					name: `${order.customer_first_name} ${order.customer_last_name}`,
					email: order.customer_email,
					document: billing.document || order.customer_document || undefined,
				},
				card: {
					number: cd.card_number,
					expiration_month,
					expiration_year,
					cvv: cd.card_cvv,
					holder_name: cd.card_holder_name || `${order.customer_first_name} ${order.customer_last_name}`,
				},
				order_id: order.trans_id,
				notification_url: `${appUrl}/core/acquirer_webhook/dlocal`,
				callback_url: `${appUrl}/core/payment/response/${order._id}`,
			};
			const payment = await this.createPayment(reqId, order, payload, credential);
			await Order.updateOne({ _id: order._id }, { temp_order_id: payment.id });

			const status = String(payment.status || '').toUpperCase();

			// 3DS / additional authentication required -> redirect the customer.
			const redirectUrl = payment.three_dsecure?.redirect_url || payment.redirect_url;
			if (status === 'PENDING' && redirectUrl) {
				return {
					success: true,
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			// Terminal-ish states (PAID / AUTHORIZED / plain PENDING): hand control
			// back to our own response handler to reconcile status.
			if (DLOCAL_SUCCESS_STATUSES.includes(status) || status === 'PENDING') {
				return {
					success: true,
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous failure — REJECTED (issuer/acquirer decline) or
			// CANCELLED/EXPIRED. Persist acquirer-wise failure classification
			// (additive — status flow unchanged).
			const failureInput = classifyDlocalFailure(payment, FAILURE_STEPS.CREATE_ORDER);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								id: payment.id || null,
								status: payment.status || null,
								status_code: payment.status_code != null ? payment.status_code : null,
								status_detail: payment.status_detail || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist dLocal createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: failureInput.message },
			};
		} catch (e) {
			console.error('DlocalSeamlessClient createOrder error:', e.response?.data?.message || e.message);
			// dLocal HTTP-level errors ({ code, message }) are request/validation
			// problems (OUR_END) — genuine declines come back HTTP 200 with
			// status=REJECTED and are handled above.
			const dlocalErr = e.response?.data;
			let failureCode = String(e.response?.status || 'CREATE_ORDER_EXCEPTION');
			if (dlocalErr?.code != null) {
				failureCode = String(dlocalErr.code);
			}
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: failureCode,
							message: dlocalErr?.message || e.message || 'dLocal payment failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: dlocalErr
								? { code: dlocalErr.code != null ? dlocalErr.code : null, message: dlocalErr.message || null }
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist dLocal createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: dlocalErr?.message || e.message || 'dLocal payment failed',
				},
			};
		}
	}

	/** Query a dLocal payment's status (plus refund status when refunds exist). */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			// 1) Always fetch payment status.
			const resp = await axios.get(`${baseUrl}/payments/${order.temp_order_id}`, {
				headers: this._signedHeaders('', credential),
				metadata: { reqId, order, name: AcqName.dlocal, type: Type.seamless, steps: Steps.statusCheck },
			});
			const payment = resp.data || {};
			const status = String(payment.status || '').toUpperCase();

			// Terminal failure statuses only — PENDING / PAID / AUTHORIZED never
			// produce failure_* fields (the generic layer clears failure_reason on
			// terminal success).
			let failureDetails = {};
			if (DLOCAL_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyDlocalFailure(payment));
			}

			const paymentStatusData = {
				status_code: payment.status,
				payment_ref: payment.order_id || order.trans_id,
				payment_id: payment.id || order.temp_order_id,
				raw_response: payment,
				...failureDetails,
			};

			// 2) Always fetch refund status too (optional — present only when refunds exist).
			const refundStatus = await this.fetchRefundStatus(reqId, order, credential);

			// 3) Compose the response — refund status wins when a refund exists.
			const data = {
				...paymentStatusData,
				payment_status: paymentStatusData,
			};
			if (refundStatus) {
				data.refund_status = refundStatus;
				data.status_code = refundStatus.status_code;
				data.payment_type = 'refund';
				data.message = refundStatus.message;
			}

			return {
				success: true,
				data,
			};
		} catch (err) {
			console.error('DlocalSeamlessClient statusCheck error:', err.response?.data?.message || err.message);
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

	/**
	 * Fetch refund status for an order by querying all refund records from the
	 * refund model and calling dLocal's GET /refunds/{id} for each one.
	 * Returns a normalized refund status object — or null when no refunds exist
	 * or the API fails (so statusCheck falls back to the payment status).
	 * status_code is the mapped PayFlow internal code via mapDlocalRefundStatus().
	 */
	async fetchRefundStatus(reqId, order, credential) {
		try {
			const refundRecords = await Refund.find({ trans_id: order.trans_id }).lean();
			if (!refundRecords || refundRecords.length === 0) {
				return null;
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			// For each refund record with an acq_refund_id, call dLocal's
			// GET /refunds/{id} to get its current status from dLocal.
			const results = await Promise.all(
				refundRecords
					.filter((r) => r.acq_refund_id)
					.map(async (refund) => {
						try {
							const resp = await axios.get(`${baseUrl}/refunds/${refund.acq_refund_id}`, {
								headers: this._signedHeaders('', credential),
								metadata: {
									reqId,
									name: AcqName.dlocal,
									type: Type.seamless,
									steps: Steps.fetchRefunds,
								},
							});
							return resp.data;
						} catch (err) {
							return null;
						}
					})
			);

			const dlocalRefunds = results.filter(Boolean);
			if (dlocalRefunds.length === 0) {
				return null;
			}

			// Use the latest refund's status as the aggregate status.
			const latest = dlocalRefunds[dlocalRefunds.length - 1];
			const nativeStatus = String(latest.status || '').toUpperCase();

			// Determine partial vs full refund: compare total refunded to order amount.
			const totalRefunded = dlocalRefunds.reduce((sum, r) => sum + Number(r.amount || 0), 0);
			const isPartial = totalRefunded < Number(order.amount);
			const mappedStatus = mapDlocalRefundStatus(nativeStatus, isPartial);

			return {
				status_code: mappedStatus,
				payment_ref: latest.id,
				payment_id: latest.id,
				refund_id: latest.id || '',
				payment_type: 'refund',
				message: latest.status_detail || `dLocal refund ${mappedStatus}`,
				// Complete dLocal refund status data for all refunds.
				raw_response: dlocalRefunds,
			};
		} catch (error) {
			console.error('Error in dLocal refund status check:', error);
			return null;
		}
	}

	/** Refund a captured dLocal payment (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const payload = {
				payment_id: order.temp_order_id,
				amount: convertRefundAmount(refundAmount, AcqName.dlocal, Type.seamless),
				currency: (order.curr_code || '').toUpperCase(),
			};

			const body = JSON.stringify(payload);
			const resp = await axios.post(`${baseUrl}/refunds`, body, {
				headers: this._signedHeaders(body, credential),
				metadata: { reqId, order, name: AcqName.dlocal, type: Type.seamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: resp.data.status,
				refundid: resp.data.id,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('DlocalSeamlessClient refund error:', err.response?.data?.message || err.message);
			return {
				success: false,
				message: err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Verifies a dLocal notification: dLocal signs webhooks with the same
	 * V2-HMAC-SHA256 scheme (X_LOGIN + X_DATE + rawBody, hex) carried in the
	 * `Authorization` header, then normalizes the payment payload.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const xLogin = headers['x-login'] || credential.X_LOGIN || '';
			const xDate = headers['x-date'] || '';
			const authHeader = String(headers.authorization || headers.Authorization || '');
			const signatureMatch = /Signature:\s*([a-fA-F0-9]+)/.exec(authHeader);
			const signature = signatureMatch ? signatureMatch[1].toLowerCase() : '';

			let verified = false;
			if (credential.SECRET_KEY && signature) {
				const expected = crypto
					.createHmac('sha256', credential.SECRET_KEY)
					.update(`${xLogin}${xDate}${rawBody}`)
					.digest('hex');
				verified =
					expected.length === signature.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
			}

			const payment = body || {};
			const status = String(payment.status || '').toUpperCase();
			let failureDetails = {};
			if (verified && DLOCAL_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyDlocalFailure(payment, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: verified && DLOCAL_SUCCESS_STATUSES.includes(status),
				verified,
				data: {
					status_code: payment.status,
					payment_ref: payment.order_id,
					payment_id: payment.id,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('DlocalSeamlessClient webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	/**
	 * Create a dLocal payment (V2-HMAC signed, exact serialized body).
	 * Per dLocal's docs, raw card data (number/cvv/expiration) must go to
	 * `/secure_payments` — `/payments` is reserved for tokenized payments
	 * (card_id or token). Seamless collects raw card details, so it always
	 * posts to `/secure_payments`.
	 */
	async createPayment(reqId, order, payload, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		// Sign and send the exact same serialized body — the V2-HMAC signature
		// covers the raw request body byte-for-byte.
		const body = JSON.stringify(payload);
		const resp = await axios.post(`${baseUrl}/secure_payments`, body, {
			headers: this._signedHeaders(body, credential),
			metadata: { reqId, order, name: AcqName.dlocal, type: Type.seamless, steps: Steps.createOrder },
		});
		return resp.data || {};
	}

	/**
	 * Standard dLocal V2-HMAC-SHA256 auth headers. The signature is the hex HMAC
	 * of `X_LOGIN + X_DATE + rawBody` keyed by SECRET_KEY — pass the exact
	 * serialized body that goes on the wire ('' for GET requests).
	 */
	_signedHeaders(bodyString, credential) {
		const xDate = new Date().toISOString();
		const signature = crypto
			.createHmac('sha256', credential.SECRET_KEY)
			.update(`${credential.X_LOGIN}${xDate}${bodyString || ''}`)
			.digest('hex');
		return {
			'X-Date': xDate,
			'X-Login': credential.X_LOGIN,
			'X-Trans-Key': credential.X_TRANS_KEY,
			'X-Version': '2.1',
			'Content-Type': 'application/json',
			Authorization: `V2-HMAC-SHA256, Signature: ${signature}`,
		};
	}
}

module.exports = { DlocalSeamlessClient };
