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

// Sezzle (US/CA BNPL) seamless (S2S) client.
//
// BNPL has no raw-card entry, so "seamless" here means server-to-server: PayFlow
// creates the Sezzle checkout session S2S and returns the Sezzle `checkout_url`
// to the merchant (rather than driving the redirect itself as the non-seamless
// variant does). The authentication/token step and the statusCheck / refund /
// webhook / classifier logic are IDENTICAL to the non-seamless sibling — only
// createOrder's response differs (it returns the seamless envelope).
//
// Flow (two-step auth + session): 1) authenticate with the public/private key
// pair (POST /v2/authentication) → short-lived Bearer `token`, 2) create a
// checkout session (POST /v2/session) → return `order.checkout_url` to the
// merchant. Sezzle returns the customer to our response URL; the order uuid is
// persisted so statusCheck can read the order (GET /v2/order/{uuid}) and
// confirm the authorization.
//
// TODO(go-live) — built from the public Sezzle v2 API, verify against the live
// merchant account before enabling:
// - confirm the seamless response envelope against createSeamlessPayment() and
//   processSeamlessPaymentS2S().
// - BASE_URL: sandbox `https://sandbox.gateway.sezzle.com`, prod
//   `https://gateway.sezzle.com` (credential.BASE_URL).
// - Auth: two-step. POST /v2/authentication { public_key, private_key } →
//   { token }; send `Authorization: Bearer ${token}` on every subsequent call.
//   The token is short-lived — this client re-authenticates per operation.
//   NEVER log PRIVATE_KEY or the returned token.
// - Amounts are MINOR units — every money field is `{ amount_in_cents, currency }`.
//   Confirm `order.items` (line items) are required and that their prices sum to
//   `order.order_amount`.
// - Status vocabulary: confirm the exact success signal. This client treats the
//   order as paid when the checkout is completed AND an authorization is present
//   (status name APPROVED / AUTHORIZED / CAPTURED / COMPLETED). Verify the field
//   names Sezzle actually returns (`status`, `checkout`, `authorization`).
// - cancel_url / complete_url carry a `sezzle_status` marker so a customer who
//   abandons on the Sezzle page is classified as a USER failure without an API call.
// - Refunds: POST /v2/order/{uuid}/refund { amount_in_cents, currency } — requires
//   the order to be captured.
// - Webhooks: Sezzle posts order events. Signature verification is not wired yet
//   (TODO) — status MUST be re-confirmed via statusCheck before fulfilment.

const DEFAULT_BASE_URL = 'https://sandbox.gateway.sezzle.com';

// Sezzle order status names that count as paid.
const SEZZLE_SUCCESS_STATUSES = ['APPROVED', 'AUTHORIZED', 'CAPTURED', 'COMPLETED'];
// Sezzle webhook event types that indicate a successful order.
const SEZZLE_WEBHOOK_SUCCESS_EVENTS = ['order.issued', 'order.authorized', 'order.captured', 'order.completed'];
// Return-URL markers set on the cancel_url — customer abandoned on the Sezzle page.
const SEZZLE_CANCEL_RETURN_MARKERS = ['CANCEL', 'CANCELLED'];
// Statuses that mean the customer cancelled/expired the checkout.
const SEZZLE_CANCEL_STATUSES = ['CANCEL', 'CANCELLED', 'EXPIRED'];
// Sezzle error codes that indicate a bad request from our side.
const SEZZLE_VALIDATION_ERROR_CODES = [
	'bad_request',
	'validation_error',
	'invalid_field',
	'missing_field',
	'unprocessable_entity',
];

