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

// Airwallex server-to-server (seamless) card client.
// Flow: authenticate (x-client-id + x-api-key -> Bearer token) -> create a
// Payment Intent -> confirm it with the raw card collected on the PayFlow host
// page. 3DS (REQUIRES_CUSTOMER_ACTION) is driven by PayFlow via next_action;
// SUCCEEDED / REQUIRES_CAPTURE hand control back to our response handler.
// Refunds post against the payment intent; webhooks are HMAC-SHA256 signed
// over `timestamp + rawBody`.

const DEFAULT_BASE_URL = 'https://api.airwallex.com';

// Airwallex payment_intent statuses (seamless / S2S confirm).
const AIRWALLEX_SUCCESS_STATUSES = ['SUCCEEDED', 'REQUIRES_CAPTURE'];
const AIRWALLEX_ACTION_STATUSES = ['REQUIRES_CUSTOMER_ACTION'];
const AIRWALLEX_FAILURE_STATUSES = ['REQUIRES_PAYMENT_METHOD', 'CANCELLED', 'FAILED', 'EXPIRED'];

// Airwallex refund statuses. Refunds settle asynchronously
// (RECEIVED -> ACCEPTED -> SETTLED), which is why statusCheck polls and
// reconciles them via fetchAndUpdateRefunds.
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

/** Parse "MM/YY" or "MM/YYYY" into { expiry_month, expiry_year } (4-digit year). */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		year = parseInt(yearStr, 10);
	}
	return { expiry_month: String(parseInt(month, 10)).padStart(2, '0'), expiry_year: String(year) };
}

