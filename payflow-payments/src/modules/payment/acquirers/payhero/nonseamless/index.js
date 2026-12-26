const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// PayHero non-seamless client — live M-Pesa STK aggregator (Kenya).
//
// Flow: single S2S call — POST `/payments` triggers the M-Pesa STK push and
// the customer approves the prompt on their phone. This is NOT a redirect and
// NOT card: createOrder returns a RENDER response (view `mpesa_stk`) telling
// the frontend the push was sent and to poll
// `${appUrl}/core/payment/response/:orderId`. The final result arrives via
// the PayHero callback (`response.Status`) on
// `/core/acquirer_webhook/payhero`; statusCheck falls back to
// `GET /transaction-status?reference=...`. Seamless mode is not applicable
// (mobile money — no card, no raw PAN). Refunds are not supported.
//
// TODO(go-live): verify against the merchant's PayHero account:
// - Base URL: `https://backend.payhero.co.ke/api/v2` (credential.BASE_URL
//   overrides).
// - Credential names: API_USERNAME, API_PASSWORD (Basic
//   base64(API_USERNAME:API_PASSWORD)), CHANNEL_ID (payment channel id).
// - STK flow: no redirect — createOrder queues the push
//   ({ success: true, status: 'QUEUED', reference, CheckoutRequestID });
//   result arrives via callback_url / polling only.
// - Status vocabulary on `/transaction-status`: SUCCESS / FAILED /
//   QUEUED / PENDING — confirm the exact casing and any additional states.
// - Amount is an INTEGER in KES (no decimals); phone format 07XXXXXXXX or
//   2547XXXXXXXX — confirm which PayHero expects.
// - Receipt field on status/callback (MpesaReceiptNumber /
//   third_party_reference) — confirm which carries the M-Pesa receipt.
// - Refund: PayHero exposes no refund API — reversals are handled outside
//   this integration.

const DEFAULT_BASE_URL = 'https://backend.payhero.co.ke/api/v2';

// PayHero /transaction-status values that mean the STK push is still in
// flight (customer has not yet acted on the prompt).
const PAYHERO_PENDING_STATUSES = ['QUEUED', 'PENDING'];

