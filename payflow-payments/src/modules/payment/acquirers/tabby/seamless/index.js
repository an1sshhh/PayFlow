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

// Tabby BNPL seamless (S2S) client (MENA / Gulf — UAE / KSA / Kuwait / etc.).
//
// Flow (server-to-server checkout, merchant-driven handoff): 1) POST
// /api/v2/checkout with the payment + buyer details → Tabby returns a checkout
// session with a scored list of `available_products`; when the session `status`
// is `created` and an installments product carries a `web_url`, we hand that
// installments `web_url` back to the merchant via the seamless envelope
// (method:'get') so the merchant drives the redirect. Tabby returns the customer
// to our response URL; statusCheck then reads the payment
// (GET /api/v2/payments/{id}) to confirm the outcome. Tabby is BNPL — there is
// NO raw card entry; "seamless" here means the S2S checkout create + web_url
// handoff rather than a hosted redirect page owned by PayFlow.
//
// MONEY: Tabby uses DECIMAL-STRING amounts (major units, 2 dp — e.g. "499.00"),
// NOT minor units. Never multiply by 100. Refund amounts go through
// convertRefundAmount(...) which is wired in common.js so TABBY_SL yields a
// cents/100 decimal; we stringify the result before sending.
//
// TODO(go-live) — built from public Tabby docs, verify against the live
// merchant account before enabling:
// - Confirm the seamless response envelope against createSeamlessPayment() and
//   processSeamlessPaymentS2S().
// - BASE_URL: `https://api.tabby.ai` (credential.BASE_URL). Confirm there is no
//   separate sandbox host (Tabby uses test vs live API keys on the same host).
// - Auth: `Bearer ${credential.SECRET_KEY}` (server/secret key). Never log
//   SECRET_KEY. credential.PUBLIC_KEY exists for client-side pre-scoring and is
//   NOT needed here. Confirm which key authorises checkout/payments/refunds.
// - Amounts are DECIMAL STRINGS (major units). The checkout `payment.amount`,
//   item `unit_price` and capture/refund `amount` must all match this format
//   and the item totals must equal `payment.amount`.
// - buyer_history / order_history improve approval rates — confirm the exact
//   fields and whether they are mandatory for the target market.
// - Capture: on AUTHORIZED, confirm whether Tabby auto-captures or requires an
//   explicit POST /api/v2/payments/{id}/captures. The capture here is
//   best-effort and must never flip an authorized payment to failed.
// - Webhooks: Tabby POSTs payment updates with an `X-Hook` style header —
//   confirm the signature/verification scheme. Until then, status MUST be
//   re-confirmed by re-reading the payment (statusCheck) before fulfilment.

const DEFAULT_BASE_URL = 'https://api.tabby.ai';

// Payment statuses that count as paid.
const TABBY_SUCCESS_STATUSES = ['AUTHORIZED', 'CLOSED'];
// Statuses that mean the customer abandoned/cancelled the Tabby flow.
const TABBY_USER_CANCEL_STATUSES = ['CANCELLED', 'CANCEL'];
// Return-URL markers set on the checkout cancel merchant_url.
const TABBY_CANCEL_RETURN_MARKERS = ['CANCEL'];
// Legitimate BNPL decline reasons (customer/order not eligible) — ACQUIRER, not
// our fault: https://docs.tabby.ai/#operation/postCheckout
const TABBY_BNPL_DECLINE_REASONS = ['not_available', 'order_amount_too_high', 'order_amount_too_low'];
// Tabby error types that indicate a bad request from our side.
const TABBY_VALIDATION_ERROR_TYPES = ['invalid_request', 'validation_error', 'bad_request', 'not_found'];

