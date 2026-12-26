// src/modules/payment/acquirers/adyen/nonseamless/index.js
//
// Adyen Checkout API (v71) non-seamless / hosted integration via Payment Links.
// PayFlow creates a Payment Link and redirects the shopper to Adyen's hosted
// payment page; the result returns via the link's returnUrl and the
// AUTHORISATION webhook.
//
// NB: Built against Adyen's public Checkout API documentation. Endpoints and
// credential field names MUST be verified against the live merchant
// configuration before go-live. Refunds require the payment `pspReference`
// (delivered on the AUTHORISATION webhook and stored on
// `order.acquirer_transaction_id`), not the payment-link id.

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

const BASE_URL = 'https://checkout-test.adyen.com/v71';
const PAYMENT_LINKS_URL = `${BASE_URL}/paymentLinks`;

// Payment-link status. 'expired' is a customer-side failure (the shopper never
// paid before the link expired); active / completed / paid are non-failure.
const LINK_EXPIRED_STATE = 'expired';

/**
 * Builds the partial failure input for an unsuccessful Adyen notification or a
 * failed payment link. Adyen refusalReasonCodes are proprietary (not ISO 8583),
 * so an explicit message is always passed. A refusal referencing 3D Secure
 * (refusalReasonCode '11', or "3D"/"authenticat" in the reason) maps to '3DS'.
 * @param {object} data - Adyen notification fields ({ reason, refusalReasonCode }) or response ({ refusalReason })
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAdyenFailure(data, defaultStep) {
	const d = data || {};
	const reason = d.refusalReason || d.reason || null;
	const reasonCode = d.refusalReasonCode || null;
	const is3dsFailure = reasonCode === '11' || /3-?d|authenticat/i.test(String(reason || ''));
	return {
		source: FAILURE_SOURCES.ACQUIRER,
		code: reasonCode || null,
		message: reason || 'Adyen payment failed',
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class AdyenNonSeamlessClient extends IAcquirerClient {
	/**
	 * Create an Adyen Payment Link (hosted payment page) and redirect the shopper
	 * to it. The result returns via the returnUrl and the AUTHORISATION webhook.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const linkRequest = {
				merchantAccount: credential.MERCHANT_ACCOUNT,
				amount: {
					currency: order.curr_code.toUpperCase(),
					value: Math.round(Number(order.amount) * 100),
				},
				reference: order.trans_id,
				returnUrl: `${appUrl}/core/payment/response/${order._id}`,
				shopperEmail: order.customer_email,
				description: order.desc || `Order ${order.trans_id}`,
				metadata: { trans_id: order.trans_id },
			};
			if (order.curr_code && order.customer_country) {
				linkRequest.countryCode = order.customer_country;
			}

			const resp = await this.createPaymentLink(linkRequest, credential, order.trans_id);
			console.log('AdyenNonSeamlessClient createOrder response:', resp);
			if (resp.url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.id });

				return {
					success: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						action_url: resp.url,
					},
					action_url: resp.url,
				};
			}

			// Adyen answered without a hosted url and without throwing — persist
			// failure classification (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: 'CREATE_ORDER_FAILED',
							message: 'Adyen payment link creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: resp ? { id: resp.id || null, status: resp.status || null } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Adyen createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: 'Adyen payment link creation failed' },
			};
		} catch (e) {
			console.error('AdyenNonSeamlessClient createOrder error:', e.response?.data || e.message);
			const adyenErr = e.response?.data;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: adyenErr?.errorCode || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: adyenErr?.message || e.message || 'Adyen payment link creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: adyenErr
								? { status: adyenErr.status, errorCode: adyenErr.errorCode, errorType: adyenErr.errorType }
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Adyen createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.message || e.message || 'Adyen payment link creation failed',
				},
			};
		}
	}

	/** Query a Payment Link's status via GET /paymentLinks/{linkId}. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const baseUrl = credential.ORDER_URL || PAYMENT_LINKS_URL;
			const url = `${baseUrl.replace(/\/$/, '')}/${order.temp_order_id}`;

			const resp = await axios.get(url, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.adyen, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const s = resp.data;

			// Terminal failure state: 'expired' (the shopper never completed payment).
			// active / completed / paid states never produce failure_* fields — the
			// generic layer clears failure_reason on terminal success.
			let failureDetails = {};
			if (s.status === LINK_EXPIRED_STATE) {
				failureDetails = toStatusFailureFields({
					source: FAILURE_SOURCES.USER,
					code: 'link_expired',
					message: 'Adyen payment link expired before the shopper completed payment',
					step: FAILURE_STEPS.AUTHORIZATION,
				});
			}

			return {
				success: true,
				data: {
					status_code: s.status,
					payment_ref: s.reference || order.trans_id,
					payment_id: s.id,
					raw_response: s,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('AdyenNonSeamlessClient statusCheck error:', err.response?.data || err.message);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: err.message || 'Status check failed',
					raw_response: err.response?.data || { error: err.message },
				},
			};
		}
	}

	/**
	 * Refund a completed payment via POST /payments/{pspReference}/refunds. The
	 * pspReference arrives on the AUTHORISATION webhook and is stored on
	 * `order.acquirer_transaction_id` — the payment-link id cannot be refunded.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const pspReference = order.acquirer_transaction_id;
			if (!pspReference) {
				throw new Error('Missing pspReference for refund (not yet received via webhook)');
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.adyen, Type.nonseamless);
			const base = credential.REFUND_BASE_URL || BASE_URL;
			const url = `${base.replace(/\/$/, '')}/payments/${pspReference}/refunds`;
			const payload = {
				merchantAccount: credential.MERCHANT_ACCOUNT,
				amount: { currency: order.curr_code.toUpperCase(), value: convertedAmount },
				reference: `refund_${order.trans_id}`,
			};

			const resp = await axios.post(url, payload, {
				headers: {
					...this.authHeaders(credential),
					'Idempotency-Key': `refund_${order.trans_id}_${Date.now()}`,
				},
				metadata: { reqId, order, name: AcqName.adyen, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: resp.data.status, // e.g. "received"
				refundid: resp.data.pspReference,
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('AdyenNonSeamlessClient refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/** Process an inbound Adyen webhook notification into the normalized shape. */
	async webhook(webhookData) {
		const acquirerName = 'ADYEN_NONSEAMLESS';
		try {
			const body = webhookData?.body || webhookData || {};

			// Adyen ships two wire formats:
			//   1. JSON notifications  -> { notificationItems: [{ NotificationRequestItem: {...} }] }
			//   2. Standard (legacy)   -> flat form-urlencoded fields on the body itself
			//      (eventCode, merchantReference, pspReference, success, value, currency,
			//      additionalData.metadata.trans_id...).
			const item = body.notificationItems?.[0]?.NotificationRequestItem || body.NotificationRequestItem || body;

			const event = String(item?.eventCode || '').toUpperCase();

			// Resolve the PayFlow order trans_id. merchantReference mirrors the
			// `reference` we sent with the API request: order.trans_id for payments /
			// payment links, but `refund_${order.trans_id}` for refunds — strip the
			// prefix so refund notifications resolve to the original order.
			let transactionId = item?.merchantReference || item?.additionalData?.metadata?.trans_id;
			if (transactionId && String(transactionId).startsWith('refund_')) {
				transactionId = String(transactionId).slice('refund_'.length);
			}
			// Fallback for sub-events: Adyen echoes the original payment pspReference
			// in originalReference — resolved via order.acquirer_transaction_id.
			if (!transactionId && item?.originalReference) {
				transactionId = item.originalReference;
			}

			if (!event) {
				console.error('Invalid Adyen webhook data structure:', body);
				return {
					success: false,
					message: 'Invalid webhook data structure - missing eventCode',
					error: 'Invalid webhook structure',
					raw_response: body,
					acqName: acquirerName,
				};
			}

			// Non-transaction notifications (e.g. REPORT_AVAILABLE or a connectivity
			// test) carry no merchant reference — acknowledge them so Adyen stops
			// retrying, without touching any order.
			if (!transactionId) {
				return {
					success: true,
					isTestWebhook: true,
					message: 'Adyen non-transaction webhook acknowledged',
					event,
					acqName: acquirerName,
				};
			}

			const success = String(item.success) === 'true';

			// Map Adyen eventCode to internal status code (mirrors NGenius SL mapping).
			let statusCode;
			switch (event) {
				case 'AUTHORISATION':
				case 'AUTHORISATION_SUCCESS':
					statusCode = success ? 'AUTHORIZED' : 'FAILED';
					break;
				case 'CAPTURE':
				case 'CAPTURE_SUCCESS':
					statusCode = success ? 'CAPTURED' : 'FAILED';
					break;
				case 'REFUND':
				case 'REFUND_SUCCESS':
					statusCode = success ? 'REFUNDED' : 'REFUND_FAILED';
					break;
				case 'CANCELLATION':
				case 'CANCELLATION_SUCCESS':
					statusCode = success ? 'CANCELLED' : 'FAILED';
					break;
				default:
					statusCode = success ? event : 'FAILED';
			}

			// Failure classification, gated on unsuccessful notifications only (additive —
			// successful events never produce failure_* fields).
			let failureDetails = {};
			if (!success) {
				failureDetails = toStatusFailureFields(classifyAdyenFailure(item, FAILURE_STEPS.WEBHOOK));
			}

			// The payment pspReference arrives on the AUTHORISATION/CAPTURE webhook —
			// persist it on the order so refunds (which require pspReference, not the
			// payment-link id) work. Refund/cancel sub-events carry their own
			// pspReference and must not clobber the original payment's.
			const isPaymentEvent =
				event === 'AUTHORISATION' ||
				event === 'AUTHORISATION_SUCCESS' ||
				event === 'CAPTURE' ||
				event === 'CAPTURE_SUCCESS';
			if (item.pspReference && isPaymentEvent) {
				try {
					await Order.updateOne({ trans_id: transactionId }, { acquirer_transaction_id: item.pspReference });
				} catch (dbErr) {
					console.error('Failed to persist Adyen pspReference on order:', dbErr.message);
				}
			}

			return {
				success: true,
				status_code: statusCode,
				amount: body.value || item.amount?.value || null,
				transaction_id: transactionId,
				pay_id: item.pspReference || '',
				req_body: body,
				acqName: acquirerName,
				message: 'Adyen webhook processed successfully',
				event,
				data: {
					status_code: statusCode,
					payment_id: item.pspReference,
					payment_ref: transactionId,
					event_type: event,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('AdyenNonSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
				acqName: acquirerName,
			};
		}
	}

	/** Create a Payment Link (X-API-Key auth, JSON, idempotent). */
	async createPaymentLink(data, credential, idempotencyKey) {
		const url = credential.ORDER_URL || PAYMENT_LINKS_URL;
		const resp = await axios.post(url, data, {
			headers: {
				...this.authHeaders(credential),
				'Idempotency-Key': idempotencyKey,
			},
			metadata: { name: AcqName.adyen, type: Type.nonseamless, steps: Steps.createOrder },
		});
		return resp.data;
	}

	/** Standard Adyen auth headers (API key + JSON). */
	authHeaders(credential) {
		return {
			'X-API-Key': credential.API_KEY,
			'Content-Type': 'application/json',
		};
	}
}

module.exports = { AdyenNonSeamlessClient };
