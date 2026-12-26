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

// Affirm BNPL seamless (S2S) client (US/Canada).
//
// BNPL has no raw-card entry, so "seamless" here is server-to-server: PayFlow
// creates the Affirm checkout S2S and returns the Affirm `redirect_url` to the
// MERCHANT via the seamless envelope (the merchant sends the customer to Affirm)
// instead of PayFlow rendering a hosted redirect page. Everything else matches the
// Affirm non-seamless sibling.
//
// Flow (S2S): 1) create a checkout (POST /api/v2/checkout/store) — Affirm returns
// a `redirect_url` and a `checkout_token`; PayFlow stores the token and hands the
// `redirect_url` back to the merchant. On approval Affirm returns the customer to
// our confirmation URL carrying the substituted `checkout_token`, which
// statusCheck exchanges for an Affirm transaction (POST /api/v1/transactions with
// `transaction_id = checkout_token`) → an `authorized` transaction. Thereafter
// status is read from the transaction (GET /api/v1/transactions/{id}). BNPL has
// no 3DS step (failures are classified at AUTHORIZATION).
//
// TODO(go-live) — built from public Affirm docs, verify against the live
// merchant account before enabling:
// - Confirm the exact seamless response envelope (`type`/`action_url`/`form`)
//   against createSeamlessPayment() in modules/order/service.js and
//   processSeamlessPaymentS2S() in modules/payment/service.js.
// - BASE_URL: sandbox `https://sandbox.affirm.com`, prod `https://api.affirm.com`
//   (credential.BASE_URL, defaults to prod). Confirm the exact host per region
//   (US vs Canada) and API version.
// - Auth: Basic base64(PUBLIC_API_KEY:PRIVATE_API_KEY) — the Affirm API key
//   pair. Never log PRIVATE_API_KEY.
// - Amounts are MINOR units (cents); `total` must equal the sum of item
//   unit_price * qty. Confirm currency support (USD/CAD) and item schema.
// - createOrder checkout endpoint `/api/v2/checkout/store` and the exact
//   response fields (`redirect_url`, `checkout_token`) must be confirmed —
//   some integrations use the client-side Affirm.js `checkout()` object with a
//   `{CHECKOUT_TOKEN}` placeholder on `user_confirmation_url`. Confirm Affirm
//   substitutes it and the confirmation query param name (`checkout_token`).
// - authorize step (statusCheck path 2): POST /api/v1/transactions with
//   `transaction_id = checkout_token` is go-live-critical — confirm this
//   service (not the merchant) performs it and the success status source
//   (`authorized` vs `captured`).
// - Refunds: POST /api/v1/transactions/{id}/refund with `amount` in cents;
//   requires an authorized/captured transaction. Confirm partial-refund rules.
// - Webhooks: older Affirm event notifications carry no reliable HMAC
//   signature — status MUST be re-confirmed via statusCheck before fulfilment.
//   Confirm event payload shape and any signature header.

const DEFAULT_BASE_URL = 'https://api.affirm.com';

// Affirm transaction statuses that count as paid.
const AFFIRM_SUCCESS_STATUSES = ['authorized', 'captured'];
// Statuses that mean the customer abandoned/cancelled/voided on Affirm.
const AFFIRM_USER_CANCEL_STATUSES = ['canceled', 'cancelled', 'void', 'voided'];
// Return-URL markers set on the checkout user_cancel_url.
const AFFIRM_CANCEL_RETURN_MARKERS = ['cancel', 'canceled', 'cancelled'];

