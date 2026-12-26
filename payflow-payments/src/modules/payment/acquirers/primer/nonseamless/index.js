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

// Primer non-seamless client.
//
// *** ORCHESTRATOR — DOUBLE-ORCHESTRATION CAVEAT ***
// Primer is itself a payment ORCHESTRATOR: it routes each payment to a
// downstream acquirer/processor based on the merchant's Primer workflow
// configuration. PayFlow routing to Primer means DOUBLE orchestration — the
// actual acquirer, routing rules, retries, and 3DS behaviour are governed by
// the merchant's Primer dashboard workflows, not by PayFlow. Decline codes and
// processor data in Primer responses originate from whichever downstream
// processor Primer selected.
//
// Flow: create a Client Session (POST /client-session, X-Api-Key auth) →
// receive `clientToken` → the customer completes payment via Primer's
// Universal Checkout (Primer.js drop-in) rendered with that clientToken →
// statusCheck reads the resulting payment via the Payments API.
//
// TODO(go-live) — verify against the merchant's Primer account:
// - Base URLs: sandbox `https://api.sandbox.primer.io`, prod
//   `https://api.primer.io` (credential.BASE_URL overrides).
// - Auth: `X-Api-Key: <API key>` + `X-Api-Version: 2.4` header names/values
//   (credential.API_KEY / credential.API_VERSION).
// - HOSTED MECHANISM (UNVERIFIED): Primer's Universal Checkout is a FRONTEND
//   SDK (Primer.js), not a Primer-hosted redirect page. This client redirects
//   to `credential.HOSTED_URL` (or a PayFlow-served checkout page) carrying the
//   clientToken, and that page must load Primer.js and call
//   `Primer.showUniversalCheckout(clientToken)`. Confirm at go-live whether a
//   Primer-hosted page exists or the PayFlow-served page must be built.
// - Amounts are MINOR units everywhere (client-session, refunds).
// - Payment statuses: SETTLED / AUTHORIZED → success; SETTLING / PENDING →
//   pending; DECLINED / FAILED / CANCELLED → failure.
// - Webhook signature: Primer signs webhook notifications — verify the exact
//   header name (`x-signature` assumed) and HMAC scheme with the configured
//   signing secret (credential.WEBHOOK_SECRET).
// - SL NOT APPLICABLE: Primer collects card data via its SDK / tokenization
//   (Universal Checkout); there is no raw-card server-to-server API, so a
//   seamless client cannot be built.

const DEFAULT_BASE_URL = 'https://api.sandbox.primer.io';
const DEFAULT_API_VERSION = '2.4';

// Primer payment statuses.
const PRIMER_SUCCESS_STATUSES = ['SETTLED', 'AUTHORIZED'];
const PRIMER_FAILURE_STATUSES = ['DECLINED', 'FAILED', 'CANCELLED'];

