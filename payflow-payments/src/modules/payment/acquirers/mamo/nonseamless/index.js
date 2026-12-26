const crypto = require('crypto');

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

// Mamo (MamoPay) hosted-payment-link non-seamless client.
//
// Flow: create a payment link (POST /links) → redirect the customer to
// `payment_url` on Mamo's hosted page. Mamo redirects back to our response URL;
// statusCheck reads the charges created against the link. Card data never
// touches PayFlow — Mamo is hosted/tokenisation only, so a seamless (SL) client
// is not applicable.
//
// TODO(go-live): verify against the merchant's Mamo account —
// - Base URLs: prod `https://api.mamopay.com/manage_api/v1`, sandbox
//   `https://sandbox.dev.business.mamopay.com/manage_api/v1`.
// - Auth: `Authorization: Bearer <API_KEY>` (credential key `API_KEY`).
// - Amounts are MAJOR units (AED decimal) for both links and refunds.
// - Link fields: `enable_message` / `enable_tips` disabled below; confirm the
//   exact one-time-use link flag field name (not set here).
// - Charge status meanings assumed: `captured` / `paid` = success, `failed`,
//   `cancelled`.
// - Refunds are POST /refunds keyed by `charge_id`.
// - Webhook signature: HMAC-SHA256 over the raw body compared against the
//   `x-mamo-signature` header (credential key `WEBHOOK_SECRET`) — confirm
//   header name and signing scheme.

const DEFAULT_BASE_URL = 'https://api.mamopay.com/manage_api/v1';

// Mamo charge statuses (lower-cased for comparison).
const MAMO_SUCCESS_STATUSES = ['captured', 'paid'];
const MAMO_USER_CANCEL_STATUSES = ['cancelled', 'canceled'];

