// src/modules/payment/acquirers/gr4vy/nonseamless/index.js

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

// Gr4vy hosted (Embed) non-seamless client.
//
// *** ORCHESTRATOR — DOUBLE-ORCHESTRATION CAVEAT ***
// Gr4vy is itself a payment ORCHESTRATOR: it routes each transaction to a
// downstream acquirer/PSP configured in the merchant's Gr4vy dashboard. PayFlow
// in front of Gr4vy is double orchestration — routing rules, retries, and
// decline semantics exist on BOTH layers. A decline surfaced here is the
// DOWNSTREAM acquirer's decline relayed through Gr4vy; reconcile routing/retry
// config across both layers before go-live.
//
// Flow: create a Gr4vy checkout session -> redirect the customer to the hosted
// Embed page -> Gr4vy processes via its routed downstream acquirer -> customer
// returns to our response URL; statusCheck reads the transaction. Built from
// PUBLIC Gr4vy docs, NOT a live merchant spec.
//
// TODO(go-live) — verify against the merchant's Gr4vy account:
//   - Base URL is MULTI-TENANT: `https://api.{GR4VY_ID}.gr4vy.app` (credential
//     GR4VY_ID), overridable via credential.BASE_URL (sandbox is typically
//     `https://api.sandbox.{GR4VY_ID}.gr4vy.app`).
//   - AUTH (FLAGGED): credential.API_TOKEN (static Bearer) is tried first;
//     fallback signs a short-lived ES512 JWT from credential.PRIVATE_KEY_PEM
//     (+ optional credential.PRIVATE_KEY_ID as `kid`). JWT claims
//     (iss/scopes/kid/embed vs api scopes) are UNVERIFIED — confirm the token
//     scheme Gr4vy expects for server-side API calls.
//   - `amount` is MINOR units (cents) — order.amount (major) is converted with
//     Math.round(amount * 100). Verify for 0/3-decimal currencies.
//   - EMBED HOSTED MECHANISM (GO-LIVE-CRITICAL, FLAGGED): Gr4vy Embed is a
//     JS drop-in, not a Gr4vy-hosted redirect page. Best-effort here: POST
//     /checkout/sessions, then REDIRECT to a URL returned on the session
//     (url/checkout_url/redirect_url) or, failing that, to
//     credential.HOSTED_URL?session_id=... (a merchant/PayFlow-served page that
//     mounts Gr4vy Embed with the session). Confirm the actual hosted
//     mechanism and endpoint (/checkout/sessions vs /checkout-sessions).
//   - The checkout SESSION id (temp_order_id) is NOT the transaction id —
//     statusCheck/refund prefer callbackdata.transaction_id /
//     acquirer_transaction_id; confirm how the transaction id returns
//     (redirect params / webhook target).
//   - Transaction statuses assumed: authorization_succeeded /
//     capture_succeeded / capture_pending (success), processing /
//     buyer_approval_pending (pending), authorization_declined /
//     authorization_failed / cancelled / ... (failure).
//   - Webhook signature: HMAC-SHA256 hex over the raw body keyed by
//     credential.WEBHOOK_SECRET, compared to `x-gr4vy-signature`
//     (comma-separated candidates supported). Scheme UNVERIFIED — Gr4vy also
//     supports plain authentication headers on webhook config.

// Gr4vy transaction statuses.
const GR4VY_SUCCESS_STATUSES = ['authorization_succeeded', 'capture_succeeded', 'capture_pending'];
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

