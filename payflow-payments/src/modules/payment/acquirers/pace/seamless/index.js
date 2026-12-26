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

// Pace BNPL seamless (S2S) client (Singapore / SEA hosted checkout).
//
// Flow (single-step): server-to-server create a checkout (POST /v1/checkouts) →
// Pace returns a `checkoutUrl` → PayFlow hands that URL back to the merchant via
// the seamless response envelope so the merchant drives the redirect. Pace
// returns the customer to our response URL carrying a status marker
// (`pace_status`). statusCheck reads the checkout by id (GET /v1/checkouts/{id})
// to confirm the outcome. Pace is BNPL — there is NO raw card entry; "seamless"
// here means the S2S createOrder returns the checkout redirect URL rather than
// PayFlow rendering a redirect page itself.
//
// TODO(go-live) — built from public Pace docs, verify against the live merchant
// account before enabling:
// - confirm the seamless response envelope against createSeamlessPayment() and
//   processSeamlessPaymentS2S().
// - BASE_URL region: sandbox `https://api-playground.pacenow.co`, production
//   `https://api.pacenow.co` (credential.BASE_URL).
// - Auth: `Authorization: Bearer ${credential.API_KEY}` plus
//   `X-Client-Id: ${credential.CLIENT_ID}`. NEVER log API_KEY.
// - MONEY: Pace amounts are DECIMAL major units, sent as `actualAmount`
//   (e.g. '499.00'), NOT minor units — do not multiply by 100. Refunds convert
//   via convertRefundAmount(..., PACE_SL) which divides the system cents by 100;
//   confirm decimal precision/currency against the live merchant spec.
// - createOrder `items` / `transaction` object shape and required fields must be
//   confirmed against the live checkout contract.
// - statusCheck success statuses (APPROVED/COMPLETED) and decline statuses
//   (CANCELLED/EXPIRED/DECLINED) must be confirmed against live behaviour.
// - Webhooks: Pace posts checkout status events. Signature verification is a
//   go-live TODO — status must be re-confirmed via statusCheck before fulfilment.

const DEFAULT_BASE_URL = 'https://api-playground.pacenow.co';

// Checkout statuses that count as paid.
const PACE_SUCCESS_STATUSES = ['APPROVED', 'COMPLETED'];
// Statuses that mean the customer abandoned/cancelled on the Pace page.
const PACE_USER_CANCEL_STATUSES = ['CANCELLED', 'CANCEL'];
// Return-URL markers set on the checkout redirectUrls.
const PACE_CANCEL_RETURN_MARKERS = ['CANCEL', 'CANCELLED'];
// HTTP status codes that indicate a bad request from our side.
const PACE_VALIDATION_STATUSES = [400, 422];

