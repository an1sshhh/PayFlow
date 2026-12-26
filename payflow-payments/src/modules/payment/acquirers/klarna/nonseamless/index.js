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

// Klarna BNPL non-seamless client (Hosted Payment Page).
//
// Flow (two-step): 1) create a payment session (POST /payments/v1/sessions),
// 2) create an HPP session (POST /hpp/v1/sessions) pointing at the payment
// session → redirect the customer to `redirect_url`. Klarna returns the
// customer to our response URL; on success the HPP success URL carries an
// `authorization_token`, which statusCheck exchanges for a Klarna order
// (POST /payments/v1/authorizations/{token}/order). Thereafter status is read
// from Order Management (GET /ordermanagement/v1/orders/{order_id}).
// Klarna is BNPL — there is NO raw card entry, so no seamless variant exists.
//
// TODO(go-live) — built from public Klarna docs, verify against the live
// merchant account before enabling:
// - BASE_URL region: EU `https://api.klarna.com`, NA `https://api-na.klarna.com`,
//   playground `https://api.playground.klarna.com` (credential.BASE_URL).
// - Auth: Basic base64(USERNAME:PASSWORD) — the Klarna API key pair
//   (username = UUID, password = shared secret). Never log PASSWORD.
// - Amounts are MINOR units (cents) and `order_lines` are REQUIRED on both the
//   payment session and the authorization→order call (sum must equal
//   order_amount). purchase_country / locale sourcing must be confirmed.
// - HPP merchant_urls `{{authorization_token}}` / `{{session_id}}`
//   placeholders: confirm Klarna substitutes them on redirect back.
// - authorization_token → create-order step (statusCheck path 2) is
//   go-live-critical: confirm this service (not the merchant) performs it,
//   and confirm the exact status source (HPP session status COMPLETED vs
//   Order Management AUTHORIZED/CAPTURED).
// - Refunds go through Order Management (POST
//   /ordermanagement/v1/orders/{order_id}/refunds, 201 + Refund-Id header);
//   requires the order to be captured.
// - Webhooks: Klarna push notifications carry no HMAC signature — status must
//   be confirmed by re-reading the order (statusCheck) before fulfilment.

const DEFAULT_BASE_URL = 'https://api.klarna.com';

// Order Management order statuses that count as paid.
const KLARNA_OM_SUCCESS_STATUSES = ['AUTHORIZED', 'CAPTURED', 'PART_CAPTURED'];
// HPP session statuses.
const KLARNA_HPP_SUCCESS_STATUSES = ['COMPLETED'];
// Statuses that mean the customer abandoned/cancelled on the Klarna page.
const KLARNA_USER_CANCEL_STATUSES = ['CANCELLED', 'BACK'];
// Return-URL markers set on the HPP cancel/back merchant_urls.
const KLARNA_CANCEL_RETURN_MARKERS = ['CANCEL', 'BACK'];
// Klarna error codes that indicate a bad request from our side.
const KLARNA_VALIDATION_ERROR_CODES = ['BAD_VALUE', 'MISSING_FIELD', 'VALIDATION_ERROR', 'UNSUPPORTED_MEDIA_TYPE'];