class Gr4vyNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.gr4vy, Type.nonseamless);
	}

	/**
	 * Creates a Gr4vy checkout session and redirects the customer to the hosted
	 * Embed page. See the Embed-hosted-mechanism go-live flag in the header.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const baseUrl = resolveBaseUrl(credential);
		if (!baseUrl || (!credential.API_TOKEN && !credential.PRIVATE_KEY_PEM)) {
			await this._persistCreateOrderFailure(
				order,
				'MISSING_CREDENTIALS',
				'Missing required Gr4vy credentials (GR4VY_ID/BASE_URL and API_TOKEN/PRIVATE_KEY_PEM)'
			);
			return this._createErrorResponse('Gr4vy configuration error');
		}

		try {
			const token = buildBearerToken(credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Gr4vy authentication token could not be built');
				return this._createErrorResponse('Payment processing error');
			}

			const payload = {
				amount: Math.round(Number(order.amount) * 100),
				currency: (order.curr_code || '').toUpperCase(),
				external_identifier: order.trans_id,
				metadata: { trans_id: order.trans_id },
				return_url: `${appUrl}/core/payment/response/${order._id}`,
			};

			const response = await axios.post(credential.CHECKOUT_SESSION_URL || `${baseUrl}/checkout/sessions`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.gr4vy, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const session = response.data || {};
			if (!session.id) {
				const message = session.message || 'Gr4vy checkout session creation failed';
				await this._persistCreateOrderFailure(order, session.code || 'CREATE_SESSION_FAILED', message, {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._createErrorResponse('Payment processing error');
			}

			await Order.updateOne({ _id: order._id }, { temp_order_id: session.id });

			// Prefer a hosted URL returned by Gr4vy; fall back to the configured
			// Embed hosting page (see go-live flag).
			let actionUrl = session.url || session.checkout_url || session.redirect_url || session.approval_url;
			if (!actionUrl && credential.HOSTED_URL) {
				const params = new URLSearchParams({
					session_id: session.id,
					return_url: `${appUrl}/core/payment/response/${order._id}`,
				});
				actionUrl = `${String(credential.HOSTED_URL).replace(/\/$/, '')}?${params.toString()}`;
			}
			if (!actionUrl) {
				await this._persistCreateOrderFailure(
					order,
					'NO_REDIRECT_URL',
					'Gr4vy returned no hosted redirect URL and no HOSTED_URL is configured for Embed'
				);
				return this._createErrorResponse('Payment processing error');
			}

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.REDIRECT,
				render_data: {
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: actionUrl,
					form_fields: { session_id: session.id },
					method: 'GET',
				},
				acquirer_type: `${AcqName.gr4vy}_${Type.nonseamless}`,
			};
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.message || errBody?.detail || e.message || 'Gr4vy order creation failed';
			console.error('Gr4vyNonSeamlessClient createOrder error:', apiError);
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
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Reads the Gr4vy transaction status. Prefers the transaction id from the
	 * return redirect / webhook over the checkout-session id (temp_order_id).
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = resolveBaseUrl(credential);
			const transactionId = order.callbackdata?.transaction_id || order.acquirer_transaction_id || order.temp_order_id;
			if (!baseUrl || !transactionId) {
				return this._statusFailure('FAILED', 'No Gr4vy transaction reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Gr4vy transaction id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const token = buildBearerToken(credential);
			const response = await axios.get(`${baseUrl}/transactions/${transactionId}`, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.gr4vy, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const transaction = response.data || {};
			if (transaction.id && transaction.id !== order.acquirer_transaction_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: transaction.id });
			}

			const isSuccess = GR4VY_SUCCESS_STATUSES.includes(transaction.status);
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
			console.error('Gr4vyNonSeamlessClient statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Gr4vy status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/** Refunds a Gr4vy transaction (full or partial), amount in MINOR units. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = resolveBaseUrl(credential);
			const token = buildBearerToken(credential);
			const transactionId = order.acquirer_transaction_id || order.temp_order_id;
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.gr4vy, Type.nonseamless);

			const response = await axios.post(
				`${baseUrl}/transactions/${transactionId}/refunds`,
				{ amount: convertedAmount },
				{
					headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.gr4vy, type: Type.nonseamless, steps: Steps.refundOrder },
				}
			);

			return {
				success: true,
				status_code: response.data?.status,
				refundid: response.data?.id,
				raw_response: response.data,
			};
		} catch (error) {
			console.error('Gr4vyNonSeamlessClient refund error:', error.response?.data?.message || error.message);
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
	 * WEBHOOK_SECRET is configured and a signature is present.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const signature = headers['x-gr4vy-signature'] || webhookData.signature || '';

			let verified = false;
			if (credential?.WEBHOOK_SECRET && signature) {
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
			const isSuccess = GR4VY_SUCCESS_STATUSES.includes(transaction.status);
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
			console.error('Gr4vyNonSeamlessClient webhook error:', error.message);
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
				payment_id: '',
				raw_response: { error: message },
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
						step: overrides.step || FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Gr4vy createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { Gr4vyNonSeamlessClient };