/**
 * Classifies a non-success Pace payload (checkout response, error body, or
 * webhook event). Cancellation on the hosted page maps to USER, a 4xx
 * validation error maps to OUR_END, everything else is an ACQUIRER decline.
 * BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - Pace response/webhook/error payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPaceFailure(payload = {}) {
	const status = String(payload.status || payload.pace_status || payload.event || '').toUpperCase();
	const httpStatus = Number(payload.statusCode || payload.status_code || 0);
	const apiMessage =
		payload.message || payload.error || (Array.isArray(payload.errors) ? payload.errors.join('; ') : null);
	const code = payload.errorCode || payload.code || payload.status || payload.pace_status || null;
	let source;
	let message;
	if (PACE_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Pace page';
	} else if (httpStatus >= 400 && httpStatus < 500) {
		source = FAILURE_SOURCES.OUR_END;
		message = apiMessage || `Pace request validation failed (${code || httpStatus})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = apiMessage || `Pace payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class PaceSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.pace, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY, CLIENT_ID } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_KEY || !CLIENT_ID) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Pace credentials');
			return this._errorRender('Pace configuration error');
		}

		try {
			// Create the Pace checkout (decimal `actualAmount`, no minor units).
			const response = await axios.post(`${baseUrl}/v1/checkouts`, this._buildCheckoutPayload(order), {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.pace, type: Type.seamless, steps: Steps.createOrder },
			});

			const checkout = response.data || {};
			if (checkout.checkoutUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: checkout.id });

				// Seamless (S2S): hand the Pace checkout URL back to the merchant.
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: checkout.checkoutUrl,
				};
			}

			await this._persistCreateOrderFailure(order, 'CHECKOUT_FAILED', 'Pace checkout creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError =
				errBody.message ||
				(Array.isArray(errBody.errors) ? errBody.errors.join('; ') : null) ||
				e.message ||
				'Pace checkout creation failed';
			console.error('Error in createOrder pace_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (PACE_VALIDATION_STATUSES.includes(e.response.status)) {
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
			const callback = order.callbackdata || {};
			const marker = String(callback.pace_status || '').toUpperCase();

			// (1) Customer abandoned on the Pace page — no acquirer call needed.
			if (PACE_CANCEL_RETURN_MARKERS.includes(marker)) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Pace page', order, {
					source: FAILURE_SOURCES.USER,
					code: marker,
					message: 'Payment cancelled by customer on Pace page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// (2) Resolve the checkout id and read its status from Pace.
			const checkoutId = order.acquirer_transaction_id || callback.id || callback.checkout_id || order.temp_order_id;
			if (!checkoutId) {
				if (marker === 'FAILURE') {
					return this._statusFailure('FAILED', 'Payment failed on Pace page', order, {
						source: FAILURE_SOURCES.ACQUIRER,
						code: 'FAILURE',
						message: 'Payment failed on Pace page',
						step: FAILURE_STEPS.PAYMENT_RESPONSE,
					});
				}
				return this._statusFailure('FAILED', 'No Pace payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Pace checkout reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/v1/checkouts/${checkoutId}`, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.pace, type: Type.seamless, steps: Steps.statusCheck },
			});

			const checkout = response.data || {};
			const isSuccess = PACE_SUCCESS_STATUSES.includes(String(checkout.status || '').toUpperCase());
			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: checkout.id || checkoutId });

			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyPaceFailure(checkout));
			}
			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: checkout.status,
					payment_ref: checkout.referenceId || order.trans_id,
					payment_id: checkout.id || checkoutId,
					raw_response: checkout,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Pace statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Pace status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paceId = order.acquirer_transaction_id;
			if (!paceId) {
				throw new Error('Unable to resolve Pace payment id for refund');
			}

			// Pace refunds take a DECIMAL amount string. convertRefundAmount divides
			// the system cents by 100 for PACE_SL — send the result as a string.
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.pace, Type.seamless);
			const currency = (order.curr_code || '').toUpperCase();
			const response = await axios.post(
				`${baseUrl}/v1/payments/${paceId}/refunds`,
				{ amount: { actualAmount: String(convertedAmount), currency } },
				{
					headers: this._authHeaders(credential),
					metadata: { reqId, order, name: AcqName.pace, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const refundData = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: refundData.id || order.trans_id,
				payment_id: paceId,
				raw_response: refundData,
			};
		} catch (err) {
			console.error('Pace refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			const errorMessage = errBody.message || (Array.isArray(errBody.errors) ? errBody.errors.join('; ') : null);
			return {
				success: false,
				message: errorMessage || err.message,
				error_code: errBody.errorCode || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Pace checkout status events. Pace pushes checkout status changes;
	 * this defensively classifies non-success payloads. Signature verification is
	 * a go-live TODO — the caller must re-confirm via statusCheck before
	 * fulfilment.
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.checkout || body.data || body;
			const paymentId = payload.id || body.id || query.id || '';
			const status = String(payload.status || body.status || query.status || '').toUpperCase();
			const isSuccess = PACE_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && status) {
				const failureInput = classifyPaceFailure(payload);
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.referenceId || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Pace webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeaders(credential) {
		return {
			Authorization: `Bearer ${credential.API_KEY}`,
			'X-Client-Id': credential.CLIENT_ID,
			'Content-Type': 'application/json',
		};
	}

	/**
	 * Builds the amount object Pace expects. Amounts are DECIMAL major units sent
	 * as `actualAmount` (e.g. '499.00') — never minor units.
	 */
	_buildAmount(order) {
		return {
			actualAmount: Number(order.amount).toFixed(2),
			currency: (order.curr_code || '').toUpperCase(),
		};
	}

	/**
	 * Builds the Pace checkout create payload. redirectUrls point back at our
	 * response handler with a `pace_status` marker.
	 */
	_buildCheckoutPayload(order) {
		const amount = this._buildAmount(order);
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		return {
			amount,
			currency: amount.currency,
			referenceId: order.trans_id,
			items: [
				{
					name: order.ord_title || order.desc || order.trans_id,
					quantity: 1,
					price: amount,
				},
			],
			redirectUrls: {
				success: `${responseUrl}?pace_status=success`,
				failure: `${responseUrl}?pace_status=failure`,
			},
			transaction: {
				amount,
				referenceId: order.trans_id,
			},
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
			console.error('Failed to persist Pace createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PaceSeamlessClient };