/**
 * Classifies a non-success Klarna payload (Order Management order, HPP
 * session, authorization→order response, error body, or webhook event).
 * Cancellation/back on the hosted page maps to USER, a fraud rejection
 * (fraud_status REJECTED or FRAUD_RISK_* events) maps to RISK, Klarna
 * validation error codes map to OUR_END, everything else is an ACQUIRER
 * decline. BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - Klarna response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyKlarnaFailure(payload = {}) {
	const status = String(payload.status || payload.event_type || '').toUpperCase();
	const fraudStatus = String(payload.fraud_status || '').toUpperCase();
	const errorMessages = Array.isArray(payload.error_messages) ? payload.error_messages.join('; ') : null;
	const code = payload.error_code || payload.fraud_status || payload.status || payload.event_type || null;
	let source;
	let message;
	if (KLARNA_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Klarna page';
	} else if (fraudStatus === 'REJECTED' || /^FRAUD_RISK_(REJECTED|STOPPED)$/.test(status)) {
		source = FAILURE_SOURCES.RISK;
		message = errorMessages || 'Order rejected by Klarna fraud assessment';
	} else if (KLARNA_VALIDATION_ERROR_CODES.includes(payload.error_code)) {
		source = FAILURE_SOURCES.OUR_END;
		message = errorMessages || `Klarna request validation failed (${payload.error_code})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = errorMessages || `Klarna payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class KlarnaNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.klarna, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { USERNAME, PASSWORD } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!USERNAME || !PASSWORD) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Klarna credentials');
			return this._createErrorResponse('Klarna configuration error');
		}

		try {
			// 1) Create the Klarna payment session (amounts in minor units,
			// order_lines required).
			const sessionResponse = await axios.post(
				`${baseUrl}/payments/v1/sessions`,
				this._buildPaymentPayload(order, credential),
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.klarna, type: Type.nonseamless, steps: Steps.createOrder },
				}
			);

			const sessionId = sessionResponse.data?.session_id;
			if (!sessionId) {
				await this._persistCreateOrderFailure(order, 'SESSION_FAILED', 'Klarna payment session creation failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._createErrorResponse('Payment processing error');
			}

			// 2) Create the HPP session over the payment session. The
			// {{authorization_token}} / {{session_id}} placeholders are substituted
			// by Klarna on redirect back (TODO(go-live): verify).
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const hppPayload = {
				payment_session_url: `${baseUrl}/payments/v1/sessions/${sessionId}`,

				merchant_urls: {
					success: `${responseUrl}?status=success&sid=${sessionId}`,
					cancel: `${responseUrl}?status=cancel&sid=${sessionId}&klarna_status=cancel`,
					back: `${responseUrl}?status=back&sid=${sessionId}&klarna_status=back`,
					failure: `${responseUrl}?status=failure&sid=${sessionId}`,
					error: `${responseUrl}?status=error&sid=${sessionId}`,
				},
				options: { place_order_mode: 'PLACE_ORDER' },
			};
			const hppResponse = await axios.post(`${baseUrl}/hpp/v1/sessions`, hppPayload, {
				headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.klarna, type: Type.nonseamless, steps: Steps.createOrder },
			});
			const hpp = hppResponse.data || {};
			if (hpp.redirect_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: sessionId, temp_hpp_id: hpp.session_id || '' });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: hpp.redirect_url,
						form_fields: { session_id: sessionId, hpp_session_id: hpp.session_id || '' },
						method: 'GET',
					},
					acquirer_type: `${AcqName.klarna}_${Type.nonseamless}`,
				};
			}

			await this._persistCreateOrderFailure(order, 'HPP_SESSION_FAILED', 'Klarna HPP session creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const errorMessages = Array.isArray(errBody.error_messages) ? errBody.error_messages.join('; ') : null;
			const apiError = errorMessages || e.message || 'Klarna order creation failed';
			console.error('Error in createOrder klarna_nonseamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (KLARNA_VALIDATION_ERROR_CODES.includes(errBody.error_code)) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, errBody.error_code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const headers = { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' };
			const callback = order.callbackdata || {};

			// Customer abandoned on the Klarna page — no acquirer call needed.
			if (KLARNA_CANCEL_RETURN_MARKERS.includes(String(callback.klarna_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Klarna page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.klarna_status).toUpperCase(),
					message: 'Payment cancelled by customer on Klarna page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 1) Klarna order already created — read it from Order Management.
			if (order.acquirer_transaction_id) {
				const response = await axios.get(`${baseUrl}/ordermanagement/v1/orders/${order.acquirer_transaction_id}`, {
					headers,
					metadata: { reqId, order, name: AcqName.klarna, type: Type.nonseamless, steps: Steps.statusCheck },
				});
				const klarnaOrder = response.data || {};
				const isSuccess = KLARNA_OM_SUCCESS_STATUSES.includes(klarnaOrder.status);
				let failureDetails = {};
				if (!isSuccess) {
					failureDetails = toStatusFailureFields(classifyKlarnaFailure(klarnaOrder));
				}
				return {
					success: isSuccess,
					data: {
						status: true,
						status_code: klarnaOrder.status,
						payment_ref: klarnaOrder.merchant_reference1 || order.trans_id,
						payment_id: klarnaOrder.order_id || order.acquirer_transaction_id,
						raw_response: klarnaOrder,
						...failureDetails,
					},
				};
			}

			// 2) HPP success return carries an authorization_token — exchange it
			// for a Klarna order (TODO(go-live): confirm this service owns this
			// step and the payload matches the payment session exactly).
			const authorizationToken = callback.authorization_token;
			if (authorizationToken && authorizationToken !== '{{authorization_token}}') {
				const response = await axios.post(
					`${baseUrl}/payments/v1/authorizations/${authorizationToken}/order`,
					this._buildPaymentPayload(order, credential),
					{
						headers,
						metadata: { reqId, order, name: AcqName.klarna, type: Type.nonseamless, steps: Steps.statusCheck },
					}
				);
				const created = response.data || {};
				const fraudStatus = String(created.fraud_status || '').toUpperCase();
				if (created.order_id && fraudStatus !== 'REJECTED') {
					await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: created.order_id });
					return {
						success: true,
						data: {
							status: true,
							status_code: created.fraud_status || 'AUTHORIZED',
							payment_ref: order.trans_id,
							payment_id: created.order_id,
							raw_response: created,
						},
					};
				}
				return {
					success: false,
					data: {
						status: true,
						status_code: created.fraud_status || 'REJECTED',
						payment_ref: order.trans_id,
						payment_id: created.order_id || '',
						raw_response: created,
						...toStatusFailureFields(classifyKlarnaFailure(created)),
					},
				};
			}

			// 3) Fall back to the HPP session status — use the HPP session ID from
			// the callback (if Klarna substituted it in production) or from the order
			// record (persisted during createOrder).
			const hppId = callback.hpp_sid && callback.hpp_sid !== '{{session_id}}' ? callback.hpp_sid : order.temp_hpp_id;
			if (hppId) {
				const response = await axios.get(`${baseUrl}/hpp/v1/sessions/${hppId}`, {
					headers,
					metadata: { reqId, order, name: AcqName.klarna, type: Type.nonseamless, steps: Steps.statusCheck },
				});
				const session = response.data || {};
				const isSuccess = KLARNA_HPP_SUCCESS_STATUSES.includes(session.status);
				let failureDetails = {};
				if (!isSuccess) {
					failureDetails = toStatusFailureFields(classifyKlarnaFailure(session));
				}
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: session.order_id });

				return {
					success: isSuccess,
					data: {
						status: true,
						status_code: session.status,
						payment_ref: order.trans_id,
						payment_id: session.order_id || session.session_id || '',
						raw_response: session,
						...failureDetails,
					},
				};
			}

			return this._statusFailure('FAILED', 'No Klarna payment reference received', order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'NO_RESPONSE_DATA',
				message: 'No Klarna authorization token or session reference received',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		} catch (error) {
			console.error('Klarna statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Klarna status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const klarnaOrderId = order.acquirer_transaction_id;
			if (!klarnaOrderId) {
				throw new Error('Unable to resolve Klarna order id for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.klarna, Type.nonseamless);
			const response = await axios.post(
				`${baseUrl}/ordermanagement/v1/orders/${klarnaOrderId}/refunds`,
				{ refunded_amount: convertedAmount, description: `Refund for ${order.trans_id}` },
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.klarna, type: Type.nonseamless, steps: Steps.refundOrder },
				}
			);

			// Klarna answers 201 Created with a Refund-Id header and an empty body.
			const refundId = response.headers?.['refund-id'] || null;
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: refundId || order.trans_id,
				payment_id: klarnaOrderId,
				raw_response: response.data || { refund_id: refundId },
			};
		} catch (err) {
			console.error('Klarna refund error:', err, err.response?.data || err.message);
			const errBody = err.response?.data || {};
			const errorMessages = Array.isArray(errBody.error_messages) ? errBody.error_messages.join('; ') : null;
			return {
				success: false,
				message: errorMessages || err.message,
				error_code: errBody.error_code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Klarna push notifications (fraud events FRAUD_RISK_ACCEPTED /
	 * FRAUD_RISK_REJECTED / FRAUD_RISK_STOPPED, or order/HPP status pushes).
	 * Klarna pushes carry no HMAC signature — the caller must confirm via
	 * statusCheck before fulfilment (TODO(go-live)).
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.order || body;
			const paymentId = payload.order_id || body.order_id || query.order_id || '';
			const eventType = String(body.event_type || query.event_type || payload.event_type || '').toUpperCase();
			const status = String(payload.status || payload.fraud_status || eventType || '').toUpperCase();
			const isSuccess =
				eventType === 'FRAUD_RISK_ACCEPTED' ||
				KLARNA_OM_SUCCESS_STATUSES.includes(status) ||
				KLARNA_HPP_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && status) {
				const failureInput = classifyKlarnaFailure({ ...payload, event_type: eventType || undefined });
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.merchant_reference1 || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Klarna webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeader(credential) {
		return 'Basic ' + Buffer.from(`${credential.USERNAME}:${credential.PASSWORD}`).toString('base64');
	}

	/**
	 * Builds the Klarna payments payload (session create and
	 * authorization→order share the same shape). Amounts are minor units and
	 * order_lines totals must equal order_amount.
	 */
	_buildPaymentPayload(order, credential) {
		const amountMinor = Math.round(Number(order.amount) * 100);
		const billing = order.billing_details || {};
		return {
			purchase_country: (credential.PURCHASE_COUNTRY || billing.country || 'DE').toUpperCase(),
			purchase_currency: (order.curr_code || '').toUpperCase(),
			locale: credential.LOCALE || 'en-GB',
			order_amount: amountMinor,
			order_lines: [
				{
					name: order.ord_title || order.desc || order.trans_id,
					quantity: 1,
					unit_price: amountMinor,
					total_amount: amountMinor,
					tax_rate: 0,
					total_tax_amount: 0,
				},
			],
			merchant_reference1: order.trans_id,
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
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Klarna createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { KlarnaNonSeamlessClient };