/**
 * Classifies a non-success Sezzle payload (order object, API error body, or
 * webhook event). A customer who cancels/lets the checkout expire maps to USER,
 * a 4xx validation error (HTTP 400/422 or a known validation error code) maps to
 * OUR_END, everything else (declines, other failures) is an ACQUIRER failure.
 * BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - Sezzle order/error/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifySezzleFailure(payload = {}) {
	const statusField = payload.status;
	const statusName =
		statusField && typeof statusField === 'object' ? statusField.name || statusField.status || '' : statusField || '';
	const status = String(payload.sezzle_status || statusName || payload.event || payload.type || '').toUpperCase();
	const errorCode = payload.error_code || payload.code || null;
	const httpStatus = Number(payload.http_status || 0);
	const isValidationStatus = httpStatus === 400 || httpStatus === 422;
	const rawMessage =
		payload.message ||
		payload.error?.message ||
		(Array.isArray(payload.errors) ? payload.errors.map((e) => e.message || e).join('; ') : null);
	const code =
		errorCode || (typeof statusName === 'string' ? statusName : null) || payload.event || payload.type || null;

	let source;
	let message;
	if (SEZZLE_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Sezzle page';
	} else if (isValidationStatus || SEZZLE_VALIDATION_ERROR_CODES.includes(String(errorCode || '').toLowerCase())) {
		source = FAILURE_SOURCES.OUR_END;
		message = rawMessage || `Sezzle request validation failed (${code || httpStatus})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = rawMessage || `Sezzle payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class SezzleSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.sezzle, Type.seamless);
	}

	/**
	 * Authenticates with Sezzle (public_key / private_key → Bearer token). The
	 * token is short-lived, so callers re-authenticate per operation. NEVER log
	 * PRIVATE_KEY or the returned token.
	 */
	async generateToken(reqId, order, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const response = await axios.post(
			`${baseUrl}/v2/authentication`,
			{ public_key: credential.PUBLIC_KEY, private_key: credential.PRIVATE_KEY },
			{
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.sezzle, type: Type.seamless, steps: Steps.generateToken },
			}
		);
		return response.data?.token;
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { PUBLIC_KEY, PRIVATE_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!PUBLIC_KEY || !PRIVATE_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Sezzle credentials');
			return this._errorRender('Sezzle configuration error');
		}

		try {
			// 1) Authenticate → Bearer token.
			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Sezzle authentication failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._errorRender('Payment processing error');
			}

			// 2) Create the checkout session (amounts in minor units, items required).
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const response = await axios.post(`${baseUrl}/v2/session`, this._buildSessionPayload(order, responseUrl), {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.sezzle, type: Type.seamless, steps: Steps.createOrder },
			});

			const session = response.data || {};
			const sezzleOrder = session.order || {};
			if (sezzleOrder.uuid && sezzleOrder.checkout_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: sezzleOrder.uuid });

				// Seamless (S2S) envelope: return the Sezzle checkout_url to the merchant.
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: sezzleOrder.checkout_url,
				};
			}

			await this._persistCreateOrderFailure(order, 'SESSION_FAILED', 'Sezzle session creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const errorMessages = Array.isArray(errBody.errors) ? errBody.errors.map((x) => x.message || x).join('; ') : null;
			const apiError = errBody.message || errorMessages || e.message || 'Sezzle order creation failed';
			console.error('Error in createOrder sezzle_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = classifySezzleFailure({ ...errBody, http_status: e.response?.status }).source;
			}
			await this._persistCreateOrderFailure(
				order,
				errBody.error_code || errBody.code || 'CREATE_ORDER_EXCEPTION',
				apiError,
				{ source }
			);
			return this._errorRender('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};

			// 1) Customer abandoned on the Sezzle page — no acquirer call needed.
			if (SEZZLE_CANCEL_RETURN_MARKERS.includes(String(callback.sezzle_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Sezzle page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.sezzle_status).toUpperCase(),
					message: 'Payment cancelled by customer on Sezzle page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const orderUuid =
				order.acquirer_transaction_id || callback.order_uuid || callback.order_id || order.temp_order_id;
			if (!orderUuid) {
				return this._statusFailure('FAILED', 'No Sezzle order reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Sezzle order reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 2) Authenticate then read the order.
			const token = await this.generateToken(reqId, order, credential);
			const response = await axios.get(`${baseUrl}/v2/order/${orderUuid}`, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.sezzle, type: Type.seamless, steps: Steps.statusCheck },
			});

			const sezzleOrder = response.data || {};
			const isSuccess = this._isSezzleSuccess(sezzleOrder);
			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: sezzleOrder.uuid || orderUuid });

			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifySezzleFailure(sezzleOrder));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: this._statusCode(sezzleOrder),
					payment_ref: sezzleOrder.reference_id || order.trans_id,
					payment_id: sezzleOrder.uuid || orderUuid,
					raw_response: sezzleOrder,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Sezzle statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Sezzle status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const orderUuid = order.acquirer_transaction_id;
			if (!orderUuid) {
				throw new Error('Unable to resolve Sezzle order uuid for refund');
			}

			// SEZZLE_SL defaults to raw cents in convertRefundAmount — sent as
			// amount_in_cents (minor units).
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.sezzle, Type.seamless);
			const token = await this.generateToken(reqId, order, credential);
			const response = await axios.post(
				`${baseUrl}/v2/order/${orderUuid}/refund`,
				{ amount_in_cents: convertedAmount, currency: (order.curr_code || '').toUpperCase() },
				{
					headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.sezzle, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const refund = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: refund.uuid || order.trans_id,
				payment_id: orderUuid,
				raw_response: refund,
			};
		} catch (err) {
			console.error('Sezzle refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			const errorMessages = Array.isArray(errBody.errors) ? errBody.errors.map((x) => x.message || x).join('; ') : null;
			return {
				success: false,
				message: errBody.message || errorMessages || err.message,
				error_code: errBody.error_code || errBody.code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Sezzle order webhooks (order.issued / order.authorized /
	 * order.captured / order.completed and failure events). Signature
	 * verification is not wired yet (TODO(go-live)) — the caller must re-confirm
	 * via statusCheck before fulfilment.
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const event = String(body.event || body.type || query.event || '');
			const payload = body.order || body.payload || body;
			const uuid = payload.uuid || body.uuid || query.order_uuid || '';
			const status = this._statusCode(payload) || event.toUpperCase();
			const isSuccess =
				SEZZLE_WEBHOOK_SUCCESS_EVENTS.includes(event.toLowerCase()) || SEZZLE_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && (status || event)) {
				const failureInput = classifySezzleFailure({ ...payload, event: event || undefined });
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.reference_id || '',
					payment_id: uuid,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Sezzle webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Builds the Sezzle checkout session payload. Amounts are minor units
	 * (`amount_in_cents`); item prices should sum to `order_amount`.
	 */
	_buildSessionPayload(order, responseUrl) {
		const amountInCents = Math.round(Number(order.amount) * 100);
		const currency = (order.curr_code || '').toUpperCase();
		const billing = order.billing_details || {};
		const nameParts = String(billing.name || '')
			.trim()
			.split(/\s+/)
			.filter(Boolean);
		const firstName = billing.first_name || nameParts[0] || '';
		const lastName = billing.last_name || (nameParts.length > 1 ? nameParts.slice(1).join(' ') : '');
		const description = order.ord_title || order.desc || order.trans_id;
		return {
			cancel_url: { href: `${responseUrl}?sezzle_status=cancel` },
			complete_url: { href: `${responseUrl}?sezzle_status=complete` },
			customer: {
				email: billing.email || '',
				first_name: firstName,
				last_name: lastName,
			},
			order: {
				intent: 'CAPTURE',
				reference_id: order.trans_id,
				description,
				order_amount: { amount_in_cents: amountInCents, currency },
				items: [
					{
						name: description,
						sku: order.trans_id,
						quantity: 1,
						price: { amount_in_cents: amountInCents, currency },
					},
				],
			},
		};
	}

	/**
	 * True when the Sezzle order is paid — an explicit success status name, or a
	 * completed checkout with an authorization present.
	 */
	_isSezzleSuccess(sezzleOrder = {}) {
		if (SEZZLE_SUCCESS_STATUSES.includes(this._statusCode(sezzleOrder))) {
			return true;
		}
		const checkoutCompleted = Boolean(sezzleOrder.checkout?.completed_at || sezzleOrder.checkout_completed);
		const authorizationPresent = Boolean(
			sezzleOrder.authorization?.approved || sezzleOrder.authorization?.authorization_amount
		);
		return checkoutCompleted && authorizationPresent;
	}

	/**
	 * Extracts a normalised, upper-cased status name from a Sezzle order —
	 * `status` may be a string or a `{ name }` object.
	 */
	_statusCode(sezzleOrder = {}) {
		const statusField = sezzleOrder.status;
		const raw =
			(statusField && typeof statusField === 'object' ? statusField.name || statusField.status : statusField) ||
			sezzleOrder.checkout?.status ||
			'';
		return String(raw).toUpperCase();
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
			console.error('Failed to persist Sezzle createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { SezzleSeamlessClient };
