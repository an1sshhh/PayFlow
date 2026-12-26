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

// Tamara BNPL seamless (S2S) client (KSA / Gulf hosted checkout).
//
// Tamara is BNPL — there is NO raw card entry, so the "seamless" variant does
// not collect card data on the PayFlow host page. It differs from the non-seamless
// sibling only in the createOrder RETURN: instead of driving a server-side
// redirect, it hands the Tamara `checkout_url` back to the merchant via the
// seamless response envelope (mirroring the shipped paypal/seamless client), so
// the merchant's own S2S integration owns the redirect to Tamara.
//
// Flow: 1) create a checkout session (POST /checkout) → return `checkout_url` to
// the merchant. Tamara returns the customer to our response URL with a
// `paymentStatus` marker (approved / failure / canceled). On the success return
// statusCheck 1) authorises the order (POST /orders/{order_id}/authorise) then
// 2) reads the authoritative status (GET /orders/{order_id}). statusCheck,
// refund, webhook and the failure classifier are identical to the non-seamless
// sibling.
//
// TODO(go-live) — built from public Tamara docs, verify against the live
// merchant account before enabling:
// - Confirm the seamless response envelope against createSeamlessPayment() and
//   processSeamlessPaymentS2S() — the merchant S2S contract must accept the
//   `{ status, type, action_url, method, form }` envelope returned here.
// - BASE_URL: sandbox `https://api-sandbox.tamara.co`, production
//   `https://api.tamara.co` (credential.BASE_URL). Default below is sandbox.
// - Auth: `Bearer ${credential.API_TOKEN}` (merchant API token). Never log
//   API_TOKEN.
// - MONEY: Tamara amounts are DECIMAL STRINGS in major units (e.g. "499.00"),
//   NOT minor units — do not multiply by 100. `total_amount.amount` and every
//   `items[].unit_price/total_amount.amount` use `Number(x).toFixed(2)`.
// - country_code / consumer / shipping_address sourcing must be confirmed; the
//   single synthesised line item must sum to total_amount.
// - The authorise step (statusCheck path 2) is go-live-critical: confirm this
//   service owns it (vs Tamara auto-authorising) and the success status source
//   (order status approved/authorised/fully_captured).
// - Refund endpoint: simplified-refund (POST /payments/simplified-refund/
//   {order_id}) vs per-capture refund — confirm which the account uses.
// - Webhooks: Tamara signs notifications with an HMAC (header + secret =
//   credential.NOTIFICATION_TOKEN). Confirm the exact signature header name and
//   encoding; the caller must re-confirm via statusCheck before fulfilment.

const DEFAULT_BASE_URL = 'https://api-sandbox.tamara.co';

// Tamara order statuses that count as paid.
const TAMARA_SUCCESS_STATUSES = ['approved', 'authorised', 'fully_captured'];
// Webhook event types that count as paid.
const TAMARA_WEBHOOK_SUCCESS_EVENTS = ['order_approved', 'order_authorised', 'order_captured'];
// Statuses that mean the customer abandoned/cancelled on the Tamara page.
const TAMARA_USER_CANCEL_STATUSES = ['canceled', 'cancelled'];
// Return-URL marker set on the Tamara cancel merchant_url.
const TAMARA_CANCEL_RETURN_MARKER = 'canceled';

/**
 * Joins a Tamara error body's `errors[]` into a single human string. When
 * `preferDetail` is set the human `detail` is preferred (for messages);
 * otherwise the machine `error_code` is preferred (for codes/logs).
 * @param {object} [errBody] - Tamara error response body
 * @param {boolean} [preferDetail] - Prefer `detail` over `error_code`
 * @returns {string|null}
 */
function formatTamaraErrors(errBody = {}, preferDetail = false) {
	if (!Array.isArray(errBody.errors)) {
		return null;
	}
	const parts = errBody.errors.map((e) =>
		preferDetail ? e.detail || e.title || e.error_code : e.error_code || e.title || e.detail
	);
	return parts.filter(Boolean).join('; ') || null;
}

/**
 * Classifies a non-success Tamara payload (order, checkout/error body, or
 * webhook event). A customer cancel maps to USER, a Tamara decline maps to
 * ACQUIRER, a 4xx validation error maps to OUR_END, everything else is an
 * ACQUIRER decline. BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - Tamara response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyTamaraFailure(payload = {}) {
	const status = String(payload.status || payload.order_status || payload.event_type || '').toLowerCase();
	const httpStatus = Number(payload.http_status || payload.statusCode || 0);
	const errors = formatTamaraErrors(payload);
	const code =
		payload.error_code ||
		(Array.isArray(payload.errors) && payload.errors[0] && payload.errors[0].error_code) ||
		payload.status ||
		payload.order_status ||
		payload.event_type ||
		null;
	let source;
	let message;
	if (TAMARA_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Tamara page';
	} else if (status === 'declined') {
		source = FAILURE_SOURCES.ACQUIRER;
		message = errors || 'Order declined by Tamara';
	} else if (httpStatus >= 400 && httpStatus < 500) {
		source = FAILURE_SOURCES.OUR_END;
		message = errors || `Tamara request validation failed (${code || httpStatus})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = errors || `Tamara payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class TamaraSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.tamara, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_TOKEN } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_TOKEN) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Tamara credentials');
			return this._errorRender('Tamara configuration error');
		}

		try {
			const response = await axios.post(`${baseUrl}/checkout`, this._buildCheckoutPayload(order, credential), {
				headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.tamara, type: Type.seamless, steps: Steps.createOrder },
			});

			const data = response.data || {};
			if (data.checkout_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: data.order_id });

				// Seamless (S2S): hand the Tamara checkout_url back to the merchant.
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: data.checkout_url,
				};
			}

			await this._persistCreateOrderFailure(order, 'CHECKOUT_FAILED', 'Tamara checkout session creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const errors = formatTamaraErrors(errBody, true);
			const errorCode =
				errBody.error_code || (Array.isArray(errBody.errors) && errBody.errors[0] && errBody.errors[0].error_code);
			const apiError = errors || errBody.message || e.message || 'Tamara order creation failed';
			console.error('Error in createOrder tamara_seamless', apiError);
			let source;
			const httpStatus = e.response?.status;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (httpStatus >= 400 && httpStatus < 500) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, errorCode || httpStatus || 'CREATE_ORDER_EXCEPTION', apiError, {
				source,
			});
			return this._errorRender('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const headers = { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' };
			const callback = order.callbackdata || {};

			// 1) Customer abandoned on the Tamara page — no acquirer call needed.
			if (String(callback.paymentStatus || '').toLowerCase() === TAMARA_CANCEL_RETURN_MARKER) {
				return this._statusFailure('CANCELED', 'Payment cancelled by customer on Tamara page', order, {
					source: FAILURE_SOURCES.USER,
					code: 'CANCELED',
					message: 'Payment cancelled by customer on Tamara page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const tamaraOrderId = callback.orderId || order.temp_order_id || order.acquirer_transaction_id;
			if (!tamaraOrderId) {
				return this._statusFailure('FAILED', 'No Tamara order reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Tamara order reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 2) Authorise the order on the success return (TODO(go-live): confirm
			// this service owns the authorise step vs Tamara auto-authorising).
			if (!order.acquirer_transaction_id) {
				await axios.post(
					`${baseUrl}/orders/${tamaraOrderId}/authorise`,
					{},
					{
						headers,
						metadata: { reqId, order, name: AcqName.tamara, type: Type.seamless, steps: Steps.statusCheck },
					}
				);
			}

			// 3) Read the authoritative order status.
			const response = await axios.get(`${baseUrl}/orders/${tamaraOrderId}`, {
				headers,
				metadata: { reqId, order, name: AcqName.tamara, type: Type.seamless, steps: Steps.statusCheck },
			});
			const tamaraOrder = response.data || {};
			const status = String(tamaraOrder.status || '').toLowerCase();
			const isSuccess = TAMARA_SUCCESS_STATUSES.includes(status);

			if (isSuccess) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: tamaraOrderId });
			}

			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyTamaraFailure(tamaraOrder));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: tamaraOrder.status,
					payment_ref: tamaraOrder.order_reference_id || order.trans_id,
					payment_id: tamaraOrder.order_id || tamaraOrderId,
					raw_response: tamaraOrder,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Tamara statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Tamara status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const tamaraOrderId = order.acquirer_transaction_id;
			if (!tamaraOrderId) {
				throw new Error('Unable to resolve Tamara order id for refund');
			}

			// common.js maps TAMARA_SL → cents/100 decimal; Tamara expects a
			// decimal string amount (TODO(go-live): confirm simplified vs
			// per-capture refund endpoint).
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.tamara, Type.seamless);
			const response = await axios.post(
				`${baseUrl}/payments/simplified-refund/${tamaraOrderId}`,
				{ total_amount: { amount: String(convertedAmount), currency: (order.curr_code || '').toUpperCase() } },
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.tamara, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const data = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: data.refund_id || order.trans_id,
				payment_id: tamaraOrderId,
				raw_response: data,
			};
		} catch (err) {
			console.error('Tamara refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			const errors = formatTamaraErrors(errBody, true);
			return {
				success: false,
				message: errors || errBody.message || err.message,
				error_code: errBody.error_code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Tamara order-status notifications. The payload is HMAC-signed
	 * (header + secret = credential.NOTIFICATION_TOKEN); an unverified payload
	 * fails closed. The caller must re-confirm via statusCheck before
	 * fulfilment (TODO(go-live): confirm signature header + secret).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.data || body;
			const paymentId = payload.order_id || body.order_id || query.order_id || '';
			const eventType = String(body.event_type || query.event_type || payload.event_type || '').toLowerCase();
			const status = String(payload.order_status || payload.status || eventType || '').toLowerCase();

			// Verify the notification signature before trusting it.
			if (!this._verifySignature(webhookData, credential)) {
				return {
					success: false,
					data: {
						status_code: 'INVALID_SIGNATURE',
						payment_ref: payload.order_reference_id || '',
						payment_id: paymentId,
						raw_response: body,
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'INVALID_SIGNATURE',
							message: 'Tamara webhook signature verification failed',
							step: FAILURE_STEPS.WEBHOOK,
						}),
					},
				};
			}

			const isSuccess = TAMARA_WEBHOOK_SUCCESS_EVENTS.includes(eventType) || TAMARA_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && status) {
				const failureInput = classifyTamaraFailure({ ...payload, status });
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.order_reference_id || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Tamara webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeader(credential) {
		return `Bearer ${credential.API_TOKEN}`;
	}

	/**
	 * Builds the Tamara checkout payload. Amounts are DECIMAL STRINGS in major
	 * units (e.g. "499.00"), never minor units. The single synthesised line
	 * item must sum to total_amount.
	 */
	_buildCheckoutPayload(order, credential) {
		const amount = Number(order.amount).toFixed(2);
		const currency = (order.curr_code || '').toUpperCase();
		const billing = order.billing_details || {};
		const [firstName, ...rest] = String(billing.name || '')
			.trim()
			.split(/\s+/);
		const lastName = rest.join(' ') || firstName || '';
		const description = order.ord_title || order.desc || order.trans_id;
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		return {
			order_reference_id: order.trans_id,
			total_amount: { amount, currency },
			description,
			country_code: (credential.COUNTRY_CODE || billing.country || 'SA').toUpperCase(),
			payment_type: 'PAY_BY_INSTALMENTS',
			instalments: null,
			items: [
				{
					name: description,
					type: 'Digital',
					reference_id: order.trans_id,
					sku: order.trans_id,
					quantity: 1,
					unit_price: { amount, currency },
					total_amount: { amount, currency },
				},
			],
			consumer: {
				first_name: firstName || 'Customer',
				last_name: lastName || 'Customer',
				phone_number: billing.phone || '',
				email: billing.email || '',
			},
			shipping_address: {
				first_name: firstName || 'Customer',
				last_name: lastName || 'Customer',
				line1: billing.address || 'N/A',
				city: billing.city || 'N/A',
				country_code: (credential.COUNTRY_CODE || billing.country || 'SA').toUpperCase(),
			},
			merchant_url: {
				success: `${responseUrl}?paymentStatus=approved`,
				failure: `${responseUrl}?paymentStatus=failure`,
				cancel: `${responseUrl}?paymentStatus=canceled`,
				notification: `${responseUrl}?paymentStatus=notification`,
			},
		};
	}

	/**
	 * Verifies the Tamara notification HMAC-SHA256 signature. Fails closed on a
	 * missing secret/header or a mismatch (TODO(go-live): confirm the exact
	 * signature header name and encoding).
	 */
	_verifySignature(webhookData, credential) {
		try {
			const secret = credential?.NOTIFICATION_TOKEN;
			if (!secret) {
				return false;
			}
			const headers = webhookData?.headers || {};
			const signature = headers['tamara-hmac-sha256'] || headers['x-tamara-signature'] || '';
			if (!signature) {
				return false;
			}
			const rawBody =
				typeof webhookData?.rawBody === 'string' ? webhookData.rawBody : JSON.stringify(webhookData?.body || {});
			const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
			const provided = Buffer.from(String(signature));
			const computed = Buffer.from(expected);
			return provided.length === computed.length && crypto.timingSafeEqual(provided, computed);
		} catch (_e) {
			return false;
		}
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
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Tamara createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { TamaraSeamlessClient };
