const axios = require('axios');

const Order = require('../../../../../database/models/order.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');
const crypto = require('crypto');

// OTTO gateway results that indicate the customer cancelled on the hosted page.
const OTTO_USER_CANCEL_RESULTS = ['canceled', 'cancelled'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * OTTO gateway payload (createOrder error response or webhook data). OTTO
 * error codes (`error` / `error_code`, e.g. 4-digit switch codes or IPAY
 * codes) are proprietary — not ISO 8583 — so an explicit message is always
 * passed. Customer cancellation on the hosted page ('canceled') maps to USER;
 * 'DENIED BY RISK' maps to RISK. Step is '3DS' when the failure text is
 * authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} payload - OTTO response/webhook payload ({ result, state, error, error_code, error_text, message, gateway_response })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyOttoFailure(payload = {}) {
	const gatewayResponse = payload.gateway_response || {};
	const gatewayError = typeof gatewayResponse.error === 'object' && gatewayResponse.error !== null ? gatewayResponse.error : null;
	const result = String(payload.result || gatewayResponse.result || '').toLowerCase();
	const code =
		payload.error ||
		payload.error_code ||
		(gatewayError ? gatewayError.cause : gatewayResponse.error) ||
		gatewayResponse.response?.gatewayCode ||
		payload.result ||
		payload.state ||
		null;
	const acquirerText =
		payload.error_text ||
		payload.message ||
		payload.detail ||
		gatewayResponse.error_text ||
		(gatewayError ? gatewayError.explanation : null) ||
		null;
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat/i.test(acquirerText || '');
	let source = FAILURE_SOURCES.ACQUIRER;
	if (OTTO_USER_CANCEL_RESULTS.includes(result)) {
		source = FAILURE_SOURCES.USER;
	} else if (result === 'denied by risk') {
		source = FAILURE_SOURCES.RISK;
	}
	const fallbackMessage =
		source === FAILURE_SOURCES.USER
			? 'Payment cancelled by customer on Otto page'
			: `Otto payment failed (${code || 'FAILED'})`;
	return {
		source,
		code,
		message: acquirerText || fallbackMessage,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class OttoNonSeamlessClient extends IAcquirerClient {

	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const orderRequest = {
				amount: Number(order.amount),
				type: 'e_commerce',
				currency_code: order.curr_code.toUpperCase(),
				pg_codes: [credential.GATEWAY_CODE],
				customer_email: order.customer_email,
				full_name: order.customer_first_name + ' ' + order.customer_last_name,
				policy_no: order.trans_id,
				period: 'Taking',
				customer_phone: order.customer_mobile,
				webhook_url: 'https://secure.vernostpay.com/core/acquirer_webhook/otto',
				redirect_url: 'https://secure.vernostpay.com/core/payment/response/' + order._id,
			};

			const response = await axios.post(credential.URL, orderRequest, {
				headers: {
					Authorization: 'Api-Key ' + credential.AUTHORIZATION,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.otto, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data;
			if (resp.state === 'created' && resp.checkout_url) {
				// Extract session_id from URL
				const urlObj = new URL(resp.checkout_url);
				const session_id = urlObj.searchParams.get('session_id');
				await Order.updateOne({ _id: order._id }, { temp_order_id: session_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: resp.checkout_url,
						form_fields: { session_id },
						method: 'GET',
					},
					acquirer_type: AcqName.otto + '_' + Type.nonseamless,
				};
			} else {
				console.error('Otto createOrder failed response:', resp);
				// Acquirer responded but without a created state / checkout URL —
				// classify as an acquirer-side create-order failure (additive;
				// status flow unchanged).
				const failureInput = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: resp?.error || resp?.error_code || resp?.code || resp?.state || null,
					message: resp?.error_text || resp?.message || resp?.detail || 'Otto order creation failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				// Persist directly — some createOrder callers do not persist the flat
				// failure_* fields from the return object.
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...failureInput,
								raw: {
									state: resp?.state || null,
									error: resp?.error || resp?.error_code || null,
									error_text: resp?.error_text || resp?.message || resp?.detail || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist Otto createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					...toStatusFailureFields(failureInput),
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						errormsg: 'Otto order creation failed',
					},
				};
			}
		} catch (err) {
			console.error('Otto createOrder error:', err.response?.data);
			// Genuine acquirer error body (error / error_text / message / detail)
			// is an ACQUIRER failure; exceptions/network errors with no acquirer
			// error body are OUR_END.
			const errBody = err.response?.data;
			const hasAcquirerError = !!(
				errBody &&
				(errBody.error || errBody.error_code || errBody.error_text || errBody.message || errBody.detail)
			);
			const failureInput = {
				source: hasAcquirerError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code:
					(hasAcquirerError && (errBody.error || errBody.error_code || errBody.code)) ||
					String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message:
					(hasAcquirerError && (errBody.error_text || errBody.message || errBody.detail)) ||
					err.message ||
					'Otto order creation error',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist directly — some createOrder callers do not persist the flat
			// failure_* fields from the return object.
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: hasAcquirerError
								? {
										error: errBody.error || errBody.error_code || null,
										error_text: errBody.error_text || errBody.message || errBody.detail || null,
									}
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Otto createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				...toStatusFailureFields(failureInput),
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					errormsg: err.message || 'Otto order creation error',
				},
			};
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const status = order.status === 'CAPTURED' ? 'success' : order.status === 'FAIL' ? 'failed' : 'pending'; //NOSONAR
			// Acquirer-wise failure classification: Otto statusCheck is local (no
			// acquirer call) — the failure detail arrives via the Otto webhook. On
			// terminal failure re-emit the already-classified failure_reason from
			// the order (so the generic layer's write is idempotent), falling back
			// to a generic ACQUIRER failure. Success/pending never emit failure_*
			// fields, so the generic clear-on-success keeps working.
			let failureDetails = {};
			if (status === 'failed') {
				failureDetails = toStatusFailureFields(
					order.failure_reason && order.failure_reason.source
						? {
								source: order.failure_reason.source,
								code: order.failure_reason.code,
								message: order.failure_reason.message,
								action: order.failure_reason.action,
								step: order.failure_reason.step,
							}
						: {
								source: FAILURE_SOURCES.ACQUIRER,
								code: null,
								message: 'Otto payment failed',
								step: FAILURE_STEPS.PAYMENT_RESPONSE,
							}
				);
			}
			return {
				success: true,
				data: {
					status_code: status,
					payment_ref: order._id,
					payment_id: order.acquirer_transaction_id,
					...failureDetails,
				},
			};
		} catch (err) {
			return { success: false, message: err.message };
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const auth = 'Basic ' + Buffer.from('merchant.' + credential.MID + ':' + credential.PASSWORD).toString('base64');
			// Use cryptographically secure random number generator for transaction ID
			const randomSuffix = crypto.randomInt(1000, 10000);
			const url =
				credential.URL +
				'api/rest/version/66/merchant/' +
				credential.MID +
				'/order/' +
				order.trans_id +
				'/transaction/' +
				order.trans_id +
				randomSuffix;

			const refundRequest = {
				apiOperation: 'REFUND',
				transaction: {
					amount: refundAmount / 100,
					currency: order.curr_code.toUpperCase(),
				},
			};

			const response = await axios.put(url, refundRequest, {
				headers: {
					Authorization: auth,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.otto, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const refund_result = response.data;
			if (refund_result.order) {
				return {
					success: true,
					status_code: refund_result.result,
					payment_ref: refund_result.transaction.receipt,
					payment_id: order.trans_id,
					raw_response: refund_result,
				};
			} else {
				return { success: false, message: refund_result };
			}
		} catch (err) {
			console.error('Otto refund error:', err);
			return { success: false, message: err.message };
		}
	}

	async webhook(webhookData) {
		try {
			const acq_flag = webhookData;
			let status_code = '';
			if (acq_flag.result === 'success') status_code = 'CAPTURED';
			else if (acq_flag.result === 'failed') status_code = 'FAIL';
			else status_code = 'PENDING';

			if (!acq_flag.session_id) {
				throw new Error('Missing session_id in webhook data');
			}
			// Acquirer-wise failure classification for failed payments only
			// (additive — status mapping above is unchanged).
			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: acq_flag.reference_number || '',
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyOttoFailure(acq_flag);
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					step: failureInput.step === FAILURE_STEPS.THREE_DS ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.WEBHOOK,
					raw: {
						result: acq_flag.result || null,
						error: acq_flag.error || acq_flag.error_code || null,
						error_text: acq_flag.error_text || acq_flag.message || null,
					},
				});
			}
			const order = await Order.findOneAndUpdate({ temp_order_id: acq_flag.session_id }, webhookUpdate, { new: true });

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: acq_flag.reference_number || '',
				req_body: webhookData,
				acqName: AcqName.otto + '_' + Type.nonseamless,
			};
		} catch (err) {
			console.error('Otto webhook error:', err);
			return { status: false, message: err.message, raw_response: webhookData };
		}
	}

	async processTransaction(order, merchantInfo, credential) {
		return this.createOrder('', order, merchantInfo, credential);
	}
}

module.exports = { OttoNonSeamlessClient };
