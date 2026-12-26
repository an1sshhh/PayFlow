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

// GoCardless bank direct-debit non-seamless client (Billing Request Flow).
//
// Flow: create a Billing Request (payment_request in MINOR units) → create a
// Billing Request Flow with our redirect/exit URIs → redirect the customer to
// `authorisation_url` where GoCardless collects the bank mandate. GoCardless
// redirects back to our response URL; statusCheck reads the billing request
// (and the created payment, if any). Webhooks are HMAC-SHA256 signed over the
// raw body (`Webhook-Signature` header, hex digest).
//
// NOTE: direct debit is ASYNC — money settles over days. A payment in
// `pending_submission` / `submitted` is accepted-but-not-settled; only
// `confirmed` / `paid_out` means funds moved. We treat all four as success so
// the order is not failed while the debit is in flight.
//
// TODO(go-live): confirm against the merchant's GoCardless account —
// - BASE_URL (live `https://api.gocardless.com`, sandbox
//   `https://api-sandbox.gocardless.com`) and credential names
//   ACCESS_TOKEN / WEBHOOK_SECRET.
// - `GoCardless-Version: 2015-07-06` header value.
// - Amounts are MINOR units (pence/cents) — order.amount is major units here
//   and is converted with Math.round(amount * 100).
// - `convertRefundAmount` has NO GOCARDLESS case yet, so it returns the raw
//   system refund amount; a minor-units case (× 100, like ADYEN/AFS) must be
//   added in `shared/utils/common.js` before refunds go live.
// - Refunds require `total_amount_confirmation` = TOTAL amount refunded so
//   far for the payment (including this refund) — correct for the first/full
//   refund only; partial-refund sequences need the running total.
// - Webhook signature: hex HMAC-SHA256 of the raw request body keyed by the
//   endpoint's webhook secret, in the `Webhook-Signature` header.

const DEFAULT_BASE_URL = 'https://api.gocardless.com';
const GOCARDLESS_VERSION = '2015-07-06';

// Billing request terminal statuses ('pending' / 'ready_to_fulfil' are in-flight).
const BILLING_REQUEST_SUCCESS_STATUS = 'fulfilled';
const BILLING_REQUEST_CANCELLED_STATUS = 'cancelled';

// Payment statuses. Direct debit is async: 'pending_submission' / 'submitted'
// are accepted-but-unsettled and count as success (see note above).
const PAYMENT_SUCCESS_STATUSES = ['pending_submission', 'submitted', 'confirmed', 'paid_out'];
const PAYMENT_FAILURE_STATUSES = ['failed', 'cancelled', 'customer_approval_denied', 'charged_back'];

// Webhook `events[].action` values for payment/mandate resources.
const WEBHOOK_SUCCESS_ACTIONS = ['submitted', 'confirmed', 'paid_out'];
const WEBHOOK_FAILURE_ACTIONS = ['failed', 'cancelled', 'customer_approval_denied', 'charged_back'];

