// src/modules/payment/acquirers/gr4vy/seamless/index.js

const crypto = require('crypto');

const jwt = require('jsonwebtoken');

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

// Gr4vy server-to-server (seamless) raw-card client.
//
// *** ORCHESTRATOR — DOUBLE-ORCHESTRATION CAVEAT ***
// Gr4vy is itself a payment ORCHESTRATOR: it routes each transaction to a
// downstream acquirer/PSP configured in the merchant's Gr4vy dashboard. PayFlow
// in front of Gr4vy is double orchestration — routing rules, retries, and
// decline semantics exist on BOTH layers. A decline surfaced here is the
// DOWNSTREAM acquirer's decline relayed through Gr4vy; reconcile routing/retry
// config across both layers before go-live.
//
// Flow: card data is collected on the PayFlow host page and POSTed to Gr4vy's
// /transactions API (raw PAN — both sides PCI DSS); Gr4vy routes to its
// downstream acquirer. `buyer_approval_pending` + approval_url means 3DS —
// PayFlow drives the redirect; success statuses hand control back to our own
// response handler. Built from PUBLIC Gr4vy docs, NOT a live merchant spec.
//
// TODO(go-live) — verify against the merchant's Gr4vy account:
//   - Base URL is MULTI-TENANT: `https://api.{GR4VY_ID}.gr4vy.app` (credential
//     GR4VY_ID), overridable via credential.BASE_URL (sandbox is typically
//     `https://api.sandbox.{GR4VY_ID}.gr4vy.app`).
//   - AUTH (FLAGGED): credential.API_TOKEN (static Bearer) is tried first;
//     fallback signs a short-lived ES512 JWT from credential.PRIVATE_KEY_PEM
//     (+ optional credential.PRIVATE_KEY_ID as `kid`). JWT claims
//     (iss/scopes/kid) are UNVERIFIED — confirm the token scheme Gr4vy expects
//     for server-side API calls.
//   - `amount` is MINOR units (cents) — order.amount (major) is converted with
//     Math.round(amount * 100). Verify for 0/3-decimal currencies.
//   - Raw-card payment_method shape assumed: { method:'card', number,
//     expiration_date:'MM/YY', security_code, cardholder_name, redirect_url }
//     with intent:'capture'. Confirm field names and whether redirect_url
//     (3DS return) sits on payment_method or the transaction.
//   - 3DS: `buyer_approval_pending` with payment_method.approval_url assumed;
//     confirm the approval-url field path and any 3DS finalisation call.
//   - Transaction statuses assumed: authorization_succeeded /
//     capture_succeeded / capture_pending / processing (success-ish),
//     buyer_approval_pending (3DS), authorization_declined /
//     authorization_failed / cancelled / ... (failure).
//   - Refund: POST /transactions/{id}/refunds { amount } (minor units via
//     convertRefundAmount — GR4VY_SL has no entry yet, hits the default branch;
//     verify at go-live).
//   - Webhook signature: HMAC-SHA256 hex over the raw body keyed by
//     credential.WEBHOOK_SECRET, compared to `x-gr4vy-signature`
//     (comma-separated candidates supported). Scheme UNVERIFIED.

const GR4VY_SUCCESS_STATUSES = ['authorization_succeeded', 'capture_succeeded', 'capture_pending', 'processing'];
const GR4VY_ACTION_STATUSES = ['buyer_approval_pending'];
const GR4VY_PENDING_STATUSES = ['processing', 'buyer_approval_pending'];
const GR4VY_CANCEL_STATUSES = ['cancelled', 'buyer_cancelled'];

// Gr4vy API error codes that are our configuration/request problem, not a
// downstream acquirer decline.
const GR4VY_OUR_END_CODES = [
	'unauthorized',
	'forbidden',
	'bad_request',
	'invalid_request',
	'not_found',
	'unprocessable_entity',
];

