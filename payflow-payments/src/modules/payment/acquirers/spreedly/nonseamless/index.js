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

// Spreedly non-seamless client.
//
// *** ORCHESTRATOR / VAULT — DOUBLE-ORCHESTRATION CAVEAT ***
// Spreedly is itself a payment ORCHESTRATOR and PCI card vault, NOT a direct
// acquirer: every purchase is routed to a DOWNSTREAM gateway identified by
// credential.GATEWAY_TOKEN. Running Spreedly behind PayFlow therefore stacks
// TWO orchestration layers (PayFlow -> Spreedly -> downstream gateway) — fees,
// settlement, reconciliation, and decline semantics all come from the
// downstream gateway, surfaced through Spreedly. A provisioned GATEWAY_TOKEN
// for a working downstream gateway is REQUIRED before this client can take a
// single payment.
//
// *** NSL IS VAULT-FIRST — FRONTEND iFRAME REQUIRED (FLAG) ***
// Spreedly has NO classic hosted payment page of its own — it is an API/vault
// product. A true non-seamless flow requires Spreedly iFrame / Express on the
// FRONTEND to tokenise the card into a payment-method token, which this
// client then charges (purchase). Consequently:
// - createOrder REQUIRES `order.payment_method_details.token` (the Spreedly
//   payment-method token from iFrame/Express). Without it the client fails
//   closed with an OUR_END failure and an error render — no raw-card
//   collection is attempted in this mode.
// - If the purchase response carries a redirect (3DS / SCA / APM
//   checkout_url), the customer is redirected to it (otto-style REDIRECT);
//   a synchronous success redirects to our own response handler.
//
// TODO(go-live) — built from public Spreedly docs, verify before enabling:
// - Base URL https://core.spreedly.com/v1 (credential.URL override).
// - Auth: HTTP Basic base64(ENVIRONMENT_KEY:ACCESS_SECRET). Never log
//   ACCESS_SECRET.
// - Amounts are MINOR units (cents). convertRefundAmount has NO SPREEDLY_NSL
//   entry yet — it falls through to the default branch; add the combo at
//   go-live.
// - 3DS / SCA request fields (attempt_3dsecure / channel / sca_provider_key)
//   depend on the downstream gateway — confirm, plus whether a completion
//   call is needed after the redirect returns.
// - Webhooks: Spreedly is polling-first (GET /v1/transactions/{token}.json);
//   pushes are unsigned here — confirm status via statusCheck before
//   fulfilment.

const DEFAULT_BASE_URL = 'https://core.spreedly.com/v1';

// Terminal Spreedly transaction states that mean the payment failed.
const SPREEDLY_FAILURE_STATES = ['failed', 'gateway_processing_failed', 'gateway_setup_failed'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Spreedly payload — a transaction body ({ transaction: { state, succeeded,
 * message, response: { error_code, message } } }) or an API error body
 * ({ errors: [{ key, message }] }). A gateway decline (transaction.response
 * from the downstream gateway) is ACQUIRER; a customer cancellation maps to
 * USER; API-level errors (vault/validation/auth, or gateway_setup_failed)
 * are OUR_END. Spreedly error codes are proprietary — not ISO 8583 — so an
 * explicit message is always passed. Step is '3DS' when the failure text is
 * authentication/SCA-related, otherwise `defaultStep`.
 * @param {object} payload - Spreedly response body (transaction or errors)
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifySpreedlyFailure(payload = {}, defaultStep) {
	const txn = payload.transaction || payload;
	const gatewayResponse = txn.response || {};
	let apiErrors = [];
	if (Array.isArray(payload.errors)) {
		apiErrors = payload.errors;
	} else if (Array.isArray(txn.errors)) {
		apiErrors = txn.errors;
	}
	const state = String(txn.state || '').toLowerCase();
	const apiErrorMessage = apiErrors.length ? apiErrors.map((e) => e.message).join('; ') : null;
	const message = gatewayResponse.message || txn.message || apiErrorMessage || null;
	const code =
		gatewayResponse.error_code || (apiErrors.length ? apiErrors[0].key : null) || txn.error_code || state || null;
	const is3dsFailure = /3-?ds|authenticat|sca|challenge/i.test(`${code || ''} ${message || ''}`);
	let source;
	if (/cancel/i.test(`${state} ${message || ''}`)) {
		source = FAILURE_SOURCES.USER;
	} else if (apiErrors.length || state === 'gateway_setup_failed') {
		// API-level vault/validation/auth errors — our request or configuration.
		source = FAILURE_SOURCES.OUR_END;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
	}
	let step = defaultStep;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	}
	return {
		source,
		code,
		message: message || `Spreedly payment failed (${state || 'FAILED'})`,
		step,
	};
}

class SpreedlyNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.spreedly, Type.nonseamless);
	}

	/**
	 * Charge a Spreedly payment-method token (from the frontend iFrame /
	 * Express — see the vault-first flag in the header). If the downstream
	 * gateway demands a redirect (3DS / SCA / APM), redirect the customer to
	 * it; a synchronous success redirects to our own response handler. No
	 * token -> fail closed (Spreedly has no hosted card page of its own).
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { ENVIRONMENT_KEY, ACCESS_SECRET, GATEWAY_TOKEN } = credential || {};
		if (!ENVIRONMENT_KEY || !ACCESS_SECRET || !GATEWAY_TOKEN) {
			await this._persistCreateOrderFailure(
				order,
				'MISSING_CREDENTIALS',
				'Missing required Spreedly credentials (ENVIRONMENT_KEY / ACCESS_SECRET / GATEWAY_TOKEN)'
			);
			return this._createErrorResponse('Spreedly configuration error');
		}

		const paymentMethodToken =
			order.payment_method_details?.token || order.payment_method_details?.payment_method_token;
		if (!paymentMethodToken) {
			await this._persistCreateOrderFailure(
				order,
				'PAYMENT_METHOD_TOKEN_REQUIRED',
				'Spreedly is vault-first: the non-seamless flow requires a payment-method token collected via Spreedly iFrame/Express on the frontend'
			);
			return this._createErrorResponse(
				'Spreedly requires card data tokenised via its iFrame/Express — it has no hosted payment page of its own'
			);
		}

		try {
			const response = await axios.post(
				`${this._baseUrl(credential)}/gateways/${GATEWAY_TOKEN}/purchase.json`,
				{
					transaction: {
						payment_method_token: paymentMethodToken,
						amount: Math.round(Number(order.amount) * 100),
						currency_code: (order.curr_code || '').toUpperCase(),
						order_id: order.trans_id,
						description: order.desc || 'Spreedly Payment',
						redirect_url: `${appUrl}/core/payment/response/${order._id}`,
						callback_url: `${appUrl}/core/acquirer_webhook/spreedly`,
					},
				},
				{
					headers: this._authHeaders(credential),
					metadata: { reqId, order, name: AcqName.spreedly, type: Type.nonseamless, steps: Steps.createOrder },
				}
			);

			const txn = response.data?.transaction || {};
			if (txn.token) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: txn.token });
			}

			// The downstream gateway wants the customer redirected (3DS / SCA /
			// APM checkout) — the only Spreedly-hosted page there is.
			const redirectUrl = txn.checkout_url || txn.redirect_url;
			if (redirectUrl) {
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: redirectUrl,
						form_fields: { transaction_token: txn.token || '' },
						method: 'GET',
					},
					acquirer_type: `${AcqName.spreedly}_${Type.nonseamless}`,
				};
			}

			// Synchronous success — send the customer to our own response
			// handler to reconcile status.
			if (txn.succeeded === true) {
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: `${appUrl}/core/payment/response/${order._id}`,
						form_fields: { transaction_token: txn.token || '' },
						method: 'GET',
					},
					acquirer_type: `${AcqName.spreedly}_${Type.nonseamless}`,
				};
			}

			// Synchronous decline from the downstream gateway (via Spreedly).
			const failureInput = classifySpreedlyFailure(response.data, FAILURE_STEPS.CREATE_ORDER);
			await this._persistCreateOrderFailure(order, failureInput.code || 'PURCHASE_FAILED', failureInput.message, {
				source: failureInput.source,
				step: failureInput.step,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			console.error(
				'SpreedlyNonSeamlessClient createOrder error:',
				errBody?.errors?.[0]?.message || errBody?.transaction?.message || e.message
			);
			// A Spreedly transaction body with a gateway response is a genuine
			// decline (ACQUIRER); an API errors body (vault/validation/auth) or
			// a network/our exception is OUR_END.
			let failureInput;
			if (errBody && (errBody.errors || errBody.transaction)) {
				failureInput = classifySpreedlyFailure(errBody, FAILURE_STEPS.CREATE_ORDER);
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: e.message || 'Spreedly order creation failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
			}
			await this._persistCreateOrderFailure(order, failureInput.code, failureInput.message, {
				source: failureInput.source,
				step: failureInput.step,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/** Query a Spreedly transaction's state (polling-first status source). */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				return {
					success: false,
					data: {
						status_code: 'STATUS_CHECK_ERROR',
						message: 'Missing Spreedly transaction token for status check',
						payment_ref: order.trans_id,
						payment_id: '',
						raw_response: null,
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'MISSING_TRANSACTION_TOKEN',
							message: 'Missing Spreedly transaction token for status check',
							step: FAILURE_STEPS.STATUS_CHECK,
						}),
					},
				};
			}

			const resp = await axios.get(`${this._baseUrl(credential)}/transactions/${order.temp_order_id}.json`, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.spreedly, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const txn = resp.data?.transaction || {};

			// Terminal failure states produce flat failure_* fields for the
			// generic persistence layer; succeeded/pending never do.
			let failureDetails = {};
			if (SPREEDLY_FAILURE_STATES.includes(String(txn.state || '').toLowerCase())) {
				failureDetails = toStatusFailureFields(classifySpreedlyFailure(resp.data, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: true,
				data: {
					status_code: txn.state,
					payment_ref: txn.order_id || order.trans_id,
					payment_id: txn.token || order.temp_order_id,
					raw_response: resp.data,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error(
				'SpreedlyNonSeamlessClient statusCheck error:',
				err.response?.data?.errors?.[0]?.message || err.message
			);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: err.message || 'Status check failed',
					payment_ref: order.trans_id,
					raw_response: err.response?.data || { error: err.message },
				},
			};
		}
	}

	/** Refund (credit) a captured Spreedly transaction, full or partial. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for refund');
			}
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.spreedly, Type.nonseamless);

			const resp = await axios.post(
				`${this._baseUrl(credential)}/transactions/${order.temp_order_id}/credit.json`,
				{ transaction: { amount: convertedAmount } },
				{
					headers: this._authHeaders(credential),
					metadata: { reqId, order, name: AcqName.spreedly, type: Type.nonseamless, steps: Steps.refundOrder },
				}
			);

			const txn = resp.data?.transaction || {};
			if (txn.succeeded) {
				return {
					success: true,
					status_code: txn.state,
					payment_ref: txn.token,
					payment_id: order.temp_order_id,
					raw_response: resp.data,
				};
			}
			return {
				success: false,
				message: txn.response?.message || txn.message || 'Spreedly refund failed',
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('SpreedlyNonSeamlessClient refund error:', err.response?.data?.errors?.[0]?.message || err.message);
			return {
				success: false,
				message: err.response?.data?.errors?.[0]?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Normalise an inbound Spreedly notification. Spreedly is polling-first —
	 * pushes are unsigned here, so the caller must confirm via statusCheck
	 * before fulfilment (TODO(go-live)). Failure classification is gated on
	 * terminal failure states only.
	 */
	async webhook(webhookData) {
		try {
			const event = webhookData?.body || webhookData || {};
			const txn = event.transaction || event;
			const state = String(txn.state || '').toLowerCase();

			let failureDetails = {};
			if (SPREEDLY_FAILURE_STATES.includes(state)) {
				failureDetails = toStatusFailureFields(classifySpreedlyFailure({ transaction: txn }, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: true,
				data: {
					status_code: txn.state,
					payment_id: txn.token,
					payment_ref: txn.order_id,
					raw_response: event,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('SpreedlyNonSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/** Standard Spreedly auth headers (HTTP Basic, environment key + secret). */
	_authHeaders(credential) {
		return {
			Authorization:
				'Basic ' + Buffer.from(`${credential.ENVIRONMENT_KEY}:${credential.ACCESS_SECRET}`).toString('base64'),
			'Content-Type': 'application/json',
		};
	}

	_baseUrl(credential) {
		return (credential.URL || DEFAULT_BASE_URL).replace(/\/$/, '');
	}

	_createErrorResponse(errormsg) {
		return {
			success: false,
			message: errormsg,
			render_type: viewTypes.RENDER,
			render_data: { view_name: 'error', action_url: '', form_fields: {}, errormsg },
		};
	}

	/**
	 * Persist failure_reason directly — some createOrder callers do not
	 * persist the flat failure_* fields from the return object.
	 */
	async _persistCreateOrderFailure(order, code, message, overrides = {}) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{
					failure_reason: normalizeFailure({
						source: overrides.source || FAILURE_SOURCES.OUR_END,
						code,
						message,
						step: overrides.step || FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Spreedly createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { SpreedlyNonSeamlessClient };
