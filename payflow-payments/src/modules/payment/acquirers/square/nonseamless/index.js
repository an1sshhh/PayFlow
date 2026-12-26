const crypto = require('crypto');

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

// Square hosted-checkout (Payment Links) non-seamless client.
//
// Flow: create a Payment Link (`POST /v2/online-checkout/payment-links`) →
// redirect the customer to `payment_link.url` (Square-hosted page) → Square
// redirects back to our response URL → statusCheck reads the Square Order
// (`GET /v2/orders/{order_id}`) saved as `temp_order_id`. Refunds go through
// `POST /v2/refunds` against the payment id. Webhooks are HMAC-SHA256 signed
// over `notificationUrl + rawBody`, base64-encoded, in the
// `x-square-hmacsha256-signature` header.
//
// Square is tokenization-only for card entry (Payments API needs a Web
// Payments SDK `source_id` nonce, never a raw PAN) — so there is deliberately
// NO seamless client for Square.
//
// TODO(go-live): verify against the merchant's Square account —
// - BASE_URL: sandbox `https://connect.squareupsandbox.com`, prod
//   `https://connect.squareup.com` (set via credential.BASE_URL).
// - Credentials: ACCESS_TOKEN (Bearer), LOCATION_ID (payment link
//   location), SIGNATURE_KEY (webhook subscription signature key),
//   NOTIFICATION_URL (exact webhook subscription URL — HMAC input).
// - `Square-Version` header pin (credential.SQUARE_VERSION overrides the
//   default below).
// - `price_money.amount` is MINOR units (cents); this client converts from
//   the major-unit `order.amount` with `Math.round(amount * 100)` — confirm
//   handling for zero-decimal currencies (e.g. JPY) if enabled.
// - Statuses: Square Order `state` OPEN|COMPLETED|CANCELED; payment `status`
//   APPROVED|COMPLETED|CANCELED|FAILED.

const DEFAULT_BASE_URL = 'https://connect.squareup.com';
const DEFAULT_SQUARE_VERSION = '2025-01-23';

// Square order states / payment statuses that indicate money was taken (or
// authorised) successfully.
const SQUARE_SUCCESS_STATUSES = ['COMPLETED', 'APPROVED'];

