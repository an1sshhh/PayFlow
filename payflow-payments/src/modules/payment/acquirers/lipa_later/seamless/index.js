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

// Lipa Later BNPL seamless (S2S) client (Kenya).
//
// BNPL has NO raw card entry, so "seamless" here does NOT mean card data on the
// PayFlow host page. It means PayFlow creates the order server-to-server (POST
// /api/v2/orders) and hands the returned Lipa Later `checkout_url` straight back
// to the merchant via the seamless response envelope, instead of driving the
// browser redirect itself (the non-seamless flow). statusCheck / refund /
// webhook / failure classification are IDENTICAL to the non-seamless sibling.
//
// ============================================================================
// TODO(go-live) — Lipa Later public API documentation is LIMITED. Every item
// below is a reasonable model built from generic BNPL conventions and MUST be
// verified against the live Lipa Later merchant integration guide before this
// acquirer is enabled:
//   1. BASE_URL — sandbox assumed `https://api.sandbox.lipalater.com`
//      (credential.BASE_URL). Confirm sandbox + production hosts.
//   2. Auth — assumed `Authorization: Bearer <API_KEY>` plus
//      `X-Client-Id: <CLIENT_ID>`. Confirm header names / token scheme.
//      Never log API_KEY.
//   3. Endpoints — create `POST /api/v2/orders`, read
//      `GET /api/v2/orders/{id}`, refund `POST /api/v2/orders/{id}/refund`.
//      Confirm paths, API version and the create-order request/response shape.
//   4. Status vocabulary — success assumed ['APPROVED','COMPLETED','PAID'];
//      declines ['DECLINED','CANCELLED','REJECTED']. Confirm the real vocab.
//   5. MONEY — Lipa Later transacts in DECIMAL KES (major units), NOT minor
//      units. Amounts are sent as `Number(amount).toFixed(2)` (e.g. '499.00')
//      with NO *100. Refunds go through convertRefundAmount(...,LIPALATER_SL)
//      which is wired to divide the system cents amount by 100 in common.js;
//      the result is sent as a string. Confirm currency + decimal precision.
//   6. Return / cancel markers — confirm whether Lipa Later appends a cancel
//      status on the redirect back and the exact query parameter it uses.
//   7. Webhook — confirm the notification payload and the signature scheme;
//      status is re-verified via statusCheck before fulfilment.
//   8. SEAMLESS ENVELOPE — confirm the seamless response envelope returned by
//      createOrder against createSeamlessPayment() and
//      processSeamlessPaymentS2S(); the merchant consumes `action_url`
//      (= Lipa Later `checkout_url`) to complete the BNPL flow.
// ============================================================================

const DEFAULT_BASE_URL = 'https://api.sandbox.lipalater.com';

// Order statuses that count as a successful (approved) BNPL purchase.
const LIPA_LATER_SUCCESS_STATUSES = ['APPROVED', 'COMPLETED', 'PAID'];
// Order statuses that mean the purchase was declined / abandoned.
const LIPA_LATER_DECLINE_STATUSES = ['DECLINED', 'CANCELLED', 'REJECTED'];
// Return-URL markers that mean the customer cancelled on the Lipa Later page.
const LIPA_LATER_CANCEL_RETURN_MARKERS = ['CANCEL', 'CANCELLED'];

/**
 * Classifies a non-success Lipa Later payload (order read, error body or
 * webhook event). Cancellation on the hosted page maps to USER, a 4xx-style
 * validation problem maps to OUR_END, a DECLINED / REJECTED outcome (or
 * anything else) maps to an ACQUIRER decline. BNPL has no 3DS step, so the
 * step is AUTHORIZATION.
 * @param {object} payload - Lipa Later response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyLipaLaterFailure(payload = {}) {
	const status = String(payload.status || payload.event || payload.event_type || '').toUpperCase();
	const httpStatus = Number(payload.http_status || payload.statusCode || 0);
	const code = payload.error_code || payload.code || payload.status || payload.event || null;
	const apiMessage = payload.message || payload.error || null;
	let source;
	let message;
	if (LIPA_LATER_CANCEL_RETURN_MARKERS.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Lipa Later page';
	} else if (httpStatus >= 400 && httpStatus < 500) {
		source = FAILURE_SOURCES.OUR_END;
		message = apiMessage || `Lipa Later request validation failed (${code || httpStatus})`;
	} else if (LIPA_LATER_DECLINE_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.ACQUIRER;
		message = apiMessage || `Lipa Later payment ${status.toLowerCase()}`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = apiMessage || `Lipa Later payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class LipaLaterSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.lipalater, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY, CLIENT_ID } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_KEY || !CLIENT_ID) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Lipa Later credentials');
			return this._errorRender('Lipa Later configuration error');
		}

		try {
			const response = await axios.post(`${baseUrl}/api/v2/orders`, this._buildOrderPayload(order), {
				headers: this._headers(credential),
				metadata: { reqId, order, name: AcqName.lipalater, type: Type.seamless, steps: Steps.createOrder },
			});

			const data = response.data || {};
			if (data.id && data.checkout_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: data.id });

				// Seamless (S2S) — hand the Lipa Later checkout_url back to the merchant.
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: data.checkout_url,
				};
			}

			await this._persistCreateOrderFailure(order, 'ORDER_CREATE_FAILED', 'Lipa Later order creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.message || errBody.error || e.message || 'Lipa Later order creation failed';
			console.error('Error in createOrder lipalater_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (e.response.status >= 400 && e.response.status < 500) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, errBody.error_code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source,
			});
			return this._errorRender('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};

			// 1) Customer abandoned on the Lipa Later page — no acquirer call needed.
			if (LIPA_LATER_CANCEL_RETURN_MARKERS.includes(String(callback.lipa_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Lipa Later page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.lipa_status).toUpperCase(),
					message: 'Payment cancelled by customer on Lipa Later page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 2) Read the order back from Lipa Later. The id comes from the persisted
			// acquirer_transaction_id, else from the return/callback payload.
			const orderId = order.acquirer_transaction_id || callback.order_id || callback.id || order.temp_order_id;
			if (!orderId) {
				return this._statusFailure('FAILED', 'No Lipa Later order reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Lipa Later order reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/api/v2/orders/${orderId}`, {
				headers: this._headers(credential),
				metadata: { reqId, order, name: AcqName.lipalater, type: Type.seamless, steps: Steps.statusCheck },
			});
			const lipaOrder = response.data || {};
			const status = String(lipaOrder.status || '').toUpperCase();
			const isSuccess = LIPA_LATER_SUCCESS_STATUSES.includes(status);

			if (isSuccess) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: orderId });
			}

			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyLipaLaterFailure(lipaOrder));
			}
			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: lipaOrder.status || 'FAILED',
					payment_ref: lipaOrder.external_reference || order.trans_id,
					payment_id: lipaOrder.id || orderId,
					raw_response: lipaOrder,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Lipa Later statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Lipa Later status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const lipaOrderId = order.acquirer_transaction_id;
			if (!lipaOrderId) {
				throw new Error('Unable to resolve Lipa Later order id for refund');
			}

			// LIPALATER_SL is wired to DECIMAL (major-unit) handling in common.js —
			// the system cents amount is divided by 100 and sent as a string.
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.lipalater, Type.seamless);
			const response = await axios.post(
				`${baseUrl}/api/v2/orders/${lipaOrderId}/refund`,
				{ amount: String(convertedAmount), currency: (order.curr_code || 'KES').toUpperCase() },
				{
					headers: this._headers(credential),
					metadata: { reqId, order, name: AcqName.lipalater, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const data = response.data || {};
			return {
				success: true,
				status_code: 'REFUNDED',
				payment_ref: data.refund_id || data.id || order.trans_id,
				payment_id: lipaOrderId,
				raw_response: data,
			};
		} catch (err) {
			console.error('Lipa Later refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			return {
				success: false,
				message: errBody.message || errBody.error || err.message,
				error_code: errBody.error_code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Lipa Later order status notifications. The push is treated
	 * defensively — status must be re-confirmed via statusCheck before
	 * fulfilment (TODO(go-live): confirm the signature scheme).
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.order || body;
			const paymentId = payload.id || body.id || query.id || query.order_id || '';
			const status = String(payload.status || body.status || query.status || '').toUpperCase();
			const isSuccess = LIPA_LATER_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && status) {
				const failureInput = classifyLipaLaterFailure(payload);
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.external_reference || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Lipa Later webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_headers(credential) {
		return {
			Authorization: `Bearer ${credential.API_KEY}`,
			'X-Client-Id': credential.CLIENT_ID,
			'Content-Type': 'application/json',
		};
	}

	/**
	 * Builds the Lipa Later order payload. Amounts are DECIMAL KES (major
	 * units) — `Number(order.amount).toFixed(2)`, NO *100 (TODO(go-live)).
	 */
	_buildOrderPayload(order) {
		const amount = Number(order.amount).toFixed(2);
		const billing = order.billing_details || {};
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		return {
			external_reference: order.trans_id,
			amount,
			currency: (order.curr_code || 'KES').toUpperCase(),
			items: [
				{
					name: order.ord_title || order.desc || order.trans_id,
					quantity: 1,
					unit_price: amount,
					total_amount: amount,
				},
			],
			customer: {
				email: billing.email || '',
				phone: billing.phone || order.customer_mobile || '',
				first_name: billing.first_name || billing.name || '',
				last_name: billing.last_name || '',
			},
			redirect_url: `${responseUrl}?oid=${order.trans_id}`,
			callback_url: `${responseUrl}?oid=${order.trans_id}&lipa_callback=1`,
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
			console.error('Failed to persist Lipa Later createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { LipaLaterSeamlessClient };