/**
 * Classifies a failed PayHero status into the shared failure shape. Only
 * called for terminal failures — SUCCESS is handled by the caller and
 * QUEUED/PENDING are pending (no failure fields). A description mentioning a
 * user cancellation (M-Pesa "Request cancelled by user") maps to USER;
 * everything else that PayHero reports as FAILED is ACQUIRER.
 * @param {string|null|undefined} status - PayHero status (e.g. 'FAILED')
 * @param {string|null|undefined} description - PayHero/M-Pesa result description
 * @param {string} [step] - Pipeline step for failure_reason.step
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPayheroFailure(status, description, step = FAILURE_STEPS.AUTHORIZATION) {
	const code = status != null ? String(status) : null;
	const desc = description || '';
	let source;
	let message;
	if (/cancel/i.test(desc)) {
		source = FAILURE_SOURCES.USER;
		message = description || 'Request cancelled by user on phone';
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = description || `PayHero payment failed (${code || 'FAILED'})`;
	}
	return { source, code, message, step };
}

class PayheroNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.payhero, Type.nonseamless);
	}

	/**
	 * Builds the PayHero Basic auth header value:
	 * base64(API_USERNAME:API_PASSWORD). Never log this value.
	 */
	_basicAuth(credential) {
		return `Basic ${Buffer.from(`${credential.API_USERNAME}:${credential.API_PASSWORD}`).toString('base64')}`;
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_USERNAME, API_PASSWORD, CHANNEL_ID } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!API_USERNAME || !API_PASSWORD || !CHANNEL_ID) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required PayHero credentials');
			return this._createErrorResponse('PayHero configuration error');
		}

		try {
			const payload = {
				// PayHero requires an integer amount in KES (no decimals).
				amount: Math.round(Number(order.amount)),
				phone_number: order.customer_mobile,
				channel_id: CHANNEL_ID,
				provider: 'm-pesa',
				external_reference: order.trans_id,
				callback_url: `${appUrl}/core/acquirer_webhook/payhero`,
			};

			const response = await axios.post(`${baseUrl}/payments`, payload, {
				headers: { Authorization: this._basicAuth(credential), 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.payhero, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const reference = resp.reference || resp.CheckoutRequestID;
			if (resp.success === true && reference) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: reference });

				// NOT a redirect — the customer approves the STK prompt on their
				// phone; the frontend shows the mpesa_stk view and polls the
				// payment response endpoint until the callback lands.
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'mpesa_stk',
						action_url: `${appUrl}/core/payment/response/${order._id}`,
						form_fields: {
							message: 'STK push sent — approve on your phone',
							reference,
						},
						method: 'GET',
					},
					acquirer_type: `${AcqName.payhero}_${Type.nonseamless}`,
				};
			}

			const message = resp.error_message || resp.message || 'PayHero STK push failed';
			await this._persistCreateOrderFailure(order, resp.status || resp.error_code || 'STK_PUSH_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.error_message || errBody?.message || e.message || 'PayHero transaction creation failed';
			console.error('Error in createOrder payhero_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, errBody?.error_code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const reference = order.temp_order_id;
			if (!reference) {
				return this._statusFailure('FAILED', 'No STK push reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No PayHero reference on order',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const response = await axios.get(`${baseUrl}/transaction-status?reference=${encodeURIComponent(reference)}`, {
				headers: { Authorization: this._basicAuth(credential) },
				metadata: { reqId, order, name: AcqName.payhero, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const result = response.data || {};
			const status = result.status != null ? String(result.status).toUpperCase() : null;
			// TODO(go-live): confirm which field carries the M-Pesa receipt on the
			// status response (third_party_reference vs MpesaReceiptNumber).
			const receipt = result.third_party_reference || result.MpesaReceiptNumber || null;

			if (status === 'SUCCESS') {
				if (receipt) {
					await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: receipt });
				}
				return {
					success: true,
					data: {
						status_code: status,
						payment_ref: order.trans_id,
						payment_id: receipt || order.acquirer_transaction_id || '',
						raw_response: result,
					},
				};
			}

			if (PAYHERO_PENDING_STATUSES.includes(status)) {
				// Still awaiting the customer's action on the STK prompt — pending,
				// not a failure: no failure fields so nothing is classified yet.
				return {
					success: false,
					data: {
						status_code: status,
						payment_ref: order.trans_id,
						payment_id: order.acquirer_transaction_id || '',
						raw_response: result,
					},
				};
			}

			return {
				success: false,
				data: {
					status_code: status || 'FAILED',
					payment_ref: order.trans_id,
					payment_id: order.acquirer_transaction_id || '',
					raw_response: result,
					...toStatusFailureFields(
						classifyPayheroFailure(status, result.error_message || result.message, FAILURE_STEPS.PAYMENT_RESPONSE)
					),
				},
			};
		} catch (error) {
			console.error('PayHero statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: error.response?.data?.error_code || 'STATUS_CHECK_EXCEPTION',
				message: error.response?.data?.error_message || error.message || 'PayHero status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * PayHero exposes no refund API — M-Pesa reversals for aggregated payments
	 * are handled outside this integration (PayHero dashboard / support).
	 */
	async refund() {
		return {
			success: false,
			message: 'REFUND_NOT_SUPPORTED — PayHero exposes no refund API; reversals are handled via the PayHero dashboard',
		};
	}

	/**
	 * Handles the PayHero payment callback:
	 * `{ response: { Status, MpesaReceiptNumber, ExternalReference, ... } }`.
	 * Orders are matched by `trans_id` = ExternalReference (set as
	 * external_reference at createOrder). Status 'Success' → CAPTURED;
	 * anything else is a terminal failure.
	 */
	async webhook(webhookData) {
		try {
			const resp = webhookData?.response;
			if (!resp || !resp.ExternalReference) {
				throw new Error('Missing response.ExternalReference in webhook data');
			}

			const status = resp.Status != null ? String(resp.Status).toUpperCase() : null;
			const receipt = resp.MpesaReceiptNumber || null;
			let status_code;
			if (status === 'SUCCESS') {
				status_code = 'CAPTURED';
			} else {
				status_code = 'FAIL';
			}

			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: receipt || '',
				callbackdata: webhookData,
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyPayheroFailure(resp.Status, resp.ResultDesc, FAILURE_STEPS.WEBHOOK);
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						Status: resp.Status || null,
						ResultDesc: resp.ResultDesc || null,
						ExternalReference: resp.ExternalReference,
					},
				});
			}

			const order = await Order.findOneAndUpdate({ trans_id: resp.ExternalReference }, webhookUpdate, {
				new: true,
			});

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || resp.ExternalReference || '',
				pay_id: receipt || '',
				req_body: webhookData,
				acqName: `${AcqName.payhero}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('PayHero webhook error:', err.message);
			return { status: false, message: err.message, raw_response: webhookData };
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
			console.error('Failed to persist PayHero createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PayheroNonSeamlessClient };