/**
 * Classifies a non-success Primer payment. Primer surfaces decline detail
 * under `statusReason` ({ type, code, message, declineType }) and processor
 * data under `processor`. Because Primer is an orchestrator, these codes
 * originate from whichever downstream processor Primer routed to — they are
 * not guaranteed to be ISO 8583, so an explicit message is always passed.
 * CANCELLED maps to USER; DECLINED/FAILED map to ACQUIRER; 3DS-related
 * failure text maps step to 3DS.
 * @param {object} payment - Primer payment object
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPrimerFailure(payment = {}) {
	const statusReason = payment.statusReason || {};
	const code = statusReason.code || statusReason.declineType || statusReason.type || payment.status || null;
	const message = statusReason.message || statusReason.declineType || statusReason.type || 'Payment failed at Primer';
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(message);
	const isUser = payment.status === 'CANCELLED';
	let source;
	if (isUser) {
		source = FAILURE_SOURCES.USER;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
	}
	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = FAILURE_STEPS.AUTHORIZATION;
	}
	let finalMessage;
	if (isUser) {
		finalMessage = 'Payment cancelled by customer';
	} else {
		finalMessage = message;
	}
	return { source, code, message: finalMessage, step };
}

class PrimerNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.primer, Type.nonseamless);
	}

	_headers(credential) {
		return {
			'X-Api-Key': credential.API_KEY,
			'X-Api-Version': credential.API_VERSION || DEFAULT_API_VERSION,
			'Content-Type': 'application/json',
		};
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		// TODO(go-live): confirm the hosted mechanism — Primer Universal Checkout
		// is a frontend SDK; this page must host Primer.js with the clientToken.
		const hostedUrl = credential.HOSTED_URL || `${appUrl}/core/payment/primer/checkout`;

		if (!API_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Primer credentials');
			return this._createErrorResponse('Primer configuration error');
		}

		try {
			const billing = order.billing_details || {};
			const payload = {
				orderId: order.trans_id,
				currencyCode: (order.curr_code || '').toUpperCase(),
				// Primer amounts are always MINOR units.
				amount: Math.round(Number(order.amount) * 100),
				order: {
					lineItems: [
						{
							itemId: order.trans_id,
							description: order.ord_title || order.desc || order.trans_id,
							amount: Math.round(Number(order.amount) * 100),
							quantity: 1,
						},
					],
				},
				customer: billing.email ? { emailAddress: billing.email } : undefined,
			};

			const response = await axios.post(`${baseUrl}/client-session`, payload, {
				headers: this._headers(credential),
				metadata: { reqId, order, name: AcqName.primer, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const session = response.data || {};
			if (session.clientToken) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: order.trans_id });

				const params = new URLSearchParams({
					clientToken: session.clientToken,
					orderId: order.trans_id,
					successUrl: `${appUrl}/core/payment/response/${order._id}`,
					failUrl: `${appUrl}/core/payment/response/${order._id}`,
				});

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: `${hostedUrl}?${params.toString()}`,
						form_fields: { clientToken: session.clientToken },
						method: 'GET',
					},
					acquirer_type: `${AcqName.primer}_${Type.nonseamless}`,
				};
			}

			const message = session.message || 'Primer client session creation failed';
			await this._persistCreateOrderFailure(order, session.errorId || 'CREATE_SESSION_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.description || errBody?.message || e.message || 'Primer client session failed';
			console.error('Error in createOrder primer_nonseamless', apiError);
			let source;
			if (e.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			await this._persistCreateOrderFailure(order, errBody?.errorId || 'CREATE_ORDER_EXCEPTION', apiError, {
				source,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.callbackdata?.payment_id || order.acquirer_transaction_id;

			let payment;
			if (paymentId) {
				const response = await axios.get(`${baseUrl}/payments/${paymentId}`, {
					headers: this._headers(credential),
					metadata: { reqId, order, name: AcqName.primer, type: Type.nonseamless, steps: Steps.statusCheck },
				});
				payment = response.data || {};
			} else {
				const response = await axios.get(`${baseUrl}/payments`, {
					headers: this._headers(credential),
					params: { order_id: order.trans_id },
					metadata: { reqId, order, name: AcqName.primer, type: Type.nonseamless, steps: Steps.statusCheck },
				});
				payment = response.data?.data?.[0];
			}

			if (!payment || !payment.id) {
				return this._statusFailure('FAILED', 'No Primer payment found for order', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_PAYMENT_FOUND',
					message: 'No Primer payment found for order',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: payment.id });

			const isSuccess = PRIMER_SUCCESS_STATUSES.includes(payment.status);
			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyPrimerFailure(payment));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: payment.status,
					payment_ref: payment.orderId || order.trans_id,
					payment_id: payment.id,
					raw_response: payment,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Primer statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Primer status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.acquirer_transaction_id;
			if (!paymentId) {
				return { success: false, message: 'No Primer payment id on order for refund' };
			}

			const refundRequest = {
				// Primer refund amounts are MINOR units.
				amount: convertRefundAmount(refundAmount, AcqName.primer, Type.nonseamless),
				reason: 'Requested by merchant',
			};

			const response = await axios.post(`${baseUrl}/payments/${paymentId}/refund`, refundRequest, {
				headers: this._headers(credential),
				metadata: { reqId, order, name: AcqName.primer, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const refundResult = response.data || {};
			if (refundResult.id) {
				return {
					success: true,
					status_code: refundResult.status,
					payment_ref: refundResult.orderId || order.trans_id,
					payment_id: refundResult.id,
					raw_response: refundResult,
				};
			}
			return { success: false, message: refundResult.description || 'Primer refund failed' };
		} catch (err) {
			console.error('Primer refund error:', err.message);
			return { success: false, message: err.response?.data?.description || err.message };
		}
	}

	/**
	 * Handles a Primer webhook notification. Primer signs webhooks — when a
	 * signing secret is configured the HMAC-SHA256 of the raw body is compared
	 * against the `x-signature` header (TODO(go-live): verify Primer's exact
	 * header name and signing scheme).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { WEBHOOK_SECRET } = credential || {};
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const signature = headers['x-signature'] || webhookData.signature || '';

			let verified = false;
			if (WEBHOOK_SECRET && signature) {
				const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const payment = body.payment || body.data || body;
			const isSuccess = PRIMER_SUCCESS_STATUSES.includes(payment.status);
			let failureDetails = {};
			if (verified && !isSuccess && PRIMER_FAILURE_STATUSES.includes(payment.status)) {
				failureDetails = toStatusFailureFields(classifyPrimerFailure(payment));
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: payment.status,
					payment_ref: payment.orderId,
					payment_id: payment.id,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Primer webhook error:', error.message);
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
			console.error('Failed to persist Primer createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PrimerNonSeamlessClient };
