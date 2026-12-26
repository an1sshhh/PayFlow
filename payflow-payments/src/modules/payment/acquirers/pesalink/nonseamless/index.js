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

// PesaLink non-seamless client — instant bank-to-bank transfers (Kenya, IPSL).
//
// *** TODO(go-live) — CRITICAL: PesaLink (IPSL) has NO standalone public
// merchant acquirer API. Merchants access the rail via member banks /
// host-to-host integrations. This client is a SPECULATIVE, best-effort GENERIC
// bank-host collection scaffold; a real integration requires a member-bank
// partner and THEIR host API + credentials, and will likely need a FULL REWORK
// per partner bank (endpoints, auth, payload, callbacks are all bank-specific). ***
//
// Assumed (ALL UNVERIFIED — confirm against the partner bank's host API):
// - Credentials: BASE_URL (bank host base URL — NO default; absent = fail
//   closed), API_KEY (Bearer token), COLLECTING_ACCOUNT (merchant's collecting
//   bank account). All three are required before any acquirer call is made.
// - Endpoints: POST `${BASE_URL}/pesalink/collections` to initiate a
//   collection, GET `${BASE_URL}/pesalink/collections/{reference}` for status.
// - Statuses: SUCCESS/COMPLETED = paid, FAILED = failed, CANCELLED = customer
//   declined in their bank app, PENDING = awaiting authorisation.
// - Amount: decimal string in KES with 2dp.
//
// Flow: createOrder initiates the collection. If the bank host returns a
// `redirect_url` (hosted authorisation page) the customer is REDIRECTed;
// otherwise the customer authorises the transfer in their own bank app and the
// frontend shows the `bank_transfer` waiting view, polling
// `${appUrl}/core/payment/response/:orderId` until the bank callback lands on
// `/core/acquirer_webhook/pesalink`. Seamless mode is not applicable (bank
// rail — no card, no raw PAN). Refunds are not supported (a payout/credit
// transfer on the bank host would be a separate product).

// Bank-host statuses that mean the transfer completed.
const PESALINK_SUCCESS_STATUSES = ['SUCCESS', 'COMPLETED'];
// Statuses that mean the transfer is still awaiting customer authorisation.
const PESALINK_PENDING_STATUSES = ['PENDING', 'PROCESSING', 'INITIATED'];
// Codes/statuses that indicate a problem on our side (config/auth/validation),
// not a bank decline.
const PESALINK_OUR_END_PATTERN = /UNAUTHOR|AUTH|VALIDATION|INVALID|MISSING|CONFIG/i;