/**
 * Classifies a failed GoCardless payment / billing request / webhook event.
 * GoCardless surfaces the machine-readable reason as `details.cause` on
 * webhook events (e.g. `insufficient_funds`, `mandate_cancelled`,
 * `bank_account_closed`) with a human `details.description`; billing requests
 * and payments carry a `status`. Customer-side cancellation/denial maps to
 * USER; bank/mandate failures map to ACQUIRER. There is no card 3DS — the
 * step is AUTHORIZATION (bank authorisation of the mandate/debit).
 * @param {object} payload - { status, cause, description, message, code }
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyGocardlessFailure(payload = {}) {
	const status = String(payload.status || '').toLowerCase();
	const cause = String(payload.cause || '').toLowerCase();
	const code = payload.cause || payload.code || payload.status || null;
	const message = payload.description || payload.message || null;
	const isUserCancel =
		status === BILLING_REQUEST_CANCELLED_STATUS ||
		status === 'cancelled' ||
		status === 'customer_approval_denied' ||
		cause === 'billing_request_cancelled' ||
		cause === 'customer_approval_denied';
	let source = FAILURE_SOURCES.ACQUIRER;
	let fallbackMessage = `GoCardless payment failed (${code || 'FAILED'})`;
	if (isUserCancel) {
		source = FAILURE_SOURCES.USER;
		fallbackMessage = 'Payment cancelled by customer on GoCardless page';
	}
	return {
		source,
		code,
		message: message || fallbackMessage,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class GocardlessNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.gocardless, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { ACCESS_TOKEN } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!ACCESS_TOKEN) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required GoCardless credentials');
			return this._createErrorResponse('GoCardless configuration error');
		}

		try {
			// Step 1 — create the billing request (amount in MINOR units).
			const billingRequestPayload = {
				billing_request: {
					payment_request: {
						description: order.desc || order.ord_title || order.trans_id,
						amount: Math.round(Number(order.amount) * 100),
						currency: (order.curr_code || '').toUpperCase(),
					},
				},
			};
			const brResponse = await axios.post(`${baseUrl}/billing_requests`, billingRequestPayload, {
				headers: this._headers(credential, order.trans_id),
				metadata: { reqId, order, name: AcqName.gocardless, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const billingRequestId = brResponse.data?.billing_requests?.id;
			if (!billingRequestId) {
				await this._persistCreateOrderFailure(
					order,
					'CREATE_BILLING_REQUEST_FAILED',
					'GoCardless billing request creation failed',
					{ source: FAILURE_SOURCES.ACQUIRER }
				);
				return this._createErrorResponse('Payment processing error');
			}

			// Step 2 — create the billing request flow to get the hosted page URL.
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const flowPayload = {
				billing_request_flows: {
					redirect_uri: responseUrl,
					exit_uri: responseUrl,
					links: { billing_request: billingRequestId },
				},
			};
			const flowResponse = await axios.post(`${baseUrl}/billing_request_flows`, flowPayload, {
				headers: this._headers(credential, `${order.trans_id}-flow`),
				metadata: { reqId, order, name: AcqName.gocardless, type: Type.nonseamless, steps: Steps.payOrder },
			});

			const authorisationUrl = flowResponse.data?.billing_request_flows?.authorisation_url;
			if (!authorisationUrl) {
				await this._persistCreateOrderFailure(
					order,
					'CREATE_FLOW_FAILED',
					'GoCardless billing request flow creation failed',
					{ source: FAILURE_SOURCES.ACQUIRER }
				);
				return this._createErrorResponse('Payment processing error');
			}

			await Order.updateOne({ _id: order._id }, { temp_order_id: billingRequestId });

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.REDIRECT,
				render_data: {
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: authorisationUrl,
					form_fields: { billing_request_id: billingRequestId },
					method: 'GET',
				},
				acquirer_type: `${AcqName.gocardless}_${Type.nonseamless}`,
			};
		} catch (e) {
			// GoCardless API errors: { error: { type, code, message, errors: [...] } }.
			// type validation_failed / invalid_api_usage means our request was bad
			// (OUR_END); other error bodies are acquirer-side; no response = network.
			const apiError = e.response?.data?.error;
			const apiMessage =
				apiError?.message || apiError?.errors?.[0]?.message || e.message || 'GoCardless order creation failed';
			console.error('Error in createOrder gocardless_nonseamless', apiMessage);
			let source;
			if (apiError && (apiError.type === 'validation_failed' || apiError.type === 'invalid_api_usage')) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (e.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			await this._persistCreateOrderFailure(order, apiError?.type || 'CREATE_ORDER_EXCEPTION', apiMessage, { source });
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const billingRequestId = order.temp_order_id || order.callbackdata?.billing_request_id;
			if (!billingRequestId) {
				return this._statusFailure('FAILED', 'No billing request reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No GoCardless billing request id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const brResponse = await axios.get(`${baseUrl}/billing_requests/${billingRequestId}`, {
				headers: this._headers(credential),
				metadata: { reqId, order, name: AcqName.gocardless, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const billingRequest = brResponse.data?.billing_requests || {};
			const links = billingRequest.links || {};
			const paymentId = links.payment_request_payment || links.payment || '';
			if (paymentId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: paymentId });
			}

			// 'fulfilled' = mandate + payment created (accepted); the debit itself
			// settles asynchronously over the following days.
			let statusCode = billingRequest.status;
			let isSuccess = billingRequest.status === BILLING_REQUEST_SUCCESS_STATUS;
			let failureInput = null;
			if (billingRequest.status === BILLING_REQUEST_CANCELLED_STATUS) {
				failureInput = classifyGocardlessFailure(billingRequest);
			}

			// Refine with the created payment's own status when available.
			let payment = null;
			if (paymentId) {
				const payResponse = await axios.get(`${baseUrl}/payments/${paymentId}`, {
					headers: this._headers(credential),
					metadata: { reqId, order, name: AcqName.gocardless, type: Type.nonseamless, steps: Steps.statusCheck },
				});
				payment = payResponse.data?.payments || null;
				if (payment?.status) {
					statusCode = payment.status;
					isSuccess = PAYMENT_SUCCESS_STATUSES.includes(payment.status);
					if (PAYMENT_FAILURE_STATUSES.includes(payment.status)) {
						failureInput = classifyGocardlessFailure(payment);
					}
				}
			}

			let failureDetails = {};
			if (!isSuccess && failureInput) {
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: statusCode,
					payment_ref: order.trans_id,
					payment_id: paymentId || billingRequest.id || '',
					raw_response: { billing_request: billingRequest, payment },
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('GoCardless statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'GoCardless status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.acquirer_transaction_id;
			if (!paymentId) {
				return { success: false, message: 'No GoCardless payment id on order to refund' };
			}

			// See go-live note: convertRefundAmount has no GOCARDLESS case yet and
			// currently passes the raw system amount through; GoCardless expects
			// MINOR units and total_amount_confirmation must equal the running
			// refunded total for the payment.
			const amount = convertRefundAmount(refundAmount, AcqName.gocardless, Type.nonseamless);
			const refundPayload = {
				refunds: {
					amount,
					total_amount_confirmation: amount,
					links: { payment: paymentId },
				},
			};
			// Cryptographically random suffix so repeated partial refunds on the
			// same order do not collide on the idempotency key.
			const idempotencyKey = `${order.trans_id}-refund-${crypto.randomInt(1000, 10000)}`;
			const response = await axios.post(`${baseUrl}/refunds`, refundPayload, {
				headers: this._headers(credential, idempotencyKey),
				metadata: { reqId, order, name: AcqName.gocardless, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const refund = response.data?.refunds;
			if (refund?.id) {
				return {
					success: true,
					status_code: refund.status || 'submitted',
					payment_ref: refund.id,
					payment_id: paymentId,
					raw_response: response.data,
				};
			}
			return { success: false, message: response.data };
		} catch (err) {
			const apiMessage = err.response?.data?.error?.message || err.message;
			console.error('GoCardless refund error:', apiMessage);
			return { success: false, message: apiMessage };
		}
	}

	/**
	 * Verifies a GoCardless webhook: hex HMAC-SHA256 of the raw request body
	 * keyed by the endpoint's webhook secret, compared against the
	 * `Webhook-Signature` header. Then classifies the payment/mandate event.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { WEBHOOK_SECRET } = credential;
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const signature = headers['webhook-signature'] || headers['Webhook-Signature'] || webhookData.signature || '';

			let verified = false;
			if (WEBHOOK_SECRET && signature) {
				const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const events = Array.isArray(body.events) ? body.events : [];
			const event =
				events.find((e) => e.resource_type === 'payments' || e.resource_type === 'mandates') || events[0] || {};
			const action = String(event.action || '').toLowerCase();
			const links = event.links || {};

			let failureDetails = {};
			if (verified && WEBHOOK_FAILURE_ACTIONS.includes(action)) {
				const details = event.details || {};
				const classified = classifyGocardlessFailure({
					status: action,
					cause: details.cause,
					description: details.description,
				});
				failureDetails = toStatusFailureFields({ ...classified, step: FAILURE_STEPS.WEBHOOK });
			}

			return {
				success: verified && WEBHOOK_SUCCESS_ACTIONS.includes(action),
				verified,
				data: {
					status_code: action,
					payment_ref: links.billing_request || '',
					payment_id: links.payment || '',
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('GoCardless webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_headers(credential, idempotencyKey) {
		const headers = {
			Authorization: `Bearer ${credential.ACCESS_TOKEN}`,
			'GoCardless-Version': GOCARDLESS_VERSION,
			'Content-Type': 'application/json',
		};
		if (idempotencyKey) {
			headers['Idempotency-Key'] = idempotencyKey;
		}
		return headers;
	}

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
			console.error('Failed to persist GoCardless createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { GocardlessNonSeamlessClient };