/**
 * Resolves the multi-tenant Gr4vy API base URL. credential.BASE_URL wins;
 * otherwise it is derived from the merchant's Gr4vy instance id.
 * @param {object} [credential] - Acquirer credential ({ BASE_URL, GR4VY_ID })
 * @returns {string|null}
 */
function resolveBaseUrl(credential = {}) {
	if (credential.BASE_URL) {
		return String(credential.BASE_URL).replace(/\/$/, '');
	}
	if (credential.GR4VY_ID) {
		return `https://api.${credential.GR4VY_ID}.gr4vy.app`;
	}
	return null;
}

/**
 * Resolves the Bearer token for Gr4vy API calls: a static credential.API_TOKEN
 * first, else a short-lived ES512 JWT signed with credential.PRIVATE_KEY_PEM
 * (Gr4vy's documented private-key auth). Returns null when neither is usable.
 * TODO(go-live): verify JWT claims (iss/scopes) and `kid` against the account.
 * @param {object} [credential] - Acquirer credential
 * @returns {string|null}
 */
function buildBearerToken(credential = {}) {
	if (credential.API_TOKEN) {
		return credential.API_TOKEN;
	}
	if (credential.PRIVATE_KEY_PEM) {
		try {
			const now = Math.floor(Date.now() / 1000);
			const options = { algorithm: 'ES512' };
			if (credential.PRIVATE_KEY_ID) {
				options.keyid = credential.PRIVATE_KEY_ID;
			}
			return jwt.sign(
				{ iss: 'PayFlow', nbf: now - 30, exp: now + 300, scopes: ['*.read', '*.write'] },
				credential.PRIVATE_KEY_PEM,
				options
			);
		} catch (e) {
			console.error('Gr4vy JWT signing failed:', e.message);
			return null;
		}
	}
	return null;
}

/** Normalise "MM/YY" or "MM/YYYY" (with optional spaces) into Gr4vy's "MM/YY". */
function normalizeExpiry(expDate) {
	const [month, yearStr] = String(expDate || '')
		.replace(/\s+/g, '')
		.split('/');
	let year = yearStr || '';
	if (year.length === 4) {
		year = year.slice(-2);
	}
	return `${String(parseInt(month, 10)).padStart(2, '0')}/${year}`;
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Gr4vy transaction or Gr4vy API error body. Gr4vy is an orchestrator, so a
 * declined transaction is the DOWNSTREAM acquirer's decline relayed through
 * Gr4vy — classified as ACQUIRER with Gr4vy's proprietary code
 * (intent_outcome/error_code, so an explicit message is always passed). Buyer
 * cancellation maps to USER; Gr4vy API auth/validation errors map to OUR_END.
 * Step is '3DS' when the failure text is authentication-related, otherwise
 * `defaultStep`.
 * @param {object} [payload] - Gr4vy transaction or error body
 * @param {string} defaultStep - Step to record when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyGr4vyFailure(payload = {}, defaultStep) {
	const status = String(payload.status || '').toLowerCase();
	const code =
		payload.intent_outcome || payload.error_code || payload.raw_response_code || payload.code || status || null;
	const acquirerText =
		payload.raw_response_description || payload.error_message || payload.message || payload.detail || null;
	const is3ds =
		/3-?d(s|\s?secure)|authenticat|otp/i.test(String(acquirerText || '')) || /three_?ds/i.test(String(code || ''));
	let source = FAILURE_SOURCES.ACQUIRER;
	let message = acquirerText;
	if (GR4VY_CANCEL_STATUSES.includes(status) || payload.intent_outcome === 'cancelled') {
		source = FAILURE_SOURCES.USER;
		message = acquirerText || 'Payment cancelled by customer';
	} else if (GR4VY_OUR_END_CODES.includes(String(code))) {
		source = FAILURE_SOURCES.OUR_END;
		message = acquirerText || `Gr4vy request rejected (${code})`;
	} else {
		message = acquirerText || `Gr4vy payment failed (${code || 'FAILED'})`;
	}
	let step = defaultStep || FAILURE_STEPS.AUTHORIZATION;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	}
	return { source, code, message, step };
}