/**
 * Classifies a failed PesaLink bank-host payload (status response, error body
 * or callback) into the shared failure shape. Statuses/codes are UNVERIFIED
 * (no public merchant API) — CANCELLED maps to USER (customer declined the
 * transfer in their bank app), auth/validation/config codes map to OUR_END,
 * everything else is an ACQUIRER-side failure.
 * @param {object} payload - Bank-host payload ({ status, state, error_code, code, error_message, message, description })
 * @param {string} [step] - Pipeline step for failure_reason.step
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPesalinkFailure(payload = {}, step = FAILURE_STEPS.AUTHORIZATION) {
	const status = String(payload.status || payload.state || '').toUpperCase();
	const rawCode = payload.error_code || payload.code || payload.status || payload.state || null;
	const code = rawCode != null ? String(rawCode) : null;
	const acquirerText = payload.error_message || payload.message || payload.description || null;
	let source;
	let fallbackMessage;
	if (status.includes('CANCEL')) {
		source = FAILURE_SOURCES.USER;
		fallbackMessage = 'Transfer cancelled by customer in their bank app';
	} else if (code && PESALINK_OUR_END_PATTERN.test(code)) {
		source = FAILURE_SOURCES.OUR_END;
		fallbackMessage = `PesaLink request rejected (${code})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		fallbackMessage = `PesaLink transfer failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message: acquirerText || fallbackMessage,
		step,
	};
}

class PesalinkNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.pesalink, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { BASE_URL, API_KEY, COLLECTING_ACCOUNT } = credential;

		// Fail closed — the bank host base URL is partner-specific with NO
		// sensible default, and no acquirer call is made without full config.
		if (!BASE_URL || !API_KEY || !COLLECTING_ACCOUNT) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required PesaLink credentials');
			return this._createErrorResponse('PesaLink configuration error');
		}

		try {
			const payload = {
				reference: order.trans_id,
				// Amount is a decimal string in KES (2dp) — UNVERIFIED assumption.
				amount: Number(order.amount).toFixed(2),
				currency: 'KES',
				payer: {
					name: `${order.customer_first_name} ${order.customer_last_name}`,
					phone: order.customer_mobile,
				},
				collecting_account: COLLECTING_ACCOUNT,
				callback_url: `${appUrl}/core/acquirer_webhook/pesalink`,
				narration: order.desc || order.trans_id,
			};

			const response = await axios.post(`${BASE_URL}/pesalink/collections`, payload, {
				headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.pesalink, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const collectionRef = resp.reference || resp.transaction_id;

			if (resp.redirect_url) {
				// Bank host offers a hosted authorisation page — redirect.
				if (collectionRef) {
					await Order.updateOne({ _id: order._id }, { temp_order_id: collectionRef });
				}
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: resp.redirect_url,
						form_fields: { reference: collectionRef || order.trans_id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.pesalink}_${Type.nonseamless}`,
				};
			}

			if (collectionRef) {
				// No hosted page — the customer authorises the transfer in their own
				// bank app; the frontend shows the waiting view and polls the payment
				// response endpoint until the bank callback lands.
				await Order.updateOne({ _id: order._id }, { temp_order_id: collectionRef });
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'bank_transfer',
						action_url: `${appUrl}/core/payment/response/${order._id}`,
						form_fields: {
							message: 'Authorise the PesaLink transfer in your bank app',
							reference: collectionRef,
							collecting_account: COLLECTING_ACCOUNT,
						},
						method: 'GET',
					},
					acquirer_type: `${AcqName.pesalink}_${Type.nonseamless}`,
				};
			}

			// Bank host responded without a collection reference or redirect URL.
			const failure = classifyPesalinkFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			await this._persistCreateOrderFailure(order, failure.code || 'CREATE_ORDER_FAILED', failure.message, {
				source: failure.source,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.error_message || errBody?.message || e.message || 'PesaLink collection creation failed';
			console.error('Error in createOrder pesalink_nonseamless', apiError);
			let source;
			if (e.response) {
				source = classifyPesalinkFailure(errBody || {}, FAILURE_STEPS.CREATE_ORDER).source;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			await this._persistCreateOrderFailure(
				order,
				errBody?.error_code || errBody?.code || 'CREATE_ORDER_EXCEPTION',
				apiError,
				{
					source,
				}
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const { BASE_URL, API_KEY } = credential;
			if (!BASE_URL || !API_KEY) {
				return this._statusFailure('FAILED', 'PesaLink configuration error', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required PesaLink credentials',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const collectionRef = order.temp_order_id;
			if (!collectionRef) {
				return this._statusFailure('FAILED', 'No PesaLink collection reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No PesaLink collection reference on order',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${BASE_URL}/pesalink/collections/${collectionRef}`, {
				headers: { Authorization: `Bearer ${API_KEY}` },
				metadata: { reqId, order, name: AcqName.pesalink, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const result = response.data || {};
			const status = String(result.status || result.state || '').toUpperCase();
			const isSuccess = PESALINK_SUCCESS_STATUSES.includes(status);
			const isPending = PESALINK_PENDING_STATUSES.includes(status) || status === '';
			let failureDetails = {};
			if (!isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(classifyPesalinkFailure(result, FAILURE_STEPS.PAYMENT_RESPONSE));
			}

			return {
				success: isSuccess,
				data: {
					status_code: status || 'PENDING',
					payment_ref: order.trans_id,
					payment_id: result.transaction_id || result.reference || order.acquirer_transaction_id || '',
					raw_response: result,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('PesaLink statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: error.response?.data?.error_code || error.response?.data?.code || 'STATUS_CHECK_EXCEPTION',
				message:
					error.response?.data?.error_message ||
					error.response?.data?.message ||
					error.message ||
					'PesaLink status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * PesaLink is a credit-transfer rail — there is no refund API on the
	 * assumed bank-host collection interface. A refund would be a separate
	 * outbound credit transfer (payout) product on the partner bank's host.
	 */
	async refund(reqId, order, credential, refundAmount) {
		return {
			success: false,
			message:
				'REFUND_NOT_SUPPORTED — PesaLink collections have no refund API; refunds require a separate outbound credit transfer via the partner bank',
		};
	}

	/**
	 * Handles the bank-host collection callback. Payload shape is UNVERIFIED
	 * (partner-bank specific); orders are matched by `temp_order_id` = the
	 * collection reference saved at createOrder. Callback authenticity
	 * verification (signature/IP allow-list) must be confirmed with the partner
	 * bank and enforced at the edge.
	 */
	async webhook(webhookData) {
		try {
			const callback = webhookData || {};
			const collectionRef = callback.reference || callback.transaction_id;
			if (!collectionRef) {
				throw new Error('Missing collection reference in webhook data');
			}

			const status = String(callback.status || callback.state || '').toUpperCase();
			let status_code;
			if (PESALINK_SUCCESS_STATUSES.includes(status)) {
				status_code = 'CAPTURED';
			} else if (status === 'FAILED' || status.includes('CANCEL')) {
				status_code = 'FAIL';
			} else {
				status_code = 'PENDING';
			}

			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: callback.transaction_id || collectionRef || '',
				callbackdata: webhookData,
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyPesalinkFailure(callback, FAILURE_STEPS.WEBHOOK);
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						status: callback.status || callback.state || null,
						error_code: callback.error_code || callback.code || null,
						error_message: callback.error_message || callback.message || null,
						reference: collectionRef,
					},
				});
			}

			const order = await Order.findOneAndUpdate({ temp_order_id: collectionRef }, webhookUpdate, { new: true });

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || '',
				pay_id: callback.transaction_id || collectionRef || '',
				req_body: webhookData,
				acqName: `${AcqName.pesalink}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('PesaLink webhook error:', err.message);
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
			console.error('Failed to persist PesaLink createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PesalinkNonSeamlessClient };
