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

// Afterpay / Clearpay BNPL seamless (S2S) client.
//
// Afterpay is BNPL — there is NO raw card entry. In seamless (S2S) mode PayFlow
// creates the checkout server-to-server (POST /v2/checkouts) and hands the
// resulting `redirectCheckoutUrl` back to the merchant flow via the seamless
// response envelope (method:'get'); the customer is then sent to the Afterpay
// hosted checkout. Afterpay returns the customer to our redirectConfirmUrl
// (?status=SUCCESS) or redirectCancelUrl (?status=CANCELLED), appending
// `?orderToken=...` on return. statusCheck exchanges the orderToken for a
// payment via an immediate capture (POST /v2/payments/capture); thereafter
// status is read back from GET /v2/payments/{id}. statusCheck / refund /
// webhook / classifier are IDENTICAL to the non-seamless sibling.
//
// TODO(go-live) — built from public Afterpay/Clearpay docs, verify against the
// live merchant account before enabling:
// - Confirm the seamless response envelope against createSeamlessPayment()
//   (modules/order/service.js) and processSeamlessPaymentS2S()
//   (modules/payment/service.js).
// - BASE_URL region: sandbox `https://global-api-sandbox.afterpay.com`,
//   prod `https://global-api.afterpay.com` (credential.BASE_URL).
// - Auth: Basic base64(MERCHANT_ID:SECRET_KEY) — credential.MERCHANT_ID +
//   credential.SECRET_KEY. Never log SECRET_KEY.
// - MONEY: Afterpay amounts are DECIMAL STRINGS in MAJOR units (e.g.
//   { amount: "49.90", currency: "USD" }), NOT minor units — do NOT multiply
//   by 100. Refund amounts go through convertRefundAmount (common.js maps
//   AFTERPAY_SL to divide cents by 100 → decimal); confirm this mapping.
// - Capture model: this client uses immediate (auth+capture) capture on
//   orderToken return. Confirm whether the account is configured for deferred
//   auth (POST /v2/payments/auth then /v2/payments/{id}/capture) instead.
// - Return-URL markers: redirectConfirmUrl carries ?status=SUCCESS and
//   redirectCancelUrl ?status=CANCELLED; Afterpay appends ?orderToken=... on
//   the confirm return. Confirm the exact query-param names on the live account.
// - Webhooks: Afterpay does NOT push transactional webhooks by default. The
//   webhook handler below is defensive only — confirm whether webhooks are
//   enabled for the account and always re-verify via statusCheck before
//   fulfilment.

const DEFAULT_BASE_URL = 'https://global-api-sandbox.afterpay.com';

// Payment / capture statuses that count as paid.
const AFTERPAY_SUCCESS_STATUSES = ['APPROVED', 'CAPTURED'];
// Statuses / return markers that mean the customer abandoned on the Afterpay page.
const AFTERPAY_CANCEL_RETURN_MARKERS = ['CANCELLED'];
// Afterpay error codes that indicate a bad request from our side.
const AFTERPAY_VALIDATION_ERROR_CODES = ['invalid_object', 'amount_error'];

/**
 * Classifies a non-success Afterpay payload (payment, capture response, error
 * body, or webhook event). A cancel return maps to USER, Afterpay validation
 * error codes map to OUR_END, a DECLINED payment or anything else is an
 * ACQUIRER decline. BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - Afterpay response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAfterpayFailure(payload = {}) {
	const status = String(payload.status || payload.paymentState || '').toUpperCase();
	const errorCode = payload.errorCode || null;
	const code = errorCode || payload.status || payload.paymentState || null;
	let source;
	let message;
	if (AFTERPAY_CANCEL_RETURN_MARKERS.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Afterpay page';
	} else if (AFTERPAY_VALIDATION_ERROR_CODES.includes(errorCode)) {
		source = FAILURE_SOURCES.OUR_END;
		message = payload.message || `Afterpay request validation failed (${errorCode})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = payload.message || `Afterpay payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class AfterpaySeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.afterpay, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { MERCHANT_ID, SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!MERCHANT_ID || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Afterpay credentials');
			return this._errorRender('Afterpay configuration error');
		}

		try {
			// Create the Afterpay checkout (amount is a DECIMAL STRING, not minor units).
			const response = await axios.post(`${baseUrl}/v2/checkouts`, this._buildPaymentPayload(order), {
				headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.afterpay, type: Type.seamless, steps: Steps.createOrder },
			});

			const checkout = response.data || {};
			if (checkout.token && checkout.redirectCheckoutUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: checkout.token });

				// Hand the Afterpay hosted-checkout URL back via the seamless envelope.
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: checkout.redirectCheckoutUrl,
				};
			}

			await this._persistCreateOrderFailure(order, 'CHECKOUT_FAILED', 'Afterpay checkout creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.message || e.message || 'Afterpay order creation failed';
			console.error('Error in createOrder afterpay_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (AFTERPAY_VALIDATION_ERROR_CODES.includes(errBody.errorCode)) {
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

			// Customer cancelled on the Afterpay page — no acquirer call needed.
			if (AFTERPAY_CANCEL_RETURN_MARKERS.includes(String(callback.status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Afterpay page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.status).toUpperCase(),
					message: 'Payment cancelled by customer on Afterpay page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 1) Payment already captured — read it back from the payments resource.
			if (order.acquirer_transaction_id) {
				const response = await axios.get(`${baseUrl}/v2/payments/${order.acquirer_transaction_id}`, {
					headers,
					metadata: { reqId, order, name: AcqName.afterpay, type: Type.seamless, steps: Steps.statusCheck },
				});
				const payment = response.data || {};
				const status = String(payment.status || payment.paymentState || '').toUpperCase();
				const isSuccess = AFTERPAY_SUCCESS_STATUSES.includes(status);
				let failureDetails = {};
				if (!isSuccess) {
					failureDetails = toStatusFailureFields(classifyAfterpayFailure(payment));
				}
				return {
					success: isSuccess,
					data: {
						status: true,
						status_code: payment.status || payment.paymentState,
						payment_ref: payment.merchantReference || order.trans_id,
						payment_id: payment.id || order.acquirer_transaction_id,
						raw_response: payment,
						...failureDetails,
					},
				};
			}

			// 2) Confirm return carries an orderToken — capture it immediately
			// (auth+capture). On success persist the payment id (TODO(go-live):
			// confirm immediate vs deferred capture for the account).
			const orderToken = callback.orderToken;
			if (orderToken) {
				const response = await axios.post(
					`${baseUrl}/v2/payments/capture`,
					{ token: orderToken, merchantReference: order.trans_id },
					{
						headers,
						metadata: { reqId, order, name: AcqName.afterpay, type: Type.seamless, steps: Steps.statusCheck },
					}
				);
				const captured = response.data || {};
				const status = String(captured.status || captured.paymentState || '').toUpperCase();
				if (captured.id && AFTERPAY_SUCCESS_STATUSES.includes(status)) {
					await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: captured.id });
					return {
						success: true,
						data: {
							status: true,
							status_code: captured.status || captured.paymentState,
							payment_ref: captured.merchantReference || order.trans_id,
							payment_id: captured.id,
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
						payment_id: captured.id || '',
						raw_response: captured,
						...toStatusFailureFields(classifyAfterpayFailure(captured)),
					},
				};
			}

			return this._statusFailure('FAILED', 'No Afterpay payment reference received', order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'NO_RESPONSE_DATA',
				message: 'No Afterpay order token or payment reference received',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		} catch (error) {
			console.error('Afterpay statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Afterpay status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.acquirer_transaction_id;
			if (!paymentId) {
				throw new Error('Unable to resolve Afterpay payment id for refund');
			}

			// TODO(go-live): Afterpay refund amount is a DECIMAL STRING (major
			// units). common.js maps AFTERPAY_SL to divide cents by 100 → decimal;
			// String() it into the { amount, currency } object.
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.afterpay, Type.seamless);
			const currency = (order.curr_code || '').toUpperCase();
			const response = await axios.post(
				`${baseUrl}/v2/payments/${paymentId}/refund`,
				{ amount: { amount: String(convertedAmount), currency }, merchantReference: order.trans_id },
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.afterpay, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const refund = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: refund.refundId || order.trans_id,
				payment_id: paymentId,
				raw_response: refund,
			};
		} catch (err) {
			console.error('Afterpay refund error:', err.response?.data || err.message);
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
	 * Handles Afterpay notifications defensively. Afterpay does not push
	 * transactional webhooks by default — the caller must confirm via
	 * statusCheck before fulfilment (TODO(go-live): confirm webhook availability).
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.data || body;
			const paymentId = payload.id || body.id || query.id || '';
			const status = String(payload.status || payload.paymentState || '').toUpperCase();
			const isSuccess = AFTERPAY_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && status) {
				const failureInput = classifyAfterpayFailure(payload);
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
			console.error('Afterpay webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeader(credential) {
		return 'Basic ' + Buffer.from(`${credential.MERCHANT_ID}:${credential.SECRET_KEY}`).toString('base64');
	}

	/**
	 * Builds the Afterpay checkout payload.
	 * TODO(go-live): Afterpay amounts are DECIMAL STRINGS in MAJOR units (e.g.
	 * "49.90"), NOT minor units — build them with `Number().toFixed(2)`, do NOT
	 * multiply by 100.
	 */
	_buildPaymentPayload(order) {
		const amount = Number(order.amount).toFixed(2);
		const currency = (order.curr_code || '').toUpperCase();
		const billing = order.billing_details || {};
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		return {
			amount: { amount, currency },
			consumer: {
				givenNames: billing.name || billing.givenNames || '',
				email: billing.email || '',
			},
			merchant: {
				redirectConfirmUrl: `${responseUrl}?status=SUCCESS`,
				redirectCancelUrl: `${responseUrl}?status=CANCELLED`,
			},
			merchantReference: order.trans_id,
		};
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
			console.error('Failed to persist Afterpay createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { AfterpaySeamlessClient };