/**
 * Classifies a non-success Square payload (order state, payment status or an
 * `errors[]` array from the Square API). Customer cancellation on the hosted
 * page ('CANCELED') maps to USER; everything else is an ACQUIRER failure with
 * Square's `errors[].code` / `errors[].detail` when present. Step is '3DS'
 * when the failure text is authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} payload - Square order/payment/error payload ({ state, status, errors })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifySquareFailure(payload = {}) {
	const errors = Array.isArray(payload.errors) ? payload.errors : [];
	const firstError = errors[0] || {};
	const state = String(payload.state || payload.status || '').toUpperCase();
	const code = firstError.code || state || null;
	const acquirerText = firstError.detail || null;
	const is3ds = /3-?d(s|\s?secure)|authenticat|verification/i.test(acquirerText || code || '');
	let source;
	let message;
	if (state === 'CANCELED') {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Square page';
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = acquirerText || `Square payment failed (${code || 'FAILED'})`;
	}
	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = FAILURE_STEPS.AUTHORIZATION;
	}
	return { source, code, message, step };
}

class SquareNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.square, Type.nonseamless);
	}

	_headers(credential) {
		return {
			Authorization: `Bearer ${credential.ACCESS_TOKEN}`,
			'Square-Version': credential.SQUARE_VERSION || DEFAULT_SQUARE_VERSION,
			'Content-Type': 'application/json',
		};
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { ACCESS_TOKEN, LOCATION_ID } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!ACCESS_TOKEN || !LOCATION_ID) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Square credentials');
			return this._createErrorResponse('Square configuration error');
		}

		try {
			const payload = {
				idempotency_key: order.trans_id,
				quick_pay: {
					name: order.ord_title || order.desc || order.trans_id,
					price_money: {
						// Square price_money.amount is MINOR units (cents) — order.amount is major.
						amount: Math.round(Number(order.amount) * 100),
						currency: (order.curr_code || '').toUpperCase(),
					},
					location_id: LOCATION_ID,
				},
				checkout_options: {
					redirect_url: `${appUrl}/core/payment/response/${order._id}`,
				},
			};

			const response = await axios.post(`${baseUrl}/v2/online-checkout/payment-links`, payload, {
				headers: this._headers(credential),
				metadata: { reqId, order, name: AcqName.square, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const paymentLink = response.data?.payment_link || {};
			if (paymentLink.url && paymentLink.order_id) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: paymentLink.order_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: paymentLink.url,
						form_fields: { payment_link_id: paymentLink.id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.square}_${Type.nonseamless}`,
				};
			}

			const firstError = response.data?.errors?.[0] || {};
			await this._persistCreateOrderFailure(
				order,
				firstError.code || 'CREATE_PAYMENT_LINK_FAILED',
				firstError.detail || 'Square payment link creation failed',
				{ source: FAILURE_SOURCES.ACQUIRER }
			);
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const firstError = e.response?.data?.errors?.[0] || {};
			const apiError = firstError.detail || e.message || 'Square transaction creation failed';
			console.error('Error in createOrder square_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, firstError.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const squareOrderId = order.callbackdata?.order_id || order.temp_order_id;
			if (!squareOrderId) {
				return this._statusFailure('FAILED', 'No payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Square order id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/v2/orders/${squareOrderId}`, {
				headers: this._headers(credential),
				metadata: { reqId, order, name: AcqName.square, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const squareOrder = response.data?.order || {};
			const tender = squareOrder.tenders?.[0] || {};
			if (tender.payment_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: tender.payment_id });
			}

			const state = String(squareOrder.state || '').toUpperCase();
			const isSuccess = SQUARE_SUCCESS_STATUSES.includes(state);
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifySquareFailure(squareOrder));

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: state,
					payment_ref: order.trans_id,
					payment_id: tender.payment_id || squareOrder.id || '',
					raw_response: squareOrder,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Square statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Square status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const payload = {
				idempotency_key: crypto.randomUUID(),
				payment_id: order.acquirer_transaction_id,
				amount_money: {
					// refundAmount arrives in MINOR units; Square amount_money.amount is minor too.
					amount: Math.round(Number(refundAmount)),
					currency: (order.curr_code || '').toUpperCase(),
				},
			};

			const response = await axios.post(`${baseUrl}/v2/refunds`, payload, {
				headers: this._headers(credential),
				metadata: { reqId, order, name: AcqName.square, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const refund = response.data?.refund;
			if (refund && refund.status !== 'FAILED' && refund.status !== 'REJECTED') {
				return {
					success: true,
					status_code: refund.status,
					payment_ref: refund.id,
					payment_id: refund.payment_id || order.acquirer_transaction_id,
					raw_response: response.data,
				};
			}
			const firstError = response.data?.errors?.[0] || {};
			return {
				success: false,
				message: firstError.detail || refund?.status || 'Square refund failed',
				raw_response: response.data,
			};
		} catch (err) {
			const firstError = err.response?.data?.errors?.[0] || {};
			console.error('Square refund error:', firstError.detail || err.message);
			return { success: false, message: firstError.detail || err.message };
		}
	}

	/**
	 * Verifies a Square webhook: base64(HMAC-SHA256(notificationUrl + rawBody))
	 * keyed by the webhook subscription SIGNATURE_KEY, compared against the
	 * `x-square-hmacsha256-signature` header (length-checked before
	 * timingSafeEqual).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { SIGNATURE_KEY } = credential;
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const notificationUrl = credential.NOTIFICATION_URL || `${appUrl}/core/acquirer_webhook/square`;
			const signature = headers['x-square-hmacsha256-signature'] || webhookData.signature || '';

			let verified = false;
			if (SIGNATURE_KEY && signature) {
				const expected = crypto
					.createHmac('sha256', SIGNATURE_KEY)
					.update(`${notificationUrl}${rawBody}`)
					.digest('base64');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const payment = body.data?.object?.payment || {};
			const status = String(payment.status || '').toUpperCase();
			const isSuccess = SQUARE_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (verified && !isSuccess) {
				failureDetails = toStatusFailureFields(classifySquareFailure(payment));
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: status,
					payment_ref: payment.order_id || '',
					payment_id: payment.id || '',
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Square webhook error:', error.message);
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
			console.error('Failed to persist Square createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { SquareNonSeamlessClient };
