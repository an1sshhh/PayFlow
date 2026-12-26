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

// Scalapay BNPL seamless (S2S) client.
//
// BNPL has NO raw-card entry, so "seamless" here does NOT mean card data on the
// PayFlow host page. The only difference from the non-seamless sibling is the
// createOrder response contract: instead of driving a browser redirect, this
// client creates the Scalapay order server-to-server and returns Scalapay's
// `checkoutUrl` to the merchant via the seamless envelope. statusCheck / refund
// / webhook / the failure classifier are IDENTICAL to the non-seamless sibling.
//
// Flow: 1) create an order (POST /v2/orders) → Scalapay returns a `token` and
// `checkoutUrl`; the merchant sends the customer there. Scalapay returns the
// customer to our redirectConfirmUrl (?status=SUCCESS) or redirectCancelUrl
// (?status=CANCELLED), appending `?orderToken=...` on return. statusCheck
// exchanges the orderToken for a payment via a capture (POST
// /v2/payments/capture); thereafter status is read back from GET
// /v2/payments/{token}. Scalapay's API mirrors Afterpay's.
//
// TODO(go-live) — built from public Scalapay docs (which mirror Afterpay),
// verify against the live merchant account before enabling:
// - Confirm the seamless response envelope against createSeamlessPayment()
//   (modules/order/service.js) and processSeamlessPaymentS2S()
//   (modules/payment/service.js) — this client returns { status, type,
//   action_url } and the callers must consume that shape.
// - BASE_URL region: sandbox `https://staging.api.scalapay.com`, prod
//   `https://api.scalapay.com` (credential.BASE_URL).
// - Auth: Bearer token — `Bearer ${credential.API_KEY}`. Never log API_KEY.
// - MONEY: Scalapay amounts are DECIMAL STRINGS in MAJOR units (e.g.
//   { amount: "49.90", currency: "EUR" }), NOT minor units — do NOT multiply
//   by 100. Refund amounts go through convertRefundAmount (common.js maps
//   SCALAPAY_SL to divide cents by 100 → decimal); confirm this mapping and
//   the required decimal precision per live merchant spec.
// - Capture model: this client captures the orderToken on confirm return.
//   Confirm whether the account is configured for deferred capture instead.
// - Return-URL markers: redirectConfirmUrl carries ?status=SUCCESS and
//   redirectCancelUrl ?status=CANCELLED; Scalapay appends ?orderToken=... on
//   the confirm return. Confirm the exact query-param names on the live account.
// - Webhooks: confirm whether Scalapay pushes order/payment updates for the
//   account and the signature scheme; the handler below is defensive only and
//   always re-verifies via statusCheck before fulfilment.

const DEFAULT_BASE_URL = 'https://staging.api.scalapay.com';

// Payment / capture statuses that count as paid.
const SCALAPAY_SUCCESS_STATUSES = ['APPROVED', 'CAPTURED'];
// Statuses / return markers that mean the customer abandoned on the Scalapay page.
const SCALAPAY_CANCEL_RETURN_MARKERS = ['CANCELLED'];
// Scalapay error codes that indicate a bad request from our side.
const SCALAPAY_VALIDATION_ERROR_CODES = ['invalid_object', 'amount_error', 'validation_error'];

