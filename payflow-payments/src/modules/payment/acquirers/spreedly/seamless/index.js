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

// Spreedly seamless (S2S) client — vault the card, then purchase.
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
// Flow (two-step, amounts in MINOR units / cents):
// 1) Vault the raw card:   POST /v1/payment_methods.json
//    { payment_method: { credit_card: {...} } } -> payment_method token.
//    (Spreedly is the PCI vault, so sending the raw PAN S2S is by design.)
// 2) Purchase via gateway: POST /v1/gateways/{GATEWAY_TOKEN}/purchase.json
//    { transaction: { payment_method_token, amount, currency_code } }.
//
// TODO(go-live) — built from public Spreedly docs, verify against the live
// environment before enabling:
// - Base URL https://core.spreedly.com/v1 (credential.URL override).
// - Auth: HTTP Basic base64(ENVIRONMENT_KEY:ACCESS_SECRET). Never log
//   ACCESS_SECRET (or the PAN/CVV sent to the vault endpoint).
// - 3DS / SCA: a purchase can return state 'pending' with
//   required_action 'redirect' + checkout_url. Confirm the exact SCA request
//   fields the downstream gateway needs (attempt_3dsecure / channel /
//   sca_provider_key / three_ds_version) and whether a completion call is
//   required after the redirect returns.
// - Refunds: POST /v1/transactions/{token}/credit.json, amount in minor
//   units. convertRefundAmount has NO SPREEDLY_SL entry yet — it falls
//   through to the default branch; add the combo at go-live.
// - Webhooks: Spreedly is polling-first (GET /v1/transactions/{token}.json);
//   push notifications are optional and unsigned in this client — always
//   confirm via statusCheck before fulfilment.

const DEFAULT_BASE_URL = 'https://core.spreedly.com/v1';

// Terminal Spreedly transaction states that mean the payment failed.
const SPREEDLY_FAILURE_STATES = ['failed', 'gateway_processing_failed', 'gateway_setup_failed'];

/** Parse "MM/YY" or "MM/YYYY" into { exp_month, exp_year } (4-digit year). */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let exp_year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		exp_year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		exp_year = parseInt(yearStr, 10);
	}
	return { exp_month: parseInt(month, 10), exp_year };
}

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

class SpreedlySeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.spreedly, Type.seamless);
	}

	/**
	 * Vault the raw card into Spreedly (step 1), then purchase against the
	 * downstream gateway (step 2). Card data is collected on the PayFlow host
	 * page and sent to the Spreedly PCI vault S2S; PayFlow drives the 3DS/SCA
	 * redirect when the downstream gateway requires one. Only CARD is
	 * supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `Spreedly seamless supports CARD only, got ${pt}` },
				};
			}

			const { ENVIRONMENT_KEY, ACCESS_SECRET, GATEWAY_TOKEN } = credential || {};
			if (!ENVIRONMENT_KEY || !ACCESS_SECRET || !GATEWAY_TOKEN) {
				const failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required Spreedly credentials (ENVIRONMENT_KEY / ACCESS_SECRET / GATEWAY_TOKEN)',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await this._persistFailure(order, failureInput, null);
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: 'Spreedly configuration error' },
				};
			}

			const cd = order.payment_method_details.card_details;
			const { exp_month, exp_year } = parseExpiry(cd.exp_date);
			const baseUrl = this._baseUrl(credential);

			// Step 1 — vault the card (Spreedly is the PCI vault; raw PAN S2S is
			// by design). The response carries only the tokenised payment method.
			const vaultResp = await axios.post(
				`${baseUrl}/payment_methods.json`,
				{
					payment_method: {
						credit_card: {
							full_name: cd.card_holder_name || `${order.customer_first_name} ${order.customer_last_name}`,
							number: cd.card_number,
							verification_value: cd.card_cvv,
							month: exp_month,
							year: exp_year,
						},
						email: order.customer_email,
					},
				},
				{
					headers: this.authHeaders(credential),
					metadata: { name: AcqName.spreedly, type: Type.seamless, steps: Steps.generateCardToken },
				}
			);

			const paymentMethodToken = vaultResp.data?.transaction?.payment_method?.token;
			if (!paymentMethodToken) {
				const failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'VAULT_TOKEN_MISSING',
					message: 'Spreedly vault did not return a payment method token',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await this._persistFailure(order, failureInput, { state: vaultResp.data?.transaction?.state || null });
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: 'Spreedly card vaulting failed' },
				};
			}

			// Step 2 — purchase against the downstream gateway (double
			// orchestration: Spreedly routes this to the gateway behind
			// GATEWAY_TOKEN). Amount is in MINOR units.
			const purchaseResp = await axios.post(
				`${baseUrl}/gateways/${GATEWAY_TOKEN}/purchase.json`,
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
					headers: this.authHeaders(credential),
					metadata: { reqId, order, name: AcqName.spreedly, type: Type.seamless, steps: Steps.createOrder },
				}
			);

			const txn = purchaseResp.data?.transaction || {};
			if (txn.token) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: txn.token });
			}

			// 3DS / SCA required by the downstream gateway -> redirect the customer.
			const redirectUrl = txn.checkout_url || txn.redirect_url;
			if ((txn.state === 'pending' || txn.required_action === 'redirect') && redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			// Synchronous success — hand control back to our own response handler
			// to reconcile status.
			if (txn.succeeded === true) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline from the downstream gateway (via Spreedly).
			// Persist acquirer-wise failure classification (additive — status
			// flow unchanged).
			const failureInput = classifySpreedlyFailure(purchaseResp.data, FAILURE_STEPS.CREATE_ORDER);
			await this._persistFailure(order, failureInput, {
				token: txn.token || null,
				state: txn.state || null,
				error_code: txn.response?.error_code || null,
				message: txn.response?.message || txn.message || null,
			});
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: `Spreedly payment failed (state: ${txn.state || 'FAILED'})` },
			};
		} catch (e) {
			const errBody = e.response?.data;
			console.error(
				'SpreedlySeamlessClient createOrder error:',
				errBody?.errors?.[0]?.message || errBody?.transaction?.message || e.message
			);
			// A Spreedly transaction body with a gateway response is a genuine
			// decline (ACQUIRER); an API errors body (vault/validation/auth) or a
			// network/our exception is OUR_END.
			let failureInput;
			if (errBody && (errBody.errors || errBody.transaction)) {
				failureInput = classifySpreedlyFailure(errBody, FAILURE_STEPS.CREATE_ORDER);
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: e.message || 'Spreedly payment failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
			}
			let raw = null;
			if (errBody) {
				raw = {
					errors: Array.isArray(errBody.errors) ? errBody.errors : null,
					state: errBody.transaction?.state || null,
					error_code: errBody.transaction?.response?.error_code || null,
					message: errBody.transaction?.response?.message || errBody.transaction?.message || null,
				};
			}
			await this._persistFailure(order, failureInput, raw);
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: failureInput.message || 'Spreedly payment failed',
				},
			};
		}
	}

	/** Query a Spreedly transaction's state (polling-first status source). */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const url = `${this._baseUrl(credential)}/transactions/${order.temp_order_id}.json`;

			const resp = await axios.get(url, {
				headers: this.authHeaders(credential),
				metadata: { reqId, order, name: AcqName.spreedly, type: Type.seamless, steps: Steps.statusCheck },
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
				'SpreedlySeamlessClient statusCheck error:',
				err.response?.data?.errors?.[0]?.message || err.message
			);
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

	/** Refund (credit) a captured Spreedly transaction, full or partial. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for refund');
			}
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.spreedly, Type.seamless);
			const url = `${this._baseUrl(credential)}/transactions/${order.temp_order_id}/credit.json`;

			const resp = await axios.post(
				url,
				{ transaction: { amount: convertedAmount } },
				{
					headers: this.authHeaders(credential),
					metadata: { reqId, order, name: AcqName.spreedly, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const txn = resp.data?.transaction || {};
			if (txn.succeeded) {
				return {
					success: true,
					status_code: txn.state,
					refundid: txn.token,
					raw_response: resp.data,
				};
			}
			return {
				success: false,
				message: txn.response?.message || txn.message || 'Spreedly refund failed',
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('SpreedlySeamlessClient refund error:', err.response?.data?.errors?.[0]?.message || err.message);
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
			console.error('SpreedlySeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/** Standard Spreedly auth headers (HTTP Basic, environment key + secret). */
	authHeaders(credential) {
		return {
			Authorization:
				'Basic ' + Buffer.from(`${credential.ENVIRONMENT_KEY}:${credential.ACCESS_SECRET}`).toString('base64'),
			'Content-Type': 'application/json',
		};
	}

	_baseUrl(credential) {
		return (credential.URL || DEFAULT_BASE_URL).replace(/\/$/, '');
	}

	/**
	 * Persist failure_reason directly — some createOrder callers do not
	 * persist the flat failure_* fields from the return object.
	 */
	async _persistFailure(order, failureInput, raw) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{ failure_reason: normalizeFailure({ ...failureInput, raw: raw !== undefined ? raw : null }) }
			);
		} catch (_dbErr) {
			console.error('Failed to persist Spreedly createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { SpreedlySeamlessClient };
