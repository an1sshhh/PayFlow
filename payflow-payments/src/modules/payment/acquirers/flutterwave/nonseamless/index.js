// src/modules/payment/acquirers/flutterwave/nonseamless/index.js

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

// Flutterwave hosted-checkout (Standard) non-seamless client.
//
// Flow: create a Standard payment (`POST /payments`, Bearer secret key) ->
// redirect the customer to the returned `data.link` (Flutterwave hosted page)
// -> Flutterwave redirects back to our response URL with `status`, `tx_ref`
// and `transaction_id` -> statusCheck verifies the transaction server-side.
// Webhooks carry a `verif-hash` header that must equal the merchant's
// configured secret hash.
//
// TODO(go-live): built from Flutterwave v3 PUBLIC docs — verify against the
// live merchant account before enabling:
//   - BASE_URL: `https://api.flutterwave.com/v3` (no sandbox host; test vs
//     live is switched by the key pair).
//   - Credential names: SECRET_KEY (Bearer), SECRET_HASH (webhook verif-hash).
//   - `amount` units: MAJOR units assumed (e.g. 499.00), sent verbatim.
//   - Redirect params: `status` / `tx_ref` / `transaction_id` on redirect_url.
//   - Verify endpoints: GET /transactions/{id}/verify and
//     GET /transactions/verify_by_reference?tx_ref=... ; data.status is
//     'successful' | 'failed' | 'pending'.
//   - Refund: POST /transactions/{id}/refund with { amount } (MAJOR units) —
//     confirm the id is the numeric Flutterwave transaction id.
//   - Webhook verification: `verif-hash` header equals SECRET_HASH verbatim
//     (not an HMAC of the body).

const DEFAULT_BASE_URL = 'https://api.flutterwave.com/v3';
const DEFAULT_CURRENCY = 'KES';

// Flutterwave transaction statuses (data.status on verify / webhook payloads).
const FLW_SUCCESS_STATUSES = ['successful'];
const FLW_FAILURE_STATUSES = ['failed', 'cancelled', 'canceled', 'aborted'];

/**
 * Maps a Flutterwave native refund status to a PayFlow internal status code.
 * Flutterwave refund statuses (from docs): COMPLETED, PENDING, PROCESSING,
 * FAILED — the API surfaces them lower-cased (e.g. 'completed').
 * @param {string} nativeStatus - Flutterwave refund status
 * @param {boolean} isPartial - Whether total refunded < order amount
 */
function mapFlutterwaveRefundStatus(nativeStatus, isPartial) {
	switch (String(nativeStatus || '').toUpperCase()) {
		case 'COMPLETED':
			return isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
		case 'PENDING':
		case 'PROCESSING':
			return 'REFUND_PENDING';
		case 'FAILED':
			return 'REFUND_FAILED';
		default:
			return nativeStatus;
	}
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Flutterwave transaction payload (verify `data`, webhook `data`, or an API
 * error body). Flutterwave codes (`processor_response`,
 * `charge_response_code`, error `code`) are proprietary — not ISO 8583 — so an
 * explicit message is always passed. Customer cancellation/abandonment maps
 * to USER; API validation/auth errors (top-level status 'error') map to
 * OUR_END; genuine declines map to ACQUIRER. Step is '3DS' when the failure
 * text is authentication-related, otherwise `defaultStep`.
 * @param {object} payload - Flutterwave transaction data or error body
 * @param {string} defaultStep - Step to record when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyFlutterwaveFailure(payload = {}, defaultStep) {
	const status = String(payload.status || '').toLowerCase();
	const code = payload.charge_response_code || payload.code || payload.processor_response || payload.status || null;
	const message = payload.processor_response || payload.message || payload.narration || 'Flutterwave payment failed';
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(String(message));
	let source;
	if (['cancelled', 'canceled', 'aborted', 'abandoned'].includes(status)) {
		source = FAILURE_SOURCES.USER;
	} else if (status === 'error') {
		// Top-level API error body (validation / auth) rather than a decline.
		source = FAILURE_SOURCES.OUR_END;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
	}
	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = defaultStep || FAILURE_STEPS.AUTHORIZATION;
	}
	let finalMessage = message;
	if (source === FAILURE_SOURCES.USER) {
		finalMessage = 'Payment cancelled by customer on Flutterwave page';
	}
	return { source, code, message: finalMessage, step };
}

/**
 * Compares the webhook `verif-hash` header against the configured secret hash
 * (length-checked timingSafeEqual — timingSafeEqual throws on unequal lengths).
 * @param {string} signature - Value of the `verif-hash` header
 * @param {string} secretHash - Merchant's configured Flutterwave secret hash
 * @returns {boolean}
 */
function verifyFlutterwaveHash(signature, secretHash) {
	if (!signature || !secretHash) {
		return false;
	}
	const expected = Buffer.from(String(secretHash));
	const provided = Buffer.from(String(signature));
	return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
}

class FlutterwaveNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.flutterwave, Type.nonseamless);
	}

	/**
	 * Creates a Flutterwave Standard payment and redirects the customer to the
	 * hosted checkout link.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Flutterwave credentials');
			return this._createErrorResponse('Flutterwave configuration error');
		}

		try {
			const payload = {
				tx_ref: order.trans_id,
				amount: Number(order.amount),
				currency: (order.curr_code || DEFAULT_CURRENCY).toUpperCase(),
				redirect_url: `${appUrl}/core/payment/response/${order._id}`,
				customer: {
					email: order.customer_email,
					phonenumber: order.customer_mobile,
					name: `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim(),
				},
				customizations: {
					title: order.ord_title || order.desc || order.trans_id,
				},
			};

			const response = await axios.post(`${baseUrl}/payments`, payload, {
				headers: { Authorization: `Bearer ${SECRET_KEY}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.flutterwave, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			if (resp.status === 'success' && resp.data?.link) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: order.trans_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: resp.data.link,
						form_fields: { tx_ref: order.trans_id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.flutterwave}_${Type.nonseamless}`,
				};
			}

			const message = resp.message || 'Flutterwave payment creation failed';
			await this._persistCreateOrderFailure(order, resp.code || 'CREATE_PAYMENT_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const apiError = e.response?.data?.message || e.message || 'Flutterwave transaction creation failed';
			console.error('Error in createOrder flutterwave_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, e.response?.data?.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Verifies the transaction server-side — by Flutterwave transaction id when
	 * the redirect delivered one, otherwise by tx_ref.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const transactionId = order.callbackdata?.transaction_id || order.acquirer_transaction_id;
			const txRef = order.temp_order_id || order.trans_id;
			if (!transactionId && !txRef) {
				return this._statusFailure('FAILED', 'No payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Flutterwave transaction reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			let url;
			if (transactionId) {
				url = `${baseUrl}/transactions/${transactionId}/verify`;
			} else {
				url = `${baseUrl}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`;
			}

			const response = await axios.get(url, {
				headers: { Authorization: `Bearer ${credential.SECRET_KEY}` },
				metadata: { reqId, order, name: AcqName.flutterwave, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const txn = response.data?.data || {};
			if (txn.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: String(txn.id) });
			}

			const status = String(txn.status || '').toLowerCase();
			const isSuccess = FLW_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (FLW_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyFlutterwaveFailure(txn, FAILURE_STEPS.AUTHORIZATION));
			}

			const paymentStatusData = {
				status: true,
				status_code: txn.status,
				payment_ref: txn.tx_ref || order.trans_id,
				payment_id: txn.id ? String(txn.id) : '',
				raw_response: response.data,
				...failureDetails,
			};

			// 2) Always fetch the refund status too (optional — present only when
			//    Flutterwave has refunds for the order).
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
			console.error('Flutterwave statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Flutterwave status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Fetch refund status for an order by querying all refund records from the
	 * refund model and calling Flutterwave's GET /refunds/{id} for each one.
	 * Returns a normalized refund status object — or null when no refunds exist
	 * or the API fails (so statusCheck falls back to the payment status).
	 * status_code is the mapped PayFlow internal code via mapFlutterwaveRefundStatus().
	 */
	async fetchRefundStatus(reqId, order, credential) {
		try {
			const refundRecords = await Refund.find({ trans_id: order.trans_id }).lean();
			if (!refundRecords || refundRecords.length === 0) {
				return null;
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			// For each refund record with an acq_refund_id, call Flutterwave's
			// GET /refunds/{id} to get its current status from Flutterwave.
			const results = await Promise.all(
				refundRecords
					.filter((r) => r.acq_refund_id)
					.map(async (refund) => {
						try {
							const resp = await axios.get(`${baseUrl}/refunds/${refund.acq_refund_id}`, {
								headers: { Authorization: `Bearer ${credential.SECRET_KEY}` },
								metadata: {
									reqId,
									name: AcqName.flutterwave,
									type: Type.nonseamless,
									steps: Steps.fetchRefunds,
								},
							});
							// GET /refunds/{id} returns the refund object directly (no
							// { status, message, data } envelope). A refund object is
							// identified by an `id` — skip error bodies ({ status:'error' })
							// and defensively unwrap a documented success envelope if present.
							const body = resp.data || {};
							const refundData = body.data && typeof body.data === 'object' && body.data.id != null ? body.data : body;
							if (!refundData || refundData.id == null || refundData.status === 'error') {
								return null;
							}
							return refundData;
						} catch (err) {
							return null;
						}
					})
			);

			const flwRefunds = results.filter(Boolean);
			if (flwRefunds.length === 0) {
				return null;
			}

			// Use the latest refund's status as the aggregate status.
			const latest = flwRefunds[flwRefunds.length - 1];
			const nativeStatus = String(latest.status || '').toUpperCase();

			// Determine partial vs full refund. Flutterwave refund amounts come back
			// in MAJOR units (amount_refunded), while order.amount is stored in
			// MINOR units — compare in the same (major) units.
			const totalRefunded = flwRefunds.reduce((sum, r) => sum + Number(r.amount_refunded || r.amount || 0), 0);
			const isPartial = totalRefunded < Number(order.amount) / 100;
			const mappedStatus = mapFlutterwaveRefundStatus(nativeStatus, isPartial);

			return {
				status_code: mappedStatus,
				payment_ref: String(latest.id ?? ''),
				payment_id: String(latest.id ?? ''),
				refund_id: String(latest.id ?? ''),
				payment_type: 'refund',
				message: latest.comment || `Flutterwave refund ${mappedStatus}`,
				// Complete Flutterwave refund status data for all refunds.
				raw_response: flwRefunds,
			};
		} catch (error) {
			console.error('Error in Flutterwave refund status check:', error);
			return null;
		}
	}

	/** Refunds a captured transaction (full or partial) by transaction id. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const transactionId = order.acquirer_transaction_id || order.temp_order_id;
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.flutterwave, Type.nonseamless);

			const response = await axios.post(
				`${baseUrl}/transactions/${transactionId}/refund`,
				{ amount: convertedAmount },
				{
					headers: { Authorization: `Bearer ${credential.SECRET_KEY}`, 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.flutterwave, type: Type.nonseamless, steps: Steps.refundOrder },
				}
			);

			return {
				success: true,
				status_code: response.data?.data?.status || response.data?.status,
				refundid: response.data?.data?.id ? String(response.data.data.id) : '',
				raw_response: response.data,
			};
		} catch (error) {
			console.error('Error in refund flutterwave_nonseamless', error.response?.data);
			console.error('Flutterwave refund error:', error.response?.data?.message || error.message);
			return {
				success: false,
				message: error.response?.data?.data || error.response?.data?.message || error.message,
				error_code: error.response?.status,
				raw_response: error.response?.data || { error: error.message },
			};
		}
	}

	/**
	 * Verifies a Flutterwave webhook: the `verif-hash` header must equal the
	 * merchant's configured secret hash (SECRET_HASH).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { headers = {}, body = {} } = webhookData || {};
			const signature = headers['verif-hash'] || webhookData.signature || '';
			const verified = verifyFlutterwaveHash(signature, credential?.SECRET_HASH);

			const txn = body.data || body;
			const status = String(txn.status || '').toLowerCase();
			const isSuccess = FLW_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (verified && FLW_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyFlutterwaveFailure(txn, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: txn.status,
					payment_ref: txn.tx_ref,
					payment_id: txn.id ? String(txn.id) : '',
					event_type: body.event,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Flutterwave webhook error:', error.message);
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
			console.error('Failed to persist Flutterwave createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { FlutterwaveNonSeamlessClient };
