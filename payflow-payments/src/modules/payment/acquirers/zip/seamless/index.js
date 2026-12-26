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

// Zip BNPL seamless (S2S) client (formerly Quadpay; US/AU "pay-in-4").
//
// Flow (S2S + capture): 1) create a Zip Checkout (POST /checkouts) and return
// the Zip checkout `uri` to the merchant through the seamless response envelope
// (the merchant/host page drives the customer to the Zip page). Zip returns the
// customer to our response URL appending `?checkoutId=&result=`. 2) statusCheck
// captures the checkout into a Charge (POST /charges with authority.checkout_id,
// capture true), then thereafter reads the charge (GET /charges/{id}). Zip is
// BNPL — there is NO raw card entry; the only difference vs the non-seamless
// sibling is that createOrder hands the checkout `uri` back to the merchant.
//
// TODO(go-live) — built from the public Zip Checkout/Charges API, verify
// against the live merchant account before enabling. Zip runs MULTIPLE
// REGIONAL APIs with DIFFERENT hosts, amount units and version headers — every
// item below is an ASSUMPTION until confirmed per merchant/region:
// - BASE_URL region: US sandbox `https://api.sandbox.us.zip.co`, US prod
//   `https://api.us.zip.co`; the AU/other-region hosts differ (credential.BASE_URL).
// - !!! AMOUNT UNIT !!!: this client models the amount as a DECIMAL string
//   (`Number(order.amount).toFixed(2)`, e.g. "499.00"). Some Zip regions/APIs
//   expect MINOR units (US cents) while others expect DECIMAL (AU). The unit
//   MUST be confirmed per merchant/region before go-live — a wrong unit is a
//   100x money error. Refunds go through `convertRefundAmount` (ZIP_SL is
//   wired ÷100 in common.js) — keep the create and refund units consistent.
// - Auth: `Bearer ${credential.API_KEY}` plus a `Zip-Version` header
//   (credential.API_VERSION || DEFAULT_API_VERSION). Confirm the version value.
//   Never log API_KEY.
// - statusCheck capture: confirm this service (not the merchant) owns the
//   checkout→charge capture step and the success states (`captured` /
//   `authorised`).
// - Webhooks: Zip charge state-change pushes — signature verification scheme
//   unconfirmed, so status MUST be re-confirmed via statusCheck before
//   fulfilment.
// - Seamless envelope: confirm the seamless response envelope against
//   createSeamlessPayment() and processSeamlessPaymentS2S().

const DEFAULT_BASE_URL = 'https://api.us.zip.co';
const DEFAULT_API_VERSION = '2020-03-01';

// Charge states that count as paid.
const ZIP_CHARGE_SUCCESS_STATES = ['captured', 'authorised'];
// Charge/return states that mean the customer abandoned/cancelled on the Zip page.
const ZIP_USER_CANCEL_STATES = ['CANCELLED', 'CANCELED'];
// Return-URL `result` markers Zip sets on redirect back.
const ZIP_CANCEL_RETURN_MARKERS = ['CANCELLED', 'CANCELED', 'CANCEL'];
const ZIP_DECLINE_RETURN_MARKERS = ['DECLINED', 'DECLINE'];
// Zip error codes that indicate a bad request from our side (4xx validation).
const ZIP_VALIDATION_ERROR_CODES = [
	'invalid_request',
	'validation_error',
	'field_required',
	'invalid_field_value',
	'bad_request',
];

/**
 * Classifies a non-success Zip payload (a Charge, a return marker, an error
 * body or a webhook event). Customer cancellation maps to USER, a 4xx
 * validation error maps to OUR_END, a `declined` charge or anything else is an
 * ACQUIRER decline. BNPL has no 3DS step, so the step is AUTHORIZATION.
 * @param {object} payload - Zip response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyZipFailure(payload = {}) {
	const state = String(payload.state || payload.status || '').toUpperCase();
	const errBody = payload.error || {};
	const errorCode = payload.error_code || errBody.code || payload.code || null;
	const errorMessage =
		payload.message ||
		errBody.message ||
		(Array.isArray(payload.errors) ? payload.errors.map((x) => x.message || x).join('; ') : null);
	const code = errorCode || payload.state || payload.status || null;
	let source;
	let message;
	if (ZIP_USER_CANCEL_STATES.includes(state)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on Zip page';
	} else if (errorCode && ZIP_VALIDATION_ERROR_CODES.includes(String(errorCode).toLowerCase())) {
		source = FAILURE_SOURCES.OUR_END;
		message = errorMessage || `Zip request validation failed (${errorCode})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = errorMessage || `Zip payment failed (${code || 'DECLINED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class ZipSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.zip, Type.seamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Zip credentials');
			return this._errorRender('Zip configuration error');
		}

		try {
			// Create the Zip Checkout (amount modelled as a DECIMAL string — see
			// the TODO(go-live) amount-unit warning at the top of this file).
			const response = await axios.post(`${baseUrl}/checkouts`, this._buildCheckoutPayload(order), {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.zip, type: Type.seamless, steps: Steps.createOrder },
			});

			const checkout = response.data || {};
			if (checkout.uri) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: checkout.id });

				// Hand the Zip checkout uri back to the merchant via the seamless
				// envelope (mirrors the shipped PayPal seamless client).
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: checkout.uri,
				};
			}

			await this._persistCreateOrderFailure(order, 'CHECKOUT_FAILED', 'Zip checkout creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._errorRender('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const errCode = errBody.error_code || errBody.error?.code || errBody.code || null;
			const errMessage =
				errBody.message ||
				errBody.error?.message ||
				(Array.isArray(errBody.errors) ? errBody.errors.map((x) => x.message || x).join('; ') : null);
			const apiError = errMessage || e.message || 'Zip order creation failed';
			console.error('Error in createOrder zip_seamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (errCode && ZIP_VALIDATION_ERROR_CODES.includes(String(errCode).toLowerCase())) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(order, errCode || 'CREATE_ORDER_EXCEPTION', apiError, { source });
			return this._errorRender('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const headers = this._authHeaders(credential);
			const callback = order.callbackdata || {};

			// 1) Customer returned via a cancel/decline marker on the Zip page —
			// no acquirer call needed.
			const resultMarker = String(callback.result || '').toUpperCase();
			if (ZIP_CANCEL_RETURN_MARKERS.includes(resultMarker)) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on Zip page', order, {
					source: FAILURE_SOURCES.USER,
					code: resultMarker,
					message: 'Payment cancelled by customer on Zip page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}
			if (ZIP_DECLINE_RETURN_MARKERS.includes(resultMarker)) {
				return this._statusFailure('DECLINED', 'Payment declined on Zip page', order, {
					source: FAILURE_SOURCES.ACQUIRER,
					code: resultMarker,
					message: 'Payment declined on Zip page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 2) Charge already created — read it.
			if (order.acquirer_transaction_id) {
				const response = await axios.get(`${baseUrl}/charges/${order.acquirer_transaction_id}`, {
					headers,
					metadata: { reqId, order, name: AcqName.zip, type: Type.seamless, steps: Steps.statusCheck },
				});
				return this._chargeResult(response.data || {}, order);
			}

			// 3) Return carries a checkoutId — capture it into a charge (amount
			// modelled as a DECIMAL string — see the TODO(go-live) warning).
			const checkoutId = callback.checkoutId;
			if (checkoutId) {
				const response = await axios.post(
					`${baseUrl}/charges`,
					{
						authority: { type: 'checkout_id', value: checkoutId },
						amount: Number(order.amount).toFixed(2),
						currency: (order.curr_code || '').toUpperCase(),
						capture: true,
						reference: order.trans_id,
					},
					{
						headers,
						metadata: { reqId, order, name: AcqName.zip, type: Type.seamless, steps: Steps.statusCheck },
					}
				);
				const charge = response.data || {};
				if (charge.id) {
					await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: charge.id });
				}
				return this._chargeResult(charge, order);
			}

			return this._statusFailure('FAILED', 'No Zip payment reference received', order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'NO_RESPONSE_DATA',
				message: 'No Zip charge id or checkout id received',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		} catch (error) {
			console.error('Zip statusCheck error:', error.message);
			const source = error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END;
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Zip status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const chargeId = order.acquirer_transaction_id;
			if (!chargeId) {
				throw new Error('Unable to resolve Zip charge id for refund');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.zip, Type.seamless);
			const response = await axios.post(
				`${baseUrl}/refunds`,
				{ charge_id: chargeId, reason: 'requested_by_customer', amount: convertedAmount },
				{
					headers: this._authHeaders(credential),
					metadata: { reqId, order, name: AcqName.zip, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const refundData = response.data || {};
			return {
				success: true,
				status_code: refundData.state || 'REFUNDED',
				payment_ref: refundData.id || order.trans_id,
				payment_id: chargeId,
				raw_response: refundData,
			};
		} catch (err) {
			console.error('Zip refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			const errMessage = errBody.message || errBody.error?.message || null;
			return {
				success: false,
				message: errMessage || err.message,
				error_code: errBody.code || errBody.error?.code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles Zip charge state-change push notifications. The signature
	 * verification scheme is unconfirmed (TODO(go-live)) — the caller must
	 * re-confirm via statusCheck before fulfilment.
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.charge || body.data || body;
			const paymentId = payload.id || body.charge_id || query.charge_id || '';
			const state = String(payload.state || payload.status || body.state || '').toLowerCase();
			const isSuccess = ZIP_CHARGE_SUCCESS_STATES.includes(state);

			let failureDetails = {};
			if (!isSuccess && state) {
				const failureInput = classifyZipFailure(payload);
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: payload.state || payload.status || '',
					payment_ref: payload.reference || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Zip webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeaders(credential) {
		return {
			Authorization: `Bearer ${credential.API_KEY}`,
			'Zip-Version': credential.API_VERSION || DEFAULT_API_VERSION,
			'Content-Type': 'application/json',
		};
	}

	/**
	 * Builds the Zip Checkout payload. The amount is modelled as a DECIMAL
	 * string — see the TODO(go-live) amount-unit warning at the top of this file
	 * (US cents vs AU decimal MUST be confirmed per merchant/region).
	 */
	_buildCheckoutPayload(order) {
		const amountValue = Number(order.amount).toFixed(2);
		const billing = order.billing_details || {};
		const { firstName, lastName } = this._splitName(billing);
		const itemName = order.ord_title || order.desc || order.trans_id;
		return {
			type: 'standard',
			shopper: { first_name: firstName, last_name: lastName, email: billing.email || '' },
			order: {
				amount: amountValue,
				currency: (order.curr_code || '').toUpperCase(),
				items: [{ name: itemName, amount: amountValue, quantity: 1 }],
			},
			config: { redirect_uri: `${appUrl}/core/payment/response/${order._id}` },
			metadata: { order_id: order.trans_id },
		};
	}

	_splitName(billing) {
		if (billing.first_name || billing.last_name) {
			return { firstName: billing.first_name || '', lastName: billing.last_name || '' };
		}
		const parts = String(billing.name || '')
			.trim()
			.split(/\s+/)
			.filter(Boolean);
		const firstName = parts.shift() || '';
		return { firstName, lastName: parts.join(' ') };
	}

	_chargeResult(charge, order) {
		const state = String(charge.state || '').toLowerCase();
		const isSuccess = ZIP_CHARGE_SUCCESS_STATES.includes(state);
		let failureDetails = {};
		if (!isSuccess) {
			failureDetails = toStatusFailureFields(classifyZipFailure(charge));
		}
		return {
			success: isSuccess,
			data: {
				status: true,
				status_code: charge.state,
				payment_ref: order.trans_id,
				payment_id: charge.id || order.acquirer_transaction_id || '',
				raw_response: charge,
				...failureDetails,
			},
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
			console.error('Failed to persist Zip createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { ZipSeamlessClient };