/**
 * Classifies a non-success Scalapay payload (payment, capture response, error
 * body, or webhook event). A cancel return maps to USER, Scalapay validation
 * error codes map to OUR_END, a DECLINED payment or anything else is an
 * ACQUIRER decline. BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - Scalapay response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyScalapayFailure(payload = {}) {
	const status = String(payload.status || payload.paymentState || '').toUpperCase();
	const errorCode = payload.errorCode || null;
	const code = errorCode || payload.status || payload.paymentState || null;
	let source;
	let message;
	if (SCALAPAY_CANCEL_RETURN_MARKERS.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Scalapay page';
	} else if (SCALAPAY_VALIDATION_ERROR_CODES.includes(errorCode)) {
		source = FAILURE_SOURCES.OUR_END;
		message = payload.message || `Scalapay request validation failed (${errorCode})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = payload.message || `Scalapay payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class ScalapaySeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.scalapay, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Scalapay credentials');
			return this._errorRender('Scalapay configuration error');
		}

		try {
			// Create the Scalapay order (amount is a DECIMAL STRING, not minor units).
			const response = await axios.post(`${baseUrl}/v2/orders`, this._buildPaymentPayload(order), {
				headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.scalapay, type: Type.seamless, steps: Steps.createOrder },
			});

			const checkout = response.data || {};
			if (checkout.token && checkout.checkoutUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: checkout.token });

				// Seamless (S2S): return the Scalapay checkoutUrl to the merchant.
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: checkout.checkoutUrl,
				};
			}

			await this._persistCreateOrderFailure(order, 'ORDER_FAILED', 'Scalapay order creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.message || e.message || 'Scalapay order creation failed';
			console.error('Error in createOrder scalapay_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (SCALAPAY_VALIDATION_ERROR_CODES.includes(errBody.errorCode)) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, errBody.errorCode || 'CREATE_ORDER_EXCEPTION', apiError, {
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

			// Customer cancelled on the Scalapay page — no acquirer call needed.
			if (SCALAPAY_CANCEL_RETURN_MARKERS.includes(String(callback.status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Scalapay page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.status).toUpperCase(),
					message: 'Payment cancelled by customer on Scalapay page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 1) Payment already captured — read it back from the payments resource.
			if (order.acquirer_transaction_id) {
				const response = await axios.get(`${baseUrl}/v2/payments/${order.acquirer_transaction_id}`, {
					headers,
					metadata: { reqId, order, name: AcqName.scalapay, type: Type.seamless, steps: Steps.statusCheck },
				});
				const payment = response.data || {};
				const status = String(payment.status || payment.paymentState || '').toUpperCase();
				const isSuccess = SCALAPAY_SUCCESS_STATUSES.includes(status);
				let failureDetails = {};
				if (!isSuccess) {
					failureDetails = toStatusFailureFields(classifyScalapayFailure(payment));
				}
				return {
					success: isSuccess,
					data: {
						status: true,
						status_code: payment.status || payment.paymentState,
						payment_ref: payment.merchantReference || order.trans_id,
						payment_id: payment.token || order.acquirer_transaction_id,
						raw_response: payment,
						...failureDetails,
					},
				};
			}

			// 2) Confirm return carries an orderToken — capture it. On success
			// persist the token as the payment reference (TODO(go-live): confirm
			// immediate vs deferred capture for the account).
			const orderToken = callback.orderToken;
			if (orderToken) {
				const response = await axios.post(
					`${baseUrl}/v2/payments/capture`,
					{ token: orderToken, merchantReference: order.trans_id },
					{
						headers,
						metadata: { reqId, order, name: AcqName.scalapay, type: Type.seamless, steps: Steps.statusCheck },
					}
				);
				const captured = response.data || {};
				const status = String(captured.status || captured.paymentState || '').toUpperCase();
				if (captured.token && SCALAPAY_SUCCESS_STATUSES.includes(status)) {
					await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: captured.token });
					return {
						success: true,
						data: {
							status: true,
							status_code: captured.status || captured.paymentState,
							payment_ref: captured.merchantReference || order.trans_id,
							payment_id: captured.token,
							raw_response: captured,
						},
					};
				}
				return {
					success: false,
					data: {
						status: true,
						status_code: captured.status || captured.paymentState || 'DECLINED',
						payment_ref: captured.merchantReference || order.trans_id,
						payment_id: captured.token || '',
						raw_response: captured,
						...toStatusFailureFields(classifyScalapayFailure(captured)),
					},
				};
			}

			return this._statusFailure('FAILED', 'No Scalapay payment reference received', order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'NO_RESPONSE_DATA',
				message: 'No Scalapay order token or payment reference received',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		} catch (error) {
			console.error('Scalapay statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Scalapay status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentToken = order.acquirer_transaction_id;
			if (!paymentToken) {
				throw new Error('Unable to resolve Scalapay payment token for refund');
			}

			// TODO(go-live): Scalapay refund amount is a DECIMAL STRING (major
			// units). common.js maps SCALAPAY_SL to divide cents by 100 → decimal;
			// String() it into the { amount, currency } object.
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.scalapay, Type.seamless);
			const currency = (order.curr_code || '').toUpperCase();
			const response = await axios.post(
				`${baseUrl}/v2/payments/${paymentToken}/refund`,
				{ refundAmount: { amount: String(convertedAmount), currency }, merchantReference: order.trans_id },
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.scalapay, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const refund = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: refund.refundId || order.trans_id,
				payment_id: paymentToken,
				raw_response: refund,
			};
		} catch (err) {
			console.error('Scalapay refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			return {
				success: false,
				message: errBody.message || err.message,
				error_code: errBody.errorCode || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Scalapay notifications defensively. Confirm whether Scalapay
	 * pushes transactional webhooks for the account and the signature scheme —
	 * the caller must confirm via statusCheck before fulfilment (TODO(go-live)).
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.data || body;
			const paymentId = payload.token || body.token || query.token || '';
			const status = String(payload.status || payload.paymentState || '').toUpperCase();
			const isSuccess = SCALAPAY_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && status) {
				const failureInput = classifyScalapayFailure(payload);
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.merchantReference || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Scalapay webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeader(credential) {
		return `Bearer ${credential.API_KEY}`;
	}

	/**
	 * Builds the Scalapay order payload.
	 * TODO(go-live): Scalapay amounts are DECIMAL STRINGS in MAJOR units (e.g.
	 * "49.90"), NOT minor units — build them with `Number().toFixed(2)`, do NOT
	 * multiply by 100.
	 */
	_buildPaymentPayload(order) {
		const amount = Number(order.amount).toFixed(2);
		const currency = (order.curr_code || '').toUpperCase();
		const billing = order.billing_details || {};
		const shipping = order.shipping_details || billing;
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		const itemName = order.ord_title || order.desc || order.trans_id;
		return {
			totalAmount: { amount, currency },
			consumer: {
				givenNames: billing.givenNames || billing.name || '',
				surname: billing.surname || '',
				email: billing.email || '',
			},
			billing,
			shipping,
			items: [
				{
					name: itemName,
					category: 'general',
					quantity: 1,
					price: { amount, currency },
				},
			],
			merchantReference: order.trans_id,
			redirectConfirmUrl: `${responseUrl}?status=SUCCESS`,
			redirectCancelUrl: `${responseUrl}?status=CANCELLED`,
		};
	}

	_errorRender(errormsg) {
		return {
			status: false,
			type: viewTypes.RENDER,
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
			console.error('Failed to persist Scalapay createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { ScalapaySeamlessClient };