/**
 * Classifies a non-success Affirm payload (transaction, authorize response,
 * error body, or webhook event). A cancel/void (return with a cancel marker or
 * a canceled/voided status) maps to USER, a validation / bad request (HTTP 400
 * or a field error) maps to OUR_END, everything else is an ACQUIRER decline.
 * BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - Affirm response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAffirmFailure(payload = {}) {
	const status = String(payload.status || payload.type || payload.event_type || '').toLowerCase();
	const cancelMarker = String(payload.affirm_status || '').toLowerCase();
	const statusCode = payload.status_code != null ? Number(payload.status_code) : null;
	const code = payload.type || payload.status || payload.status_code || payload.event_type || null;
	let source;
	let message;
	if (AFFIRM_CANCEL_RETURN_MARKERS.includes(cancelMarker) || AFFIRM_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = payload.message || 'Payment cancelled by customer on Affirm page';
	} else if (statusCode === 400 || payload.field != null) {
		source = FAILURE_SOURCES.OUR_END;
		message = payload.message || `Affirm request validation failed (${code || 'BAD_REQUEST'})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = payload.message || `Affirm payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class AffirmSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.affirm, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { PUBLIC_API_KEY, PRIVATE_API_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!PUBLIC_API_KEY || !PRIVATE_API_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Affirm credentials');
			return this._errorRender('Affirm configuration error');
		}

		try {
			// Create the Affirm checkout (amounts in minor units; `total` must
			// equal the item totals). Affirm returns a redirect_url + checkout_token.
			const checkoutResponse = await axios.post(
				`${baseUrl}/api/v2/checkout/store`,
				this._buildPaymentPayload(order, credential),
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.affirm, type: Type.seamless, steps: Steps.createOrder },
				}
			);

			const checkout = checkoutResponse.data || {};
			const redirectUrl = checkout.redirect_url;
			const checkoutToken = checkout.checkout_token;

			if (redirectUrl && checkoutToken) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: checkoutToken });

				// Seamless (S2S): hand the Affirm redirect URL back to the merchant.
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			await this._persistCreateOrderFailure(order, 'CHECKOUT_FAILED', 'Affirm checkout creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.message || e.message || 'Affirm order creation failed';
			console.error('Error in createOrder affirm_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (e.response.status === 400 || errBody.field != null) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(
				order,
				errBody.type || e.response?.status || 'CREATE_ORDER_EXCEPTION',
				apiError,
				{
					source,
				}
			);
			return this._errorRender('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const headers = { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' };
			const callback = order.callbackdata || {};

			// Customer abandoned on the Affirm page — no acquirer call needed.
			if (AFFIRM_CANCEL_RETURN_MARKERS.includes(String(callback.affirm_status || '').toLowerCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Affirm page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.affirm_status).toLowerCase(),
					message: 'Payment cancelled by customer on Affirm page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 1) Affirm transaction already created — read it directly.
			if (order.acquirer_transaction_id) {
				const response = await axios.get(`${baseUrl}/api/v1/transactions/${order.acquirer_transaction_id}`, {
					headers,
					metadata: { reqId, order, name: AcqName.affirm, type: Type.seamless, steps: Steps.statusCheck },
				});
				const txn = response.data || {};
				const isSuccess = AFFIRM_SUCCESS_STATUSES.includes(String(txn.status || '').toLowerCase());
				let failureDetails = {};
				if (!isSuccess) {
					failureDetails = toStatusFailureFields(classifyAffirmFailure(txn));
				}
				return {
					success: isSuccess,
					data: {
						status: true,
						status_code: txn.status,
						payment_ref: txn.order_id || order.trans_id,
						payment_id: txn.id || order.acquirer_transaction_id,
						raw_response: txn,
						...failureDetails,
					},
				};
			}

			// 2) Confirmation return carries a checkout_token — exchange it for an
			// Affirm transaction (TODO(go-live): confirm this service owns this step).
			const checkoutToken = callback.checkout_token;
			if (checkoutToken && checkoutToken !== '{CHECKOUT_TOKEN}') {
				const response = await axios.post(
					`${baseUrl}/api/v1/transactions`,
					{ transaction_id: checkoutToken, order_id: order.trans_id },
					{
						headers,
						metadata: { reqId, order, name: AcqName.affirm, type: Type.seamless, steps: Steps.statusCheck },
					}
				);
				const created = response.data || {};
				const status = String(created.status || '').toLowerCase();
				if (created.id && AFFIRM_SUCCESS_STATUSES.includes(status)) {
					await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: created.id });
					return {
						success: true,
						data: {
							status: true,
							status_code: created.status || 'authorized',
							payment_ref: order.trans_id,
							payment_id: created.id,
							raw_response: created,
						},
					};
				}
				return {
					success: false,
					data: {
						status: true,
						status_code: created.status || 'declined',
						payment_ref: order.trans_id,
						payment_id: created.id || '',
						raw_response: created,
						...toStatusFailureFields(classifyAffirmFailure(created)),
					},
				};
			}

			return this._statusFailure('FAILED', 'No Affirm payment reference received', order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'NO_RESPONSE_DATA',
				message: 'No Affirm checkout token or transaction reference received',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		} catch (error) {
			console.error('Affirm statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Affirm status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const affirmTransactionId = order.acquirer_transaction_id;
			if (!affirmTransactionId) {
				throw new Error('Unable to resolve Affirm transaction id for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.affirm, Type.seamless);
			const response = await axios.post(
				`${baseUrl}/api/v1/transactions/${affirmTransactionId}/refund`,
				{ amount: convertedAmount },
				{
					headers: { Authorization: this._authHeader(credential), 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.affirm, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const refundData = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: refundData.id || order.trans_id,
				payment_id: affirmTransactionId,
				raw_response: refundData,
			};
		} catch (err) {
			console.error('Affirm refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			return {
				success: false,
				message: errBody.message || err.message,
				error_code: errBody.type || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Affirm event notifications (transaction status pushes such as
	 * `authorized` / `captured` / `voided` / `declined`). Affirm pushes carry no
	 * reliable HMAC signature — the caller must confirm via statusCheck before
	 * fulfilment (TODO(go-live)).
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.transaction || body.data || body;
			const paymentId = payload.id || body.transaction_id || query.transaction_id || '';
			const eventType = String(body.type || body.event_type || query.type || payload.type || '').toLowerCase();
			const status = String(payload.status || eventType || '').toLowerCase();
			const isSuccess = AFFIRM_SUCCESS_STATUSES.includes(eventType) || AFFIRM_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && (status || eventType)) {
				const failureInput = classifyAffirmFailure({
					...payload,
					status: status || undefined,
					type: eventType || undefined,
				});
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status || eventType,
					payment_ref: payload.order_id || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Affirm webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeader(credential) {
		return 'Basic ' + Buffer.from(`${credential.PUBLIC_API_KEY}:${credential.PRIVATE_API_KEY}`).toString('base64');
	}

	/**
	 * Builds the Affirm checkout object. Amounts are minor units (cents) and
	 * `total` must equal the sum of item unit_price * qty. Affirm substitutes
	 * `{CHECKOUT_TOKEN}` on the confirmation URL on redirect back
	 * (TODO(go-live): verify).
	 */
	_buildPaymentPayload(order, credential) {
		const amountMinor = Math.round(Number(order.amount) * 100);
		const billing = order.billing_details || {};
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		const address = {
			line1: billing.address || billing.line1 || '',
			city: billing.city || '',
			state: billing.state || '',
			zipcode: billing.zip || billing.postal_code || '',
			country: (billing.country || 'US').toUpperCase(),
		};
		const name = { full: billing.name || '' };
		return {
			merchant: {
				user_confirmation_url: `${responseUrl}?checkout_token={CHECKOUT_TOKEN}`,
				user_cancel_url: `${responseUrl}?affirm_status=cancel`,
				name: credential.MERCHANT_NAME || billing.name || 'PayFlow',
			},
			order_id: order.trans_id,
			shipping: { name, address },
			billing: { name, address, email: billing.email || '' },
			items: [
				{
					display_name: order.ord_title || order.desc || order.trans_id,
					sku: order.trans_id,
					unit_price: amountMinor,
					qty: 1,
					item_url: '',
					item_image_url: '',
				},
			],
			currency: (order.curr_code || '').toUpperCase(),
			total: amountMinor,
		};
	}

	_errorRender(errormsg) {
		return {
			status: false,
			type: viewTypes.RENDER,
			render_data: { view_name: 'error', message: errormsg },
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
			console.error('Failed to persist Affirm createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { AffirmSeamlessClient };
