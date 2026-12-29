const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { logType } = require('../../../../../shared/loggers/types.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { extraLogger } = require('../../../../../shared/utils/logger.js');
const extraLoggerTypes = require('../../../../../types/enums/extraLogger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Airwallex hosted-checkout non-seamless client.
//
// Flow: authenticate (x-client-id + x-api-key → Bearer token) → create a
// Payment Intent → render `airwallex_checkout.ejs`, which loads the Airwallex
// Components SDK and calls `payments.redirectToCheckout()` with the intent id +
// client_secret. Airwallex redirects back to our response URL; statusCheck reads
// the intent status. Webhooks are HMAC-SHA256 signed over `timestamp + rawBody`.
//
// The SDK hand-off replaces the old hand-built hosted-page URL: Airwallex builds
// the checkout URL itself, so we no longer depend on a per-merchant HOSTED_URL
// (which is env-specific and easy to misconfigure) nor on guessing which query
// params the hosted page whitelists.

const DEFAULT_BASE_URL = 'https://api.airwallex.com';
const DEFAULT_SDK_URL = 'https://static.airwallex.com/components/sdk/v1/index.js';
// Airwallex Components SDK environment keys.
const SDK_ENV_DEMO = 'demo';
const SDK_ENV_PROD = 'prod';
// PayFlow purple — overridable per merchant for white-labelled checkouts.
const DEFAULT_COLOR_BRAND = '#59176B';

/**
 * Resolves the Components SDK `env` key. Explicit credential config wins;
 * otherwise it is inferred from the API host, since the sandbox is reachable as
 * both `api-demo.airwallex.com` and `api.sandbox.airwallex.com`.
 * @param {object} credential - merchant acquirer credential
 * @param {string} baseUrl - resolved Airwallex API base URL
 * @returns {string} `demo` or `prod`
 */
function resolveSdkEnv(credential = {}, baseUrl = '') {
	if (credential.SDK_ENV) {
		return credential.SDK_ENV;
	}
	return /sandbox|demo/i.test(baseUrl) ? SDK_ENV_DEMO : SDK_ENV_PROD;
}

// Airwallex payment_intent statuses.
const AIRWALLEX_SUCCESS_STATUSES = ['SUCCEEDED', 'CAPTURE_REQUESTED'];
const AIRWALLEX_FAILURE_STATUSES = ['CANCELLED', 'FAILED', 'EXPIRED'];

// Airwallex refund statuses. The happy path RECEIVED -> ACCEPTED -> SETTLED was
// observed end to end against the sandbox on 2026-08-05; a refund sits in
// RECEIVED/ACCEPTED for minutes before settling, which is why polling is needed
// at all — the refund record would otherwise stay REFUND_PENDING forever.
// TODO(go-live): only RECEIVED, ACCEPTED and SETTLED have been seen live. The
// failure members below are defensive; confirm the full enum with Airwallex.
const AIRWALLEX_REFUND_SUCCESS_STATUSES = ['SETTLED', 'SUCCEEDED', 'ACCEPTED'];
const AIRWALLEX_REFUND_FAILURE_STATUSES = ['FAILED', 'CANCELLED', 'DECLINED', 'EXPIRED'];
// ACCEPTED is deliberately absent: it is treated as a success (see
// AIRWALLEX_REFUND_SUCCESS_STATUSES) because Airwallex has committed to the refund
// by that point, and waiting for SETTLED can take many minutes.
const AIRWALLEX_REFUND_PENDING_STATUSES = ['RECEIVED', 'PENDING', 'PROCESSING'];

/**
 * Maps an Airwallex refund status onto the app-level status stored on the refund
 * record, following the same acquirer-to-app mapping approach as PayGlocal's
 * mapPayglocalStatus. An unrecognised status is reported as still pending rather
 * than failed, so a new Airwallex status cannot silently mark a good refund failed.
 * @param {string} status - raw Airwallex refund status
 * @returns {string} REFUNDED | REFUND_FAILED | REFUND_PENDING
 */
function mapAirwallexRefundStatus(status) {
	const normalised = String(status || '').toUpperCase();
	if (AIRWALLEX_REFUND_SUCCESS_STATUSES.includes(normalised)) {
		return 'REFUNDED';
	}
	if (AIRWALLEX_REFUND_FAILURE_STATUSES.includes(normalised)) {
		return 'REFUND_FAILED';
	}
	return 'REFUND_PENDING';
}

/**
 * Classifies a non-success Airwallex payment intent. Airwallex surfaces decline
 * detail under `latest_payment_attempt.status`/`latest_payment_attempt.captured`
 * and a top-level failure object; we default to an acquirer decline and mark 3DS
 * when the message is authentication-related.
 * @param {object} intent - Airwallex payment intent
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyAirwallexFailure(intent = {}) {
	const attempt = intent.latest_payment_attempt || {};
	const authFailure = attempt.authentication_data || {};
	const code = attempt.provider_original_response_code || intent.status || null;
	const message =
		attempt.provider_decline_reason || authFailure.failure_reason || intent.status || 'Payment failed at Airwallex';
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(message);
	const isUser = intent.status === 'CANCELLED';
	return {
		source: isUser ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: isUser ? 'Payment cancelled by customer' : message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class AirwallexNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.airwallex, Type.nonseamless);
	}

	/**
	 * Authenticates with Airwallex and returns a Bearer token.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} credential - Contains { CLIENT_ID, API_KEY, BASE_URL }.
	 * @returns {Promise<string|undefined>} Bearer token, or undefined on failure.
	 */
	async generateToken(reqId, order, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const response = await axios.post(
			`${baseUrl}/api/v1/authentication/login`,
			{},
			{
				headers: {
					'x-client-id': credential.CLIENT_ID,
					'x-api-key': credential.API_KEY,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.airwallex, type: Type.nonseamless, steps: Steps.generateToken },
			}
		);
		return response.data?.token;
	}

	/**
	 * Creates an Airwallex Payment Intent and renders the Components SDK checkout.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} merchantInfo - Merchant details (unused here, kept for signature).
	 * @param {object} credential - Contains { CLIENT_ID, API_KEY, BASE_URL, SDK_URL, SDK_ENV, COLOR_BRAND }.
	 * @returns {Promise<object>} { success, render_type, render_data } or error object.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { CLIENT_ID, API_KEY } = credential;
		console.log('credentials', credential);
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!CLIENT_ID || !API_KEY) {
			await this.persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Airwallex credentials');
			return this.createErrorResponse('Airwallex configuration error');
		}

		try {
			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				await this.persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Airwallex authentication failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this.createErrorResponse('Payment processing error');
			}

			// Commented out alongside the `customer` field below — restore both together.
			// const billing = order.billing_details || {};
			const payload = {
				request_id: order.trans_id,
				merchant_order_id: order.merchant_order_token || order.trans_id,
				amount: Number(order.amount),
				currency: (order.curr_code || '').toUpperCase(),
				return_url: `${appUrl}/core/payment/response/${order._id}`,
				// order: { products: [{ name: order.ord_title || order.desc || order.trans_id }] },
				// customer: billing.email ? { email: billing.email, first_name: billing.name || '' } : undefined,
			};

			const response = await axios.post(`${baseUrl}/api/v1/pa/payment_intents/create`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.airwallex,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => ({
						customStatusCode: responseData?.id && responseData?.client_secret ? StepStatus.SUCCESS : StepStatus.FAIL,
					}),
				},
			});

			const intent = response.data || {};
			if (intent.id && intent.client_secret) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: intent.id });

				// Success, failure and cancel all land on the same response handler;
				// it re-reads the intent via statusCheck to decide the outcome.
				const responseUrl = `${appUrl}/core/payment/response/${order._id}`;

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'airwallex_checkout',
						form_fields: {
							sdkUrl: credential.SDK_URL || DEFAULT_SDK_URL,
							env: resolveSdkEnv(credential, baseUrl),
							intent_id: intent.id,
							client_secret: intent.client_secret,
							currency: payload.currency,
							successUrl: responseUrl,
							failUrl: responseUrl,
							cancelUrl: responseUrl,
							colorBrand: credential.COLOR_BRAND || DEFAULT_COLOR_BRAND,
						},
						method: 'GET',
					},
					acquirer_type: `${AcqName.airwallex}_${Type.nonseamless}`,
				};
			}

			const message = intent.message || 'Airwallex payment intent creation failed';
			await this.persistCreateOrderFailure(order, intent.code || 'CREATE_INTENT_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this.createErrorResponse('Payment processing error');
		} catch (err) {
			const apiError = err.response?.data?.message || err.message || 'Airwallex transaction creation failed';
			console.error('Error in Airwallex createOrder:', apiError);
			await this.persistCreateOrderFailure(order, err.response?.data?.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: err.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			// acquirer_down only when Airwallex never answered — a 4xx/5xx body means it
			// did, so failing over to another acquirer would be wrong.
			return this.createErrorResponse('Payment processing error', Boolean(err.isAxiosError && !err.response));
		}
	}

	/**
	 * Reads the Payment Intent status and reconciles any existing refunds.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Should include temp_order_id or callbackdata.intent_id.
	 * @param {object} credential - Contains { CLIENT_ID, API_KEY, BASE_URL }.
	 * @returns {Promise<object>} { success, data } or { success: false, data } on failure.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const intentId = order.callbackdata?.intent_id || order.temp_order_id;
			if (!intentId) {
				return this.statusFailure('FAILED', 'No payment intent reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Airwallex intent id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const token = await this.generateToken(reqId, order, credential);
			const response = await axios.get(`${baseUrl}/api/v1/pa/payment_intents/${intentId}`, {
				headers: { Authorization: `Bearer ${token}` },
				metadata: {
					reqId,
					order,
					name: AcqName.airwallex,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => ({
						customStatusCode: AIRWALLEX_SUCCESS_STATUSES.includes(responseData?.status)
							? StepStatus.STATUS_SUCCESS
							: StepStatus.STATUS_FAIL,
					}),
				},
			});

			const intent = response.data || {};
			const attempt = intent.latest_payment_attempt || {};
			if (attempt.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: attempt.id });
			}

			const isSuccess = AIRWALLEX_SUCCESS_STATUSES.includes(intent.status);
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyAirwallexFailure(intent));

			// Reconcile existing refunds — mirrors Razorpay NSL's statusCheck pattern:
			// fetchAndUpdateRefunds updates the DB records + order, then the returned
			// in-memory array (not a DB re-read) drives final_status, so an idempotent
			// poll where the record was already flipped still reports correctly.
			//
			// final_status must be the acquirer's OWN status code, because the service
			// layer resolves it via `status_mapping.find(e => e.aqcode === status_code)`
			// and only then updates order.status and populates integration_response.
			// Razorpay gets away with 'processed' because that is literally a Razorpay
			// refund status; the Airwallex equivalents are RECEIVED / ACCEPTED / SETTLED
			// / FAILED. Returning app-level values like 'REFUNDED' finds no aqcode match,
			// which silently drops both the status update and integration_response.
			//
			// PARTIAL_REFUNDED is the one exception — Airwallex has no partial-refund
			// status of its own, so the app-level code is used (as Razorpay does).
			let final_status = '';
			if (order.refundCheck || String(order.status || '').toUpperCase() === 'REFUND_PENDING') {
				const updatedRefund = await this.fetchAndUpdateRefunds(reqId, order, credential);

				if (updatedRefund.success && updatedRefund.refunds.length > 0) {
					const pendingObjects = updatedRefund.refunds.filter((obj) => obj.status === 'REFUND_PENDING');
					const failedObjects = updatedRefund.refunds.filter((obj) => obj.status === 'REFUND_FAILED');
					const successObjects = updatedRefund.refunds.filter(
						(obj) => obj.status === 'REFUNDED' || obj.status === 'PARTIAL_REFUNDED'
					);

					if (pendingObjects.length > 0) {
						final_status = pendingObjects[0].acquirer_status || 'REFUND_PENDING';
					} else if (failedObjects.length > 0) {
						// App-level, not the raw acquirer status: Airwallex reuses FAILED for
						// payment intents, so the raw code would resolve through the payment-side
						// mapping and report a failed payment instead of a failed refund.
						final_status = 'REFUND_FAILED';
					} else if (successObjects.length > 0) {
						// Amounts on the local refund records are minor units, as is order.amount.
						const totalRefunded = successObjects.reduce((sum, obj) => sum + Number(obj.amount || 0), 0);
						const totalAmount = successObjects[0]?.total_amount
							? Number(successObjects[0].total_amount)
							: Number(order.amount);
						const isFullyRefunded = Math.round(totalRefunded) === Math.round(totalAmount);
						final_status = isFullyRefunded ? successObjects[0].acquirer_status || 'REFUNDED' : 'PARTIAL_REFUNDED';
					}
				}

				await extraLogger(reqId, order, updatedRefund, extraLoggerTypes.FETCH_AND_UPDATE_REFUNDS_FAILS, logType.error);
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: final_status || intent.status,
					payment_ref: intent.merchant_order_id || order.trans_id,
					payment_id: attempt.id || intent.id || '',
					acquirer_transaction_id: attempt.id || '',
					raw_response: intent,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Error in Airwallex statusCheck:', error.message);
			return this.statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Airwallex status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Refund a captured Payment Intent (full or partial).
	 *
	 * Returns the create-response status mapped to an app-level code
	 * (REFUNDED / REFUND_PENDING / REFUND_FAILED). Airwallex settles refunds
	 * asynchronously (RECEIVED → ACCEPTED → SETTLED), so the record will
	 * typically be written as REFUND_PENDING here and reconciled to its final
	 * status by `fetchAndUpdateRefunds` the next time `statusCheck` runs.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, order, credential);
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.airwallex, Type.nonseamless);

			const payload = {
				request_id: `${order.trans_id}_refund_${Date.now()}`,
				payment_intent_id: order.temp_order_id,
				amount: convertedAmount,
			};

			const response = await axios.post(`${baseUrl}/api/v1/pa/refunds/create`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.airwallex,
					type: Type.nonseamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						const status = String(responseData?.status || '').toUpperCase();
						if (!responseData?.id) {
							return { customStatusCode: StepStatus.MISSING_REFERENCE };
						}
						if (AIRWALLEX_REFUND_SUCCESS_STATUSES.includes(status)) {
							return { customStatusCode: StepStatus.REFUND_SUCCESS };
						}
						if (AIRWALLEX_REFUND_FAILURE_STATUSES.includes(status)) {
							return { customStatusCode: StepStatus.REFUND_FAIL };
						}
						return { customStatusCode: StepStatus.REFUND_PENDING };
					},
				},
			});

			const createdRefund = response.data || {};
			return {
				success: true,
				status_code: mapAirwallexRefundStatus(createdRefund.status),
				refundid: createdRefund.id,
				payment_ref: order.trans_id,
				payment_id: order.trans_id,
				raw_response: createdRefund,
				payment_gateway_response: this.buildRefundGatewayResponse(createdRefund),
			};
		} catch (error) {
			return this.handleRefundError(error);
		}
	}

	/**
	 * Reconciles local refund records against Airwallex's refund list for the
	 * payment intent (razorpay-style `fetchAndUpdateRefunds`).
	 *
	 * A refund is written to the refund record as REFUND_PENDING at creation and
	 * Airwallex settles it asynchronously (RECEIVED -> ACCEPTED -> SETTLED), so
	 * this reads GET /api/v1/pa/refunds?payment_intent_id=..., matches each local
	 * REFUND_PENDING / REFUND_FAILED record by acq_refund_id, and writes the
	 * resolved status (REFUNDED / PARTIAL_REFUNDED / REFUND_PENDING /
	 * REFUND_FAILED) back to the refund record and the order — including
	 * refunded_amount for settled refunds.
	 *
	 * Airwallex reports refund amounts in major units while the local refund /
	 * order records hold minor units, so the API amount is converted (x100)
	 * before comparing and accumulating — the same 100x pitfall `/pa/refunds/create`
	 * hit (see convertRefundAmount).
	 *
	 * @param {string} reqId - request id for logging
	 * @param {object} order - order the refunds belong to
	 * @param {object} credential - merchant Airwallex credential
	 * @returns {Promise<{ success: boolean, refunds: Array, error?: string }>}
	 */
	async fetchAndUpdateRefunds(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const intentId = order.callbackdata?.intent_id || order.temp_order_id;
			if (!intentId) {
				return {
					success: false,
					refunds: [],
					error: 'No Airwallex payment intent reference for refund reconciliation',
				};
			}

			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				return { success: false, refunds: [], error: 'Airwallex authentication failed' };
			}

			const response = await axios.get(`${baseUrl}/api/v1/pa/refunds`, {
				params: { payment_intent_id: intentId, page_size: 200 },
				headers: { Authorization: `Bearer ${token}` },
				metadata: {
					reqId,
					order,
					name: AcqName.airwallex,
					type: Type.nonseamless,
					steps: Steps.fetchRefunds,
					evaluateResponse: (responseData) => ({
						customStatusCode: Array.isArray(responseData?.items) ? 'SUCCESS' : 'FAIL',
					}),
				},
			});

			const airwallexRefunds = response.data?.items || [];
			const refundObjects = await Refund.find({ trans_id: order.trans_id });

			// Map Airwallex refunds by id for quick lookup.
			const airwallexMap = new Map(airwallexRefunds.map((refund) => [refund.id, refund]));

			const updatedRefunds = [];
			for (const obj of refundObjects) {
				const current = typeof obj.toObject === 'function' ? obj.toObject() : { ...obj };

				if (current.status !== 'REFUND_PENDING' && current.status !== 'REFUND_FAILED') {
					// Not pending/failed — already terminal, keep as is. The raw acquirer
					// status is still attached so statusCheck can report it as status_code.
					updatedRefunds.push({
						...current,
						acquirer_status: airwallexMap.get(current.acq_refund_id)?.status,
					});
					continue;
				}

				const airwallexRefund = airwallexMap.get(current.acq_refund_id);
				if (!airwallexRefund) {
					// No matching Airwallex refund yet, keep as is.
					updatedRefunds.push(current);
					continue;
				}

				const rawStatus = String(airwallexRefund.status || '').toUpperCase();
				let updatedRefundStatus = current.status; //NOSONAR
				let newRemainingAmnt = current.remaining_amnt;

				if (AIRWALLEX_REFUND_SUCCESS_STATUSES.includes(rawStatus)) {
					// Airwallex refund amounts are major units; local records are minor.
					const refundAmount = Math.round(Number(airwallexRefund.amount || 0) * 100);
					const remaining = Number(current.remaining_amnt) || 0;
					if (remaining > refundAmount) {
						updatedRefundStatus = 'PARTIAL_REFUNDED';
						newRemainingAmnt = remaining - refundAmount;
					} else {
						updatedRefundStatus = 'REFUNDED';
						newRemainingAmnt = 0;
					}
					// Flip the refund record first — the status-guarded update acts as the
					// idempotency lock, so a failed write or a racing status check cannot
					// double-count refunded_amount on the order. Only the poll that actually
					// transitions the record increments.
					const refundRecordUpdate = await Refund.updateOne(
						{
							acq_refund_id: current.acq_refund_id,
							status: { $in: ['REFUND_PENDING', 'REFUND_FAILED'] },
						},
						{ status: updatedRefundStatus, remaining_amnt: newRemainingAmnt }
					);
					if (refundRecordUpdate.modifiedCount > 0) {
						await Order.updateOne(
							{ _id: order._id },
							{
								status: updatedRefundStatus,
								$inc: { refunded_amount: refundAmount },
							}
						);
					}
				} else if (AIRWALLEX_REFUND_FAILURE_STATUSES.includes(rawStatus)) {
					updatedRefundStatus = 'REFUND_FAILED';
					if (String(order.status || '').toUpperCase() !== 'REFUND_FAILED') {
						await Order.updateOne({ _id: order._id }, { status: 'REFUND_FAILED' });
					}
				} else {
					updatedRefundStatus = 'REFUND_PENDING';
					if (String(order.status || '').toUpperCase() !== 'REFUND_PENDING') {
						await Order.updateOne({ _id: order._id }, { status: 'REFUND_PENDING' });
					}
				}

				// Update the refund record for the non-terminal branches too — e.g. a
				// REFUND_PENDING record Airwallex reports as failed must not stay pending
				// forever. (Same-value writes are idempotent; no $inc happens here.)
				if (!AIRWALLEX_REFUND_SUCCESS_STATUSES.includes(rawStatus)) {
					await Refund.updateOne(
						{ acq_refund_id: current.acq_refund_id },
						{ status: updatedRefundStatus, remaining_amnt: newRemainingAmnt }
					);
				}

				// Keep the resolved record in the returned list regardless of who won the
				// status flip, so the caller derives the same status either way.
				// `acquirer_status` carries Airwallex's own refund status (RECEIVED /
				// ACCEPTED / SETTLED / FAILED) so statusCheck can return it as status_code —
				// the acquirer's status_mapping is keyed on those raw codes, not on our
				// app-level REFUNDED / REFUND_PENDING values.
				updatedRefunds.push({
					...current,
					status: updatedRefundStatus,
					remaining_amnt: newRemainingAmnt,
					acquirer_status: rawStatus,
				});
			}

			return { success: true, refunds: updatedRefunds };
		} catch (error) {
			console.error('Error in fetchAndUpdateRefunds (Airwallex NSL):', error.message);
			return {
				success: false,
				refunds: [],
				error: error.message || 'Error processing refund update',
			};
		}
	}

	/**
	 * Verifies an Airwallex webhook: HMAC-SHA256 of `timestamp + rawBody` keyed
	 * by the webhook secret, compared against the `x-signature` header.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} webhookData - Contains { headers, rawBody, body }.
	 * @param {object} credential - Contains { WEBHOOK_SECRET }.
	 * @returns {Promise<object>} { success, verified, data } or { success: false, message }.
	 */
	async webhook(reqId, webhookData, credential) {
		const acquirerName = `${AcqName.airwallex}_${Type.nonseamless}`;
		try {
			const { WEBHOOK_SECRET } = credential;
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const timestamp = headers['x-timestamp'] || webhookData.timestamp || '';
			const signature = headers['x-signature'] || webhookData.signature || '';

			let verified = false;
			if (WEBHOOK_SECRET && signature) {
				const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${timestamp}${rawBody}`).digest('hex');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const intent = body.data?.object || body;

			// Read-only lookup purely for Kibana log enrichment (payflowTxnId,
			// merchantOrderToken, merchantId, amount, currency) — the controller's
			// enrichLogWithOrder call needs `order` + `acqName` on this return, the same
			// shape Razorpay/PayGlocal's webhook() already provide. This does not drive
			// the actual status transition: that happens via handleAcquirerWebHook's
			// webhookCallAndUpdate re-verify, so a lookup miss/failure here must not fail
			// webhook verification.
			let order = null;
			try {
				order = await Order.findOne({
					$or: [
						{ trans_id: intent.merchant_order_id },
						{ temp_order_id: intent.id },
						{ acquirer_transaction_id: intent.id },
					],
				}).lean();
			} catch (lookupErr) {
				console.error('Airwallex webhook order lookup failed:', lookupErr.message);
			}

			return {
				success: verified && AIRWALLEX_SUCCESS_STATUSES.includes(intent.status),
				verified,
				order,
				acqName: acquirerName,
				transaction_id: order?.trans_id || intent.merchant_order_id || '',
				data: {
					status_code: intent.status,
					payment_ref: intent.merchant_order_id,
					payment_id: intent.id,
					raw_response: body,
					...(verified &&
					!AIRWALLEX_SUCCESS_STATUSES.includes(intent.status) &&
					AIRWALLEX_FAILURE_STATUSES.includes(intent.status)
						? toStatusFailureFields(classifyAirwallexFailure(intent))
						: {}),
				},
			};
		} catch (error) {
			console.error('Airwallex webhook error:', error.message);
			return { success: false, acqName: acquirerName, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Shapes a createOrder failure that must render the error view.
	 * @param {string} errormsg - Customer-safe message (never acquirer internals).
	 * @param {boolean} [acquirerDown] - True only when Airwallex never responded.
	 * @returns {object}
	 */
	createErrorResponse(errormsg, acquirerDown = false) {
		return {
			success: false,
			message: errormsg,
			acquirer_down: acquirerDown,
			render_type: viewTypes.RENDER,
			render_data: { view_name: 'error', action_url: '', form_fields: {}, method: 'GET', errormsg },
		};
	}

	/**
	 * Shapes a statusCheck that could not resolve the payment intent.
	 * @param {string} statusCode - Status code reported to the caller.
	 * @param {string} message - Human-readable message.
	 * @param {object} order - The order document.
	 * @param {object} failureInput - Passed to toStatusFailureFields.
	 * @returns {object}
	 */
	statusFailure(statusCode, message, order, failureInput) {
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

	/**
	 * Normalises a refund exception, mirroring Razorpay NSL's handleError.
	 * @param {Error} err - The thrown axios/runtime error.
	 * @returns {object}
	 */
	handleRefundError(err) {
		const message = this.buildRefundErrorMessage(err);
		console.error('Error in Airwallex refund:', message);
		return {
			success: false,
			message,
			acquirer_down: Boolean(err.isAxiosError && !err.response),
			error_code: err.response?.data?.code || err.response?.status || 'UNKNOWN_ERROR',
			raw_response: err.response?.data || { error: err.message },
		};
	}

	/**
	 * Builds a refund error message, preferring Airwallex's own description.
	 * @param {Error} err - The thrown axios/runtime error.
	 * @returns {string}
	 */
	buildRefundErrorMessage(err) {
		const apiError = err.response?.data;
		if (apiError?.message) {
			return `Airwallex Error: ${apiError.message}`;
		}
		if (apiError?.code) {
			return `Airwallex Error: ${apiError.code}`;
		}
		if (err.message) {
			return `Refund request failed: ${err.message}`;
		}
		return 'Unknown Airwallex refund error';
	}

	/**
	 * Builds the payment_gateway_response block the refund service persists.
	 * @param {object} refund - Airwallex refund payload.
	 * @returns {{ supplier_id: string, sub_supplier_id: string, created: string }}
	 */
	buildRefundGatewayResponse(refund = {}) {
		return {
			supplier_id: refund.payment_intent_id || '',
			sub_supplier_id: refund.payment_attempt_id || '',
			created: refund.created_at || '',
		};
	}

	/**
	 * Persists a createOrder failure_reason. Some createOrder callers do not
	 * persist the flat failure_* fields from the return object.
	 * @param {object} order - The order document.
	 * @param {string} code - Failure code.
	 * @param {string} message - Failure message.
	 * @param {object} [overrides] - Optional { source } override.
	 */
	async persistCreateOrderFailure(order, code, message, overrides = {}) {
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
			console.error('Failed to persist Airwallex createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { AirwallexNonSeamlessClient };
