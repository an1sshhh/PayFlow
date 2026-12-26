// src/modules/payment/acquirers/paystack/nonseamless/index.js

const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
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

// Paystack hosted-checkout (non-seamless) client — Kenya / Africa.
//
// Flow: POST /transaction/initialize (Bearer secret key) → redirect the
// customer to `authorization_url`; Paystack redirects back to our response
// URL (`callback_url`). statusCheck verifies via GET
// /transaction/verify/{reference}; refunds via POST /refund; webhooks are
// HMAC-SHA512 signed over the raw body (`x-paystack-signature` header).
//
// TODO(go-live) — built from PUBLIC Paystack docs, verify against the live
// merchant account:
//   - BASE_URL: `https://api.paystack.co` (no separate sandbox host — test vs
//     live is keyed by the secret key prefix sk_test_/sk_live_).
//   - Credential field name: SECRET_KEY (Bearer token).
//   - Amount is in MINOR units: KES * 100, integer. Currency default 'KES'.
//   - Transaction statuses: success | failed | abandoned | reversed |
//     ongoing | pending | processing | queued.
//   - Verify endpoint: GET /transaction/verify/{reference}.
//   - Webhook signature: `x-paystack-signature` = HMAC-SHA512(rawBody,
//     SECRET_KEY), hex.
//   - Refund amount: `convertRefundAmount` has no PAYSTACK entry → default
//     branch; Paystack expects the refund amount in MINOR units — verify.

const DEFAULT_BASE_URL = 'https://api.paystack.co';

// Paystack transaction statuses that are terminal failures.
const PAYSTACK_FAILURE_STATUSES = ['failed', 'abandoned', 'reversed'];

/**
 * Maps a Paystack native refund status to a PayFlow internal status code.
 * Paystack refund statuses (from docs): pending, completed, failed.
 * @param {string} nativeStatus - Paystack refund status
 * @param {boolean} isPartial - Whether total refunded < order amount
 */
function mapPaystackRefundStatus(nativeStatus, isPartial) {
	switch (String(nativeStatus || '').toLowerCase()) {
		case 'completed':
			return isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
		case 'pending':
		case 'processing':
			return 'REFUND_PENDING';
		case 'failed':
		case 'cancelled':
			return 'REFUND_FAILED';
		default:
			return nativeStatus;
	}
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Paystack transaction (verify payload or webhook `data`). Paystack codes are
 * proprietary (`gateway_response` text / status), not ISO 8583, so an explicit
 * message is always passed. 'abandoned' means the customer left the hosted
 * page (USER); 'failed'/'reversed' are acquirer-side declines. Step is '3DS'
 * when the failure text is authentication-related, otherwise the caller's
 * default step.
 * @param {object} txn - Paystack transaction object ({ status, gateway_response, message })
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPaystackFailure(txn = {}, defaultStep) {
	const status = String(txn.status || '').toLowerCase();
	const code = txn.gateway_response || txn.status || null;
	const acquirerText = txn.gateway_response || txn.message || null;
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp|pin/i.test(String(acquirerText || ''));
	let source;
	let message;
	if (status === 'abandoned') {
		source = FAILURE_SOURCES.USER;
		message = 'Payment abandoned by customer on Paystack page';
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = acquirerText || `Paystack payment failed (${status || 'FAILED'})`;
	}
	let step;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = defaultStep || FAILURE_STEPS.AUTHORIZATION;
	}
	return { source, code, message, step };
}

/**
 * Verifies a Paystack webhook signature: `x-paystack-signature` is the
 * HMAC-SHA512 hex digest of the raw request body keyed by the secret key.
 * Length-checked before timingSafeEqual (which throws on unequal lengths).
 * @param {string} rawBody - Raw request body as received
 * @param {string} signature - Value of the x-paystack-signature header
 * @param {string} secretKey - Paystack secret key
 * @returns {boolean}
 */
function verifyPaystackSignature(rawBody, signature, secretKey) {
	if (!secretKey || !signature) {
		return false;
	}
	const expected = crypto.createHmac('sha512', secretKey).update(String(rawBody)).digest('hex');
	const provided = String(signature);
	return expected.length === provided.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
}

class PaystackNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.paystack, Type.nonseamless);
	}

	/**
	 * Initialize a Paystack transaction and redirect the customer to the
	 * Paystack hosted checkout (`authorization_url`).
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!credential.SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Paystack credentials');
			return this._createErrorResponse('Paystack configuration error', {
				source: FAILURE_SOURCES.OUR_END,
				code: 'MISSING_CREDENTIALS',
				message: 'Missing required Paystack credentials',
				step: FAILURE_STEPS.CREATE_ORDER,
			});
		}

		try {
			const payload = {
				email: order.customer_email,
				amount: Math.round(Number(order.amount) * 100),
				reference: order.trans_id,
				currency: (order.curr_code || 'KES').toUpperCase(),
				callback_url: `${appUrl}/core/payment/response/${order._id}`,
			};

			const response = await axios.post(`${baseUrl}/transaction/initialize`, payload, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.paystack, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const data = resp.data || {};
			if (resp.status === true && data.authorization_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: data.reference || order.trans_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: data.authorization_url,
						form_fields: { reference: data.reference || order.trans_id, access_code: data.access_code || '' },
						method: 'GET',
					},
					acquirer_type: `${AcqName.paystack}_${Type.nonseamless}`,
				};
			}

			const message = resp.message || 'Paystack transaction initialization failed';
			const failureInput = {
				source: FAILURE_SOURCES.ACQUIRER,
				code: resp.code || 'INITIALIZE_FAILED',
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			await this._persistCreateOrderFailure(order, failureInput.code, message, { source: failureInput.source });
			return this._createErrorResponse('Payment processing error', failureInput);
		} catch (e) {
			const apiError = e.response?.data?.message || e.message || 'Paystack transaction creation failed';
			console.error('Error in createOrder paystack_nonseamless', apiError);
			let source;
			if (e.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			const code = e.response?.data?.code || String(e.response?.status || 'CREATE_ORDER_EXCEPTION');
			await this._persistCreateOrderFailure(order, code, apiError, { source });
			return this._createErrorResponse('Payment processing error', {
				source,
				code,
				message: apiError,
				step: FAILURE_STEPS.CREATE_ORDER,
			});
		}
	}

	/** Verify a transaction's status by reference. */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const reference = order.temp_order_id || order.trans_id;
			if (!reference) {
				return this._statusFailure('FAILED', 'No payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Paystack transaction reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/transaction/verify/${encodeURIComponent(reference)}`, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.paystack, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const txn = response.data?.data || {};
			if (txn.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: String(txn.id) });
			}

			const isSuccess = txn.status === 'success';
			// Failure fields only on terminal failure — pending/ongoing must not
			// emit failure_* (the generic layer clears failure_reason on success).
			let failureDetails = {};
			if (!isSuccess && PAYSTACK_FAILURE_STATUSES.includes(txn.status)) {
				failureDetails = toStatusFailureFields(classifyPaystackFailure(txn, FAILURE_STEPS.AUTHORIZATION));
			}

			const paymentStatusData = {
				status: true,
				status_code: txn.status,
				payment_ref: txn.reference || order.trans_id,
				payment_id: txn.id ? String(txn.id) : '',
				raw_response: txn,
				...failureDetails,
			};

			// 2) Always fetch the refund status too (optional — present only when
			//    Paystack has refunds for the order).
			const refundStatus = await this.fetchRefundStatus(reqId, order, credential);

			// 3) Compose the response — refund status wins when a refund exists.
			const data = {
				...paymentStatusData,
				payment_status: paymentStatusData,
			};
			if (refundStatus) {
				data.refund_status = refundStatus;
				data.status_code = refundStatus.status_code;
				data.payment_type = 'refund';
				data.message = refundStatus.message;
			}

			return {
				success: isSuccess,
				data,
			};
		} catch (error) {
			console.error('Paystack statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Paystack status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Fetch refund status for a Paystack order by querying all refund records
	 * and calling Paystack's GET /refund/{refund_id} for each one. Returns a
	 * normalized refund status object — or null when no refunds exist or the API
	 * fails (so statusCheck falls back to the payment status). status_code is
	 * the mapped PayFlow internal code via mapPaystackRefundStatus().
	 * @param {string} reqId
	 * @param {object} order       // must have trans_id
	 * @param {object} credential  // must have SECRET_KEY, BASE_URL
	 * @returns {Promise<object | null>}
	 */
	async fetchRefundStatus(reqId, order, credential) {
		//NOSONAR
		try {
			const refundRecords = await Refund.find({ trans_id: order.trans_id }).lean();
			if (!refundRecords || refundRecords.length === 0) {
				return null;
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			// For each refund record with an acq_refund_id, call Paystack's
			// GET /refund/{refund_id} to get its current status from Paystack.
			const results = await Promise.all(
				refundRecords
					.filter((r) => r.acq_refund_id)
					.map(async (refund) => {
						try {
							const resp = await axios.get(`${baseUrl}/refund/${refund.acq_refund_id}`, {
								headers: this._authHeaders(credential),
								metadata: {
									reqId,
									name: AcqName.paystack,
									type: Type.nonseamless,
									steps: Steps.fetchRefunds,
								},
							});
							const refundData = resp.data?.data || resp.data;
							if (!refundData || !refundData.id) {
								return null;
							}
							return refundData;
						} catch (err) {
							return null;
						}
					})
			);

			const psRefunds = results.filter(Boolean);
			if (psRefunds.length === 0) {
				return null;
			}

			// Use the latest refund's status as the aggregate status.
			const latest = psRefunds[psRefunds.length - 1];
			const nativeStatus = String(latest.status || '').toLowerCase();

			// Determine partial vs full refund. Paystack refund amounts come back
			// in MINOR units (amount), while order.amount is stored in MINOR units.
			const totalRefunded = psRefunds.reduce((sum, r) => sum + Number(r.amount || 0), 0);
			const isPartial = totalRefunded < Number(order.amount);
			const mappedStatus = mapPaystackRefundStatus(nativeStatus, isPartial);

			return {
				status_code: mappedStatus,
				payment_ref: String(latest.id ?? ''),
				payment_id: String(latest.id ?? ''),
				refund_id: String(latest.id ?? ''),
				payment_type: 'refund',
				message: latest.reason || `Paystack refund ${mappedStatus}`,
				// Complete Paystack refund status data for all refunds.
				raw_response: psRefunds,
			};
		} catch (error) {
			console.error('Error in Paystack refund status check:', error);
			return null;
		}
	}

	/** Refund a transaction (full or partial) by reference. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.paystack, Type.nonseamless);
			const payload = {
				transaction: order.temp_order_id || order.trans_id,
				amount: convertedAmount,
			};

			const response = await axios.post(`${baseUrl}/refund`, payload, {
				headers: this._authHeaders(credential),
				metadata: { reqId, order, name: AcqName.paystack, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: response.data?.data?.status,
				refundid: response.data?.data?.id,
				raw_response: response.data,
			};
		} catch (error) {
			console.error('Paystack refund error:', error.response?.data?.message || error.message);
			return {
				success: false,
				message: error.response?.data?.message || error.message,
				error_code: error.response?.status,
				raw_response: error.response?.data || { error: error.message },
			};
		}
	}

	/**
	 * Verifies a Paystack webhook (`x-paystack-signature` = HMAC-SHA512 of the
	 * raw body keyed by the secret key) and normalizes the event. The
	 * `charge.success` event marks the payment successful.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const signature = headers['x-paystack-signature'] || webhookData.signature || '';
			const verified = verifyPaystackSignature(rawBody, signature, credential?.SECRET_KEY);

			const event = body.event || '';
			const txn = body.data || {};
			const isSuccess = event === 'charge.success' || txn.status === 'success';

			let failureDetails = {};
			if (verified && !isSuccess && PAYSTACK_FAILURE_STATUSES.includes(txn.status)) {
				failureDetails = toStatusFailureFields(classifyPaystackFailure(txn, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: txn.status || event,
					payment_ref: txn.reference,
					payment_id: txn.id ? String(txn.id) : '',
					event_type: event,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Paystack webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/** Standard Paystack auth headers (secret key as bearer). */
	_authHeaders(credential) {
		return {
			Authorization: `Bearer ${credential.SECRET_KEY}`,
			'Content-Type': 'application/json',
		};
	}

	_createErrorResponse(errormsg, failureInput) {
		let failureFields = {};
		if (failureInput) {
			failureFields = toStatusFailureFields(failureInput);
		}
		return {
			success: false,
			message: errormsg,
			...failureFields,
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
						step: overrides.step || FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Paystack createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { PaystackNonSeamlessClient };