/**
 * Classifies a non-success Mamo charge into the shared failure_reason shape.
 * `cancelled` on the hosted page maps to USER; everything else (including
 * `failed`) is an acquirer-side decline. Step is 3DS when the failure text is
 * authentication-related, otherwise AUTHORIZATION.
 * @param {object} charge - Mamo charge object ({ status, failure_reason, failure_message, error_code, ... })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyMamoFailure(charge = {}) {
	const status = String(charge.status || '').toLowerCase();
	const code = charge.failure_code || charge.error_code || charge.status || null;
	const acquirerText = charge.failure_reason || charge.failure_message || charge.error_message || null;
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(acquirerText || '');
	let source = FAILURE_SOURCES.ACQUIRER;
	if (MAMO_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
	}
	let fallbackMessage;
	if (source === FAILURE_SOURCES.USER) {
		fallbackMessage = 'Payment cancelled by customer on Mamo page';
	} else {
		fallbackMessage = `Mamo payment failed (${code || 'FAILED'})`;
	}
	let step;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = FAILURE_STEPS.AUTHORIZATION;
	}
	return {
		source,
		code,
		message: acquirerText || fallbackMessage,
		step,
	};
}

class MamoNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.mamo, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Mamo credentials');
			return this._createErrorResponse('Mamo configuration error');
		}

		try {
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const payload = {
				title: order.ord_title || order.desc || order.trans_id,
				// Mamo amounts are MAJOR units (AED decimal) — do not convert.
				amount: Number(order.amount),
				amount_currency: (order.curr_code || 'AED').toUpperCase(),
				return_url: responseUrl,
				failure_return_url: responseUrl,
				external_id: order.trans_id,
				capture_email: true,
				enable_message: false,
				enable_tips: false,
			};

			const response = await axios.post(`${baseUrl}/links`, payload, {
				headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.mamo, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const link = response.data || {};
			if (link.id && link.payment_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: link.id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: link.payment_url,
						form_fields: { payment_link_id: link.id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.mamo}_${Type.nonseamless}`,
				};
			}

			const message = link.message || link.error_message || 'Mamo payment link creation failed';
			await this._persistCreateOrderFailure(order, link.error_code || 'CREATE_LINK_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError =
				errBody?.message || errBody?.error_message || errBody?.errors?.[0] || e.message || 'Mamo link creation failed';
			console.error('Error in createOrder mamo_nonseamless', apiError);
			// Auth/validation rejections (401/403/400/422) mean our request or
			// configuration is wrong → OUR_END; other acquirer responses are
			// ACQUIRER; pure network/exception errors are OUR_END.
			const httpStatus = e.response?.status;
			let source;
			if (!e.response || [400, 401, 403, 422].includes(httpStatus)) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(
				order,
				errBody?.error_code || String(httpStatus || 'CREATE_ORDER_EXCEPTION'),
				apiError,
				{ source }
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const linkId = order.temp_order_id || order.callbackdata?.payment_link_id;
			if (!linkId) {
				return this._statusFailure('FAILED', 'No Mamo payment link reference found', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Mamo payment link id found on the order',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/charges?payment_link_id=${encodeURIComponent(linkId)}`, {
				headers: { Authorization: `Bearer ${credential.API_KEY}` },
				metadata: { reqId, order, name: AcqName.mamo, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			// Mamo list endpoints wrap results in `data` (most recent first —
			// TODO(go-live): confirm ordering).
			const body = response.data || {};
			let charges;
			if (Array.isArray(body.data)) {
				charges = body.data;
			} else if (Array.isArray(body)) {
				charges = body;
			} else {
				charges = [];
			}
			const charge = charges[0] || null;

			if (!charge) {
				return this._statusFailure('PENDING', 'No charge found for Mamo payment link', order, {
					source: FAILURE_SOURCES.USER,
					code: 'LINK_NOT_PAID',
					message: 'Customer did not complete payment on the Mamo page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			if (charge.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: charge.id });
			}

			const status = String(charge.status || '').toLowerCase();
			const isSuccess = MAMO_SUCCESS_STATUSES.includes(status);
			let failureDetails;
			if (isSuccess) {
				failureDetails = {};
			} else {
				failureDetails = toStatusFailureFields(classifyMamoFailure(charge));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: charge.status,
					payment_ref: charge.external_id || order.trans_id,
					payment_id: charge.id || '',
					raw_response: charge,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Mamo statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Mamo status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const chargeId = order.acquirer_transaction_id;
			if (!chargeId) {
				return { success: false, message: 'No Mamo charge id found on the order for refund' };
			}

			const refundRequest = {
				charge_id: chargeId,
				// Mamo refund amounts are MAJOR units (AED decimal).
				amount: convertRefundAmount(refundAmount, AcqName.mamo, Type.nonseamless),
			};

			const response = await axios.post(`${baseUrl}/refunds`, refundRequest, {
				headers: { Authorization: `Bearer ${credential.API_KEY}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.mamo, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const refundResult = response.data || {};
			if (refundResult.id) {
				return {
					success: true,
					status_code: refundResult.status || 'REFUNDED',
					payment_ref: refundResult.id,
					payment_id: chargeId,
					raw_response: refundResult,
				};
			}
			return { success: false, message: refundResult.message || refundResult.error_message || 'Mamo refund failed' };
		} catch (err) {
			console.error('Mamo refund error:', err.response?.data || err.message);
			return { success: false, message: err.response?.data?.message || err.message };
		}
	}

	/**
	 * Verifies a Mamo webhook: HMAC-SHA256 of the raw body keyed by the webhook
	 * secret, compared against the `x-mamo-signature` header (TODO(go-live):
	 * confirm header name and signing scheme with Mamo).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { WEBHOOK_SECRET } = credential || {};
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const signature = headers['x-mamo-signature'] || webhookData?.signature || '';

			let verified = false;
			if (WEBHOOK_SECRET && signature) {
				const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const charge = body.data || body;
			const status = String(charge.status || '').toLowerCase();
			const isSuccess = MAMO_SUCCESS_STATUSES.includes(status);
			let failureDetails;
			if (verified && !isSuccess) {
				failureDetails = toStatusFailureFields({
					...classifyMamoFailure(charge),
					step: FAILURE_STEPS.WEBHOOK,
				});
			} else {
				failureDetails = {};
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: charge.status,
					payment_ref: charge.external_id || charge.payment_link_id,
					payment_id: charge.id,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Mamo webhook error:', error.message);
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
			console.error('Failed to persist Mamo createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { MamoNonSeamlessClient };