class Gr4vySeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.gr4vy, Type.seamless);
	}

	/**
	 * Create a Gr4vy transaction server-to-server with the raw card collected
	 * on the PayFlow host page; Gr4vy routes to its downstream acquirer and PayFlow
	 * drives the 3DS redirect. Only CARD is supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const pt = order.payment_method_details?.type;
		if (pt !== 'CARD') {
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: `Gr4vy seamless supports CARD only, got ${pt}` },
			};
		}

		const baseUrl = resolveBaseUrl(credential);
		if (!baseUrl || (!credential.API_TOKEN && !credential.PRIVATE_KEY_PEM)) {
			await this._persistCreateOrderFailure(
				order,
				'MISSING_CREDENTIALS',
				'Missing required Gr4vy credentials (GR4VY_ID/BASE_URL and API_TOKEN/PRIVATE_KEY_PEM)'
			);
			return this._renderError('Gr4vy configuration error');
		}

		try {
			const token = buildBearerToken(credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Gr4vy authentication token could not be built');
				return this._renderError('Payment processing error');
			}

			const cd = order.payment_method_details.card_details;
			const payload = {
				amount: Math.round(Number(order.amount) * 100),
				currency: (order.curr_code || '').toUpperCase(),
				intent: 'capture',
				external_identifier: order.trans_id,
				metadata: { trans_id: order.trans_id },
				payment_method: {
					method: 'card',
					number: cd.card_number,
					expiration_date: normalizeExpiry(cd.exp_date),
					security_code: cd.card_cvv,
					cardholder_name:
						cd.card_holder_name || `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim(),
					redirect_url: `${appUrl}/core/payment/response/${order._id}`,
				},
			};

			const response = await axios.post(credential.ORDER_URL || `${baseUrl}/transactions`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.gr4vy, type: Type.seamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			if (resp.id) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.id });
			}

			// 3DS / buyer approval required -> redirect the customer.
			if (GR4VY_ACTION_STATUSES.includes(resp.status)) {
				const approvalUrl = resp.payment_method?.approval_url || resp.approval_url || resp.buyer_approval_url;
				if (approvalUrl) {
					return {
						status: true,
						type: viewTypes.POST_FORM,
						form: '',
						method: 'get',
						action_url: approvalUrl,
					};
				}
				// Approval required but no redirect target — treat as a failure.
				await this._persistCreateOrderFailure(
					order,
					resp.status,
					'Gr4vy requires buyer approval but returned no approval_url',
					{ source: FAILURE_SOURCES.ACQUIRER, step: FAILURE_STEPS.THREE_DS }
				);
				return this._renderError('Payment processing error');
			}

			// Success / processing -> hand control back to our own response handler.
			if (GR4VY_SUCCESS_STATUSES.includes(resp.status)) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline / failure — persist acquirer-wise classification
			// (additive; the status flow is unchanged). This is the DOWNSTREAM
			// acquirer's decline relayed through the Gr4vy orchestrator.
			const failureInput = classifyGr4vyFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								id: resp.id || null,
								status: resp.status || null,
								intent_outcome: resp.intent_outcome || null,
								error_code: resp.error_code || null,
								raw_response_code: resp.raw_response_code || null,
								raw_response_description: resp.raw_response_description || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Gr4vy createOrder failure_reason to DB:', _dbErr.message);
			}
			return this._renderError(`Gr4vy payment failed (status: ${resp.status})`);
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.message || errBody?.detail || e.message || 'Gr4vy transaction creation failed';
			console.error('Gr4vySeamlessClient createOrder error:', apiError);
			let failureInput;
			if (errBody && (errBody.code || errBody.message || errBody.detail)) {
				failureInput = classifyGr4vyFailure(errBody, FAILURE_STEPS.CREATE_ORDER);
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: apiError,
					step: FAILURE_STEPS.CREATE_ORDER,
				};
			}
			await this._persistCreateOrderFailure(order, failureInput.code, failureInput.message, {
				source: failureInput.source,
				step: failureInput.step,
			});
			return this._renderError('Payment processing error');
		}
	}

	/** Query a Gr4vy transaction's status. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const baseUrl = resolveBaseUrl(credential);
			const token = buildBearerToken(credential);

			const response = await axios.get(`${baseUrl}/transactions/${order.temp_order_id}`, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.gr4vy, type: Type.seamless, steps: Steps.statusCheck },
			});

			const transaction = response.data || {};
			// 'processing' is a success-ish createOrder outcome but not a terminal
			// success for statusCheck — treat only settled/authorised as success.
			const isSuccess = ['authorization_succeeded', 'capture_succeeded', 'capture_pending'].includes(
				transaction.status
			);
			const isPending = GR4VY_PENDING_STATUSES.includes(transaction.status);
			let failureDetails = {};
			if (!isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(classifyGr4vyFailure(transaction, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: isSuccess,
				data: {
					status_code: transaction.status,
					payment_ref: transaction.external_identifier || order.trans_id,
					payment_id: transaction.id || '',
					raw_response: transaction,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Gr4vySeamlessClient statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: error.message || 'Status check failed',
					payment_ref: order.trans_id,
					raw_response: error.response?.data || { error: error.message },
					...toStatusFailureFields({
						source,
						code: 'STATUS_CHECK_EXCEPTION',
						message: error.message || 'Gr4vy status check failed',
						step: FAILURE_STEPS.AUTHORIZATION,
					}),
				},
			};
		}
	}

	/** Refund a Gr4vy transaction (full or partial), amount in MINOR units. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = resolveBaseUrl(credential);
			const token = buildBearerToken(credential);
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.gr4vy, Type.seamless);

			const response = await axios.post(
				`${baseUrl}/transactions/${order.temp_order_id}/refunds`,
				{ amount: convertedAmount },
				{
					headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.gr4vy, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			return {
				success: true,
				status_code: response.data?.status,
				refundid: response.data?.id,
				raw_response: response.data,
			};
		} catch (error) {
			console.error('Gr4vySeamlessClient refund error:', error.response?.data?.message || error.message);
			return {
				success: false,
				message: error.response?.data?.message || error.message,
				error_code: error.response?.status,
				raw_response: error.response?.data || { error: error.message },
			};
		}
	}

	/**
	 * Processes a Gr4vy webhook. Verifies the (flagged, see header) HMAC-SHA256
	 * signature over the raw body against `x-gr4vy-signature` when a
	 * WEBHOOK_SECRET is configured and a signature is present. The dispatcher
	 * passes the acquirer credential on `webhookData.credential`.
	 */
	async webhook(webhookData) {
		try {
			const { headers = {}, rawBody = '', body = {}, credential = {} } = webhookData || {};
			const signature = headers['x-gr4vy-signature'] || webhookData.signature || '';

			let verified = false;
			if (credential.WEBHOOK_SECRET && signature) {
				const expected = crypto.createHmac('sha256', credential.WEBHOOK_SECRET).update(String(rawBody)).digest('hex');
				verified = String(signature)
					.split(',')
					.map((candidate) => candidate.trim())
					.some(
						(candidate) =>
							candidate.length === expected.length &&
							crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(candidate))
					);
			}

			const transaction = body.target || body.data?.object || body;
			const isSuccess = ['authorization_succeeded', 'capture_succeeded', 'capture_pending'].includes(
				transaction.status
			);
			const isPending = GR4VY_PENDING_STATUSES.includes(transaction.status);
			let failureDetails = {};
			if (verified && transaction.status && !isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(classifyGr4vyFailure(transaction, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: transaction.status,
					payment_ref: transaction.external_identifier,
					payment_id: transaction.id,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Gr4vySeamlessClient webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_renderError(message) {
		return {
			status: false,
			type: viewTypes.RENDER,
			render_data: { view_name: 'error', message },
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
						step: overrides.step || FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Gr4vy createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { Gr4vySeamlessClient };