/**
 * Classifies a non-success Tabby payload (checkout session, payment object,
 * error body or webhook event). A customer cancel maps to USER; a Tabby
 * rejection (status REJECTED or a known BNPL rejection_reason) maps to ACQUIRER
 * — these are legitimate BNPL declines, not our fault; a Tabby validation
 * errorType maps to OUR_END; everything else is an ACQUIRER decline. BNPL has
 * no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - Tabby response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyTabbyFailure(payload = {}) {
	const status = String(payload.status || '').toUpperCase();
	const rejectionReason = String(
		payload.rejection_reason || payload.configuration?.rejection_reason || ''
	).toLowerCase();
	const errorType = String(payload.errorType || payload.error_type || '').toLowerCase();
	const code =
		payload.rejection_reason || payload.configuration?.rejection_reason || payload.errorType || payload.status || null;
	let source;
	let message;
	if (TABBY_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Tabby page';
	} else if (status === 'REJECTED' || TABBY_BNPL_DECLINE_REASONS.includes(rejectionReason)) {
		source = FAILURE_SOURCES.ACQUIRER;
		message = `Tabby BNPL declined (${rejectionReason || status || 'REJECTED'})`;
	} else if (TABBY_VALIDATION_ERROR_TYPES.includes(errorType)) {
		source = FAILURE_SOURCES.OUR_END;
		message = payload.error || `Tabby request validation failed (${errorType})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = payload.error || `Tabby payment failed (${status || code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class TabbySeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.tabby, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { SECRET_KEY, MERCHANT_CODE } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!SECRET_KEY || !MERCHANT_CODE) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Tabby credentials');
			return this._errorRender('Tabby configuration error');
		}

		try {
			// Create the Tabby checkout session (amounts are decimal strings).
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const response = await axios.post(
				`${baseUrl}/api/v2/checkout`,
				this._buildCheckoutPayload(order, credential, responseUrl),
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.tabby, type: Type.seamless, steps: Steps.createOrder },
				}
			);

			const data = response.data || {};
			const status = String(data.status || '').toLowerCase();

			// Session scored & created — hand the installments web_url back to the
			// merchant via the seamless envelope (merchant drives the redirect).
			if (status === 'created') {
				const installments = data.configuration?.available_products?.installments;
				const webUrl = Array.isArray(installments) ? installments.find((product) => product?.web_url)?.web_url : null;

				if (webUrl) {
					const paymentId = data.payment?.id || data.id;
					await Order.updateOne({ _id: order._id }, { temp_order_id: paymentId });

					return {
						status: true,
						type: viewTypes.POST_FORM,
						form: '',
						method: 'get',
						action_url: webUrl,
					};
				}

				await this._persistCreateOrderFailure(order, 'NO_WEB_URL', 'Tabby did not return a redirect URL', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._errorRender('Payment processing error');
			}

			// Session rejected — legitimate BNPL decline (ACQUIRER).
			if (status === 'rejected') {
				const failure = classifyTabbyFailure(data);
				await this._persistCreateOrderFailure(order, failure.code || 'REJECTED', failure.message, {
					source: failure.source,
				});
				return this._errorRender('Payment declined');
			}

			await this._persistCreateOrderFailure(
				order,
				data.status || 'CHECKOUT_FAILED',
				'Tabby checkout session creation failed',
				{
					source: FAILURE_SOURCES.ACQUIRER,
				}
			);
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.error || e.message || 'Tabby order creation failed';
			console.error('Error in createOrder tabby_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (TABBY_VALIDATION_ERROR_TYPES.includes(String(errBody.errorType || '').toLowerCase())) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, errBody.errorType || 'CREATE_ORDER_EXCEPTION', apiError, {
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

			// Customer abandoned on the Tabby page — no acquirer call needed.
			if (TABBY_CANCEL_RETURN_MARKERS.includes(String(callback.tabby_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Tabby page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.tabby_status).toUpperCase(),
					message: 'Payment cancelled by customer on Tabby page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const paymentId = order.acquirer_transaction_id || callback.payment_id;
			if (!paymentId) {
				return this._statusFailure('FAILED', 'No Tabby payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Tabby payment id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/api/v2/payments/${paymentId}`, {
				headers,
				metadata: { reqId, order, name: AcqName.tabby, type: Type.seamless, steps: Steps.statusCheck },
			});
			const payment = response.data || {};
			const status = String(payment.status || '').toUpperCase();
			const isSuccess = TABBY_SUCCESS_STATUSES.includes(status);

			if (isSuccess) {
				if (payment.id && order.acquirer_transaction_id !== payment.id) {
					await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: payment.id });
				}
				// On AUTHORIZED, capture the payment (TODO(go-live): confirm
				// auto-capture vs manual). Best-effort — never flips the outcome.
				if (status === 'AUTHORIZED') {
					await this._capturePayment(reqId, order, credential, payment, headers, baseUrl);
				}
				return {
					success: true,
					data: {
						status: true,
						status_code: status,
						payment_ref: payment.order?.reference_id || order.trans_id,
						payment_id: payment.id || paymentId,
						raw_response: payment,
					},
				};
			}

			return {
				success: false,
				data: {
					status: true,
					status_code: status,
					payment_ref: payment.order?.reference_id || order.trans_id,
					payment_id: payment.id || paymentId,
					raw_response: payment,
					...toStatusFailureFields(classifyTabbyFailure(payment)),
				},
			};
		} catch (error) {
			console.error('Tabby statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Tabby status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.acquirer_transaction_id;
			if (!paymentId) {
				throw new Error('Unable to resolve Tabby payment id for refund');
			}

			// convertRefundAmount yields a cents/100 decimal for TABBY_SL; Tabby
			// expects a decimal string.
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.tabby, Type.seamless);
			const response = await axios.post(
				`${baseUrl}/api/v2/payments/${paymentId}/refunds`,
				{ amount: String(convertedAmount), reason: `Refund for ${order.trans_id}` },
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.tabby, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const refundData = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: refundData.id || order.trans_id,
				payment_id: paymentId,
				raw_response: refundData,
			};
		} catch (err) {
			console.error('Tabby refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			return {
				success: false,
				message: errBody.error || err.message,
				error_code: errBody.errorType || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Tabby payment-update webhooks. Tabby POSTs the payment object (or
	 * an event wrapping it) with an `X-Hook` style header — the signature scheme
	 * is unconfirmed (TODO(go-live)), so the caller MUST re-confirm via
	 * statusCheck before fulfilment. Classified by payment.status; step WEBHOOK
	 * on failure.
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.payment || body;
			const paymentId = payload.id || body.id || query.payment_id || '';
			const status = String(payload.status || body.status || '').toUpperCase();
			const isSuccess = TABBY_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && status) {
				const failureInput = classifyTabbyFailure(payload);
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.order?.reference_id || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Tabby webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeader(credential) {
		return `Bearer ${credential.SECRET_KEY}`;
	}

	/**
	 * Builds the Tabby checkout payload. Amounts are DECIMAL STRINGS (major
	 * units, 2 dp); item totals must equal payment.amount.
	 */
	_buildCheckoutPayload(order, credential, responseUrl) {
		const amount = Number(order.amount).toFixed(2);
		const billing = order.billing_details || {};
		return {
			payment: {
				amount,
				currency: (order.curr_code || '').toUpperCase(),
				buyer: {
					phone: billing.phone || order.phone || '',
					email: billing.email || order.email || '',
					name: billing.name || order.name || '',
				},
				order: {
					reference_id: order.trans_id,
					items: [
						{
							title: order.ord_title || order.desc || order.trans_id,
							quantity: 1,
							unit_price: amount,
							reference_id: order.trans_id,
							category: 'general',
						},
					],
				},
				buyer_history: {},
				order_history: [],
			},
			lang: 'en',
			merchant_code: credential.MERCHANT_CODE,
			merchant_urls: {
				success: `${responseUrl}?tabby_status=success`,
				cancel: `${responseUrl}?tabby_status=cancel`,
				failure: `${responseUrl}?tabby_status=failure`,
			},
		};
	}

	/**
	 * Captures an AUTHORIZED Tabby payment. Best-effort — a capture failure is
	 * logged but must not flip an authorized payment to failed
	 * (TODO(go-live): confirm auto-capture vs manual capture).
	 */
	async _capturePayment(reqId, order, credential, payment, headers, baseUrl) {
		try {
			await axios.post(
				`${baseUrl}/api/v2/payments/${payment.id}/captures`,
				{ amount: Number(order.amount).toFixed(2) },
				{
					headers,
					metadata: { reqId, order, name: AcqName.tabby, type: Type.seamless, steps: Steps.captureOrder },
				}
			);
		} catch (captureErr) {
			console.error('Tabby capture error:', captureErr.response?.data || captureErr.message);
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
			console.error('Failed to persist Tabby createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { TabbySeamlessClient };