/**
 * Classifies a non-success Airwallex payment intent (mirrors the NSL client).
 * Airwallex surfaces decline detail under `latest_payment_attempt` and the
 * top-level status; we default to an acquirer decline and mark step '3DS' when
 * the reason is authentication-related, USER when the customer cancelled.
 * @param {object} intent - Airwallex payment intent / confirm response
 * @param {string} defaultStep - Step to record when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyAirwallexFailure(intent = {}, defaultStep) {
	const attempt = intent.latest_payment_attempt || {};
	const authFailure = attempt.authentication_data || {};
	const code = attempt.provider_original_response_code || intent.status || null;
	const message =
		attempt.provider_decline_reason || authFailure.failure_reason || intent.status || 'Payment failed at Airwallex';
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(String(message));
	const isUser = intent.status === 'CANCELLED';
	return {
		source: isUser ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: isUser ? 'Payment cancelled by customer' : message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : defaultStep || FAILURE_STEPS.AUTHORIZATION,
	};
}

class AirwallexSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.airwallex, Type.seamless);
	}

	/**
	 * Create + confirm an Airwallex Payment Intent server-to-server (seamless).
	 * Card data is collected on the PayFlow host page and sent to Airwallex
	 * directly; PayFlow drives the 3DS redirect. Only CARD is supported.
	 *
	 * Response contract mirrors the HyperPay seamless client:
	 *   - success / orderCreated / data block / acquirer_type / acquirer_transaction_id
	 *     on a synchronous approval;
	 *   - render_type: RENDER + render_data (view_name 'POST_FORM' auto-submit) when
	 *     3DS / additional authentication is required;
	 *   - success: false + render_type RENDER error view on every failure.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			const pt = order.payment_method_details?.type;
			if (pt !== 'CARD') {
				return this._renderError(`Airwallex seamless supports CARD only, got ${pt}`);
			}

			if (!credential.CLIENT_ID || !credential.API_KEY) {
				await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Airwallex credentials', {
					source: FAILURE_SOURCES.OUR_END,
				});
				return this._renderError('Airwallex configuration error');
			}

			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Airwallex authentication failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._renderError('Payment processing error');
			}

			const createPayload = {
				request_id: order.trans_id,
				amount: Number(order.amount),
				currency: (order.curr_code || '').toUpperCase(),
				merchant_order_id: order.merchant_order_token || order.trans_id,
			};

			const createResp = await axios.post(`${baseUrl}/api/v1/pa/payment_intents/create`, createPayload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.airwallex,
					type: Type.seamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => ({
						customStatusCode: responseData?.id ? StepStatus.SUCCESS : StepStatus.FAIL,
					}),
				},
			});

			const intent = createResp.data || {};
			if (!intent.id) {
				const message = intent.message || 'Airwallex payment intent creation failed';
				await this._persistCreateOrderFailure(order, intent.code || 'CREATE_INTENT_FAILED', message, {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._renderError('Payment processing error');
			}

			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: intent.id, temp_order_id: intent.id });

			const cd = order.payment_method_details.card_details;
			const { expiry_month, expiry_year } = parseExpiry(cd.exp_date);
			const confirmPayload = {
				request_id: `${order.trans_id}_confirm`,
				payment_method: {
					type: 'card',
					card: {
						number: cd.card_number,
						expiry_month,
						expiry_year,
						cvc: cd.card_cvv,
						name: cd.card_holder_name || `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim(),
					},
				},
				payment_method_options: { card: { auto_capture: true } },
				return_url: `${appUrl}/core/payment/response/${order._id}`,
			};

			const confirmResp = await axios.post(
				`${baseUrl}/api/v1/pa/payment_intents/${intent.id}/confirm`,
				confirmPayload,
				{
					headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
					metadata: {
						reqId,
						order,
						name: AcqName.airwallex,
						type: Type.seamless,
						steps: Steps.createOrder,
						evaluateResponse: (responseData) => {
							const status = String(responseData?.status || '');
							if (AIRWALLEX_SUCCESS_STATUSES.includes(status)) {
								return { customStatusCode: StepStatus.SUCCESS };
							}
							if (AIRWALLEX_ACTION_STATUSES.includes(status)) {
								return { customStatusCode: StepStatus.PAYMENT_PENDING };
							}
							return { customStatusCode: StepStatus.FAIL };
						},
					},
				}
			);

			const confirmed = confirmResp.data || {};
			const attempt = confirmed.latest_payment_attempt || {};

			// 3DS / additional authentication required -> render the auto-submit
			// redirect page.
			if (AIRWALLEX_ACTION_STATUSES.includes(confirmed.status)) {
				const nextAction = confirmed.next_action || {};
				const redirectUrl = nextAction.url || nextAction.redirect_url || nextAction.redirect_to_url?.url;
				if (redirectUrl) {
					return {
						success: true,
						orderCreated: true,
						render_type: viewTypes.RENDER,
						acquirer_type: `${AcqName.airwallex}_${Type.seamless}`,
						acquirer_transaction_id: intent.id,
						render_data: {
							view_name: 'POST_FORM',
							action_url: redirectUrl,
							form_fields: {},
							method: 'GET',
						},
					};
				}
				// Action required but no redirect target — treat as a failure.
				await this._persistCreateOrderFailure(
					order,
					confirmed.status,
					'Airwallex requires customer action but returned no redirect URL',
					{ source: FAILURE_SOURCES.ACQUIRER, step: FAILURE_STEPS.THREE_DS }
				);
				return this._renderError('Payment processing error');
			}

			// Synchronous success / auto-capture -> hand control back to our own
			// response handler, which resolves the payment through statusCheck.
			if (AIRWALLEX_SUCCESS_STATUSES.includes(confirmed.status)) {
				return {
					success: true,
					orderCreated: true,
					data: {
						status_code: confirmed.status,
						acquirer_transaction_id: attempt.id || intent.id,
						payment_ref: confirmed.merchant_order_id || order.merchant_order_token || order.trans_id,
						payment_type: (confirmed.payment_method?.type || 'CARD').toUpperCase(),
						payment_id: intent.id,
						message: `Airwallex payment ${confirmed.status.toLowerCase()}`,
						raw_response: confirmed,
					},
					acquirer_type: `${AcqName.airwallex}_${Type.seamless}`,
					acquirer_transaction_id: attempt.id || intent.id,
				};
			}

			// Synchronous decline / failure — persist acquirer-wise classification.
			const failureInput = classifyAirwallexFailure(confirmed, FAILURE_STEPS.CREATE_ORDER);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								id: confirmed.id || intent.id || null,
								status: confirmed.status || null,
								provider_original_response_code: attempt.provider_original_response_code || null,
								provider_decline_reason: attempt.provider_decline_reason || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Airwallex createOrder failure_reason to DB:', _dbErr.message);
			}
			return {
				success: false,
				message: failureInput.message || `Airwallex payment failed (status: ${confirmed.status})`,
				data: {
					status_code: confirmed.status,
					acquirer_transaction_id: attempt.id || confirmed.id || intent.id,
					payment_ref: confirmed.merchant_order_id || order.merchant_order_token || order.trans_id,
					payment_id: intent.id,
					message: failureInput.message || `Airwallex payment failed (status: ${confirmed.status})`,
					raw_response: confirmed,
				},
				acquirer_down: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: failureInput.message || 'Payment Failed',
				},
			};
		} catch (e) {
			const apiError = e.response?.data?.message || e.message || 'Airwallex transaction creation failed';
			console.error('AirwallexSeamlessClient createOrder error:', apiError);
			await this._persistCreateOrderFailure(order, e.response?.data?.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._renderError('Payment processing error', Boolean(e.isAxiosError && !e.response));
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
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.airwallex,
					type: Type.seamless,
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
			const failureDetails = isSuccess
				? {}
				: toStatusFailureFields(classifyAirwallexFailure(intent, FAILURE_STEPS.AUTHORIZATION));

			// Reconcile existing refunds (Razorpay-style fetchAndUpdateRefunds) when the
			// order is being refunded. final_status must be the acquirer's OWN status
			// code: the service layer resolves it via
			// `status_mapping.find(e => e.aqcode === status_code)` and only then updates
			// order.status and integration_response. PARTIAL_REFUNDED is the one
			// exception — Airwallex has no partial-refund status, so the app-level
			// code is used (as Razorpay does).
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
			console.error('AirwallexSeamlessClient statusCheck error:', error.message);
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
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.airwallex, Type.seamless);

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
					type: Type.seamless,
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
					type: Type.seamless,
					steps: Steps.fetchRefunds,
					evaluateResponse: (responseData) => ({
						customStatusCode: Array.isArray(responseData?.items) ? 'SUCCESS' : 'FAIL',
					}),
				},
			});

			const airwallexRefunds = response.data?.items || [];
			const refundObjects = await Refund.find({ trans_id: order.trans_id });

			const airwallexMap = new Map(airwallexRefunds.map((refund) => [refund.id, refund]));

			const updatedRefunds = [];
			for (const obj of refundObjects) {
				const current = typeof obj.toObject === 'function' ? obj.toObject() : { ...obj };

				if (current.status !== 'REFUND_PENDING' && current.status !== 'REFUND_FAILED') {
					// Already terminal — keep as is, but attach the raw acquirer status so
					// statusCheck can report it as status_code.
					updatedRefunds.push({
						...current,
						acquirer_status: airwallexMap.get(current.acq_refund_id)?.status,
					});
					continue;
				}

				const airwallexRefund = airwallexMap.get(current.acq_refund_id);
				if (!airwallexRefund) {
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
					// Flip the record first — the status-guarded update is the idempotency
					// lock, so a racing status check can't double-count refunded_amount.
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

				// Update the record for non-terminal branches too, so a REFUND_PENDING
				// record Airwallex reports as failed doesn't stay pending forever.
				if (!AIRWALLEX_REFUND_SUCCESS_STATUSES.includes(rawStatus)) {
					await Refund.updateOne(
						{ acq_refund_id: current.acq_refund_id },
						{ status: updatedRefundStatus, remaining_amnt: newRemainingAmnt }
					);
				}

				// Keep the resolved record in the returned list regardless of who won the
				// status flip, so the caller derives the same status either way.
				// `acquirer_status` carries Airwallex's raw refund status (RECEIVED /
				// ACCEPTED / SETTLED / FAILED) so statusCheck can map it via status_mapping.
				updatedRefunds.push({
					...current,
					status: updatedRefundStatus,
					remaining_amnt: newRemainingAmnt,
					acquirer_status: rawStatus,
				});
			}

			return { success: true, refunds: updatedRefunds };
		} catch (error) {
			console.error('Error in fetchAndUpdateRefunds (Airwallex SL):', error.message);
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
		const acquirerName = `${AcqName.airwallex}_${Type.seamless}`;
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

	/** Authenticates with Airwallex and returns a Bearer token. */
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
				metadata: { reqId, order, name: AcqName.airwallex, type: Type.seamless, steps: Steps.generateToken },
			}
		);
		return response.data?.token;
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
		console.error('AirwallexSeamlessClient refund error:', message);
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

	_renderError(message, acquirerDown = false) {
		return {
			success: false,
			message,
			acquirer_down: acquirerDown || false,
			render_type: viewTypes.RENDER,
			render_data: {
				view_name: 'error',
				action_url: '',
				form_fields: {},
				method: 'GET',
				errormsg: message || 'Payment Failed',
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
			console.error('Failed to persist Airwallex createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { AirwallexSeamlessClient };
