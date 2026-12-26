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

// PayPo BNPL (Poland) non-seamless client (hosted redirect page).
//
// Flow (two-step): 1) authenticate (OAuth2 client_credentials → Bearer
// access_token), 2) create a transaction (POST /api/v1/transactions) →
// redirect the customer to `redirectUrl`. PayPo returns the customer to our
// response URL and pushes a webhook; statusCheck reads the transaction
// (GET /api/v1/transactions/{id}) and treats ACCEPTED / SETTLED / PAID as paid.
// PayPo is BNPL — there is NO raw card entry, so no seamless variant exists.
//
// TODO(go-live) — built from limited public PayPo docs; EVERYTHING below is
// unverified and must be confirmed against the live merchant account before
// enabling:
// - BASE_URL: sandbox `https://sandbox.paypo.pl`, prod `https://api.paypo.pl`
//   (credential.BASE_URL). DEFAULT_BASE_URL is the sandbox host.
// - Auth: POST `${base}/api/v1/oauth/token` with client_credentials
//   (credential.CLIENT_ID / credential.CLIENT_SECRET) → { access_token }, then
//   `Authorization: Bearer ${token}`. Modelled PayPal-style (Basic auth header
//   + form body) so CLIENT_SECRET stays in the (masked) Authorization header
//   and is never logged; confirm whether PayPo instead expects the credentials
//   in the JSON body. Never log CLIENT_SECRET or the access token.
// - Amounts are MINOR units (grosze, PLN x 100). `currency` is fixed to 'PLN'.
//   Confirm minor-unit vs decimal and the exact transaction payload shape
//   (order.items / customer) per the live PayPo spec.
// - statusCheck success vocab (ACCEPTED / SETTLED / PAID) and decline vocab
//   (REJECTED / CANCELLED) are guesses — confirm the real status enum.
// - Refunds: POST `${base}/api/v1/transactions/{id}/refund` { amount }.
//   PAYPO_NSL is NOT registered in convertRefundAmount, so the refund amount
//   falls through to the raw-cents (minor-unit) default — verify at go-live.
// - Webhook: PayPo posts transaction notifications with no verified signature —
//   status must be re-confirmed via statusCheck before fulfilment.

const DEFAULT_BASE_URL = 'https://sandbox.paypo.pl';

// PayPo transaction statuses that count as paid.
const PAYPO_SUCCESS_STATUSES = ['ACCEPTED', 'SETTLED', 'PAID'];
// Statuses/markers that mean the customer abandoned/cancelled on the PayPo page.
const PAYPO_USER_CANCEL_STATUSES = ['CANCELLED', 'BACK'];
// Return-URL markers set on the PayPo return/cancel URLs.
const PAYPO_CANCEL_RETURN_MARKERS = ['CANCEL', 'BACK'];
// PayPo error codes that indicate a bad request from our side.
const PAYPO_VALIDATION_ERROR_CODES = ['VALIDATION_ERROR', 'BAD_REQUEST', 'INVALID_REQUEST', 'MISSING_FIELD'];

/**
 * Classifies a non-success PayPo payload (transaction object, error body, or
 * webhook notification). Cancellation/back on the hosted page maps to USER,
 * PayPo validation error codes map to OUR_END, everything else (REJECTED and
 * other declines) is an ACQUIRER failure. BNPL has no 3DS step, so the step is
 * AUTHORIZATION.
 * @param {object} payload - PayPo response/webhook payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPaypoFailure(payload = {}) {
	const status = String(payload.status || payload.event || '').toUpperCase();
	const errorCode = payload.error_code || payload.code || null;
	const errorMessage = Array.isArray(payload.errors)
		? payload.errors.map((err) => err.message || err).join('; ')
		: payload.message || null;
	const code = errorCode || payload.status || payload.event || null;
	let source;
	let message;
	if (PAYPO_USER_CANCEL_STATUSES.includes(status)) {
		source = FAILURE_SOURCES.USER;
		message = 'Payment cancelled by customer on PayPo page';
	} else if (PAYPO_VALIDATION_ERROR_CODES.includes(String(errorCode || '').toUpperCase())) {
		source = FAILURE_SOURCES.OUR_END;
		message = errorMessage || `PayPo request validation failed (${errorCode})`;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = errorMessage || `PayPo payment failed (${code || 'FAILED'})`;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class PaypoNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.paypo, Type.nonseamless);
	}

	/**
	 * Authenticates with PayPo (OAuth2 client_credentials) and returns a Bearer
	 * access token. PayPal-style: CLIENT_ID/CLIENT_SECRET go in a Basic auth
	 * header (masked in logs) with a form-encoded grant_type body.
	 */
	async generateToken(reqId, order, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const basic = Buffer.from(`${credential.CLIENT_ID}:${credential.CLIENT_SECRET}`).toString('base64');
		const response = await axios.post(`${baseUrl}/api/v1/oauth/token`, 'grant_type=client_credentials', {
			headers: {
				Authorization: `Basic ${basic}`,
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			metadata: { reqId, order, name: AcqName.paypo, type: Type.nonseamless, steps: Steps.generateToken },
		});
		return response.data?.access_token;
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { CLIENT_ID, CLIENT_SECRET } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!CLIENT_ID || !CLIENT_SECRET) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required PayPo credentials');
			return this._createErrorResponse('PayPo configuration error');
		}

		try {
			// 1) Authenticate for a Bearer token.
			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'PayPo authentication failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._createErrorResponse('Payment processing error');
			}

			// 2) Create the PayPo transaction (amount in minor units, PLN).
			const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
			const transactionResponse = await axios.post(
				`${baseUrl}/api/v1/transactions`,
				this._buildTransactionPayload(order, credential, responseUrl),
				{
					headers: this._authHeaders(token),
					metadata: { reqId, order, name: AcqName.paypo, type: Type.nonseamless, steps: Steps.createOrder },
				}
			);

			const transaction = transactionResponse.data || {};
			if (transaction.id && transaction.redirectUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: transaction.id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: transaction.redirectUrl,
						form_fields: { transaction_id: transaction.id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.paypo}_${Type.nonseamless}`,
				};
			}

			await this._persistCreateOrderFailure(order, 'TRANSACTION_FAILED', 'PayPo transaction creation failed', {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const errorMessages = Array.isArray(errBody.errors)
				? errBody.errors.map((err) => err.message || err).join('; ')
				: null;
			const apiError = errorMessages || errBody.message || e.message || 'PayPo order creation failed';
			console.error('Error in createOrder paypo_nonseamless', apiError);
			let source;
			if (!e.response) {
				source = FAILURE_SOURCES.OUR_END;
			} else if (e.response.status >= 400 && e.response.status < 500) {
				source = FAILURE_SOURCES.OUR_END;
			} else {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(
				order,
				errBody.error_code || errBody.code || 'CREATE_ORDER_EXCEPTION',
				apiError,
				{ source }
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const callback = order.callbackdata || {};

			// 1) Customer abandoned on the PayPo page — no acquirer call needed.
			if (PAYPO_CANCEL_RETURN_MARKERS.includes(String(callback.paypo_status || '').toUpperCase())) {
				return this._statusFailure('CANCELLED', 'Payment cancelled by customer on PayPo page', order, {
					source: FAILURE_SOURCES.USER,
					code: String(callback.paypo_status).toUpperCase(),
					message: 'Payment cancelled by customer on PayPo page',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			// 2) Resolve the PayPo transaction id (persisted, or returned on the
			// response/webhook) and read its status.
			const transactionId =
				order.acquirer_transaction_id || callback.transactionId || callback.id || order.temp_order_id;
			if (!transactionId) {
				return this._statusFailure('FAILED', 'No PayPo transaction reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No PayPo transaction reference received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const token = await this.generateToken(reqId, order, credential);
			const response = await axios.get(`${baseUrl}/api/v1/transactions/${transactionId}`, {
				headers: this._authHeaders(token),
				metadata: { reqId, order, name: AcqName.paypo, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const transaction = response.data || {};
			const status = String(transaction.status || '').toUpperCase();
			const isSuccess = PAYPO_SUCCESS_STATUSES.includes(status);
			if (isSuccess) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: transactionId });
			}
			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyPaypoFailure(transaction));
			}
			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: transaction.status || status,
					payment_ref: transaction.externalId || order.trans_id,
					payment_id: transaction.id || transactionId,
					raw_response: transaction,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('PayPo statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'PayPo status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const transactionId = order.acquirer_transaction_id;
			if (!transactionId) {
				throw new Error('Unable to resolve PayPo transaction id for refund');
			}

			const token = await this.generateToken(reqId, order, credential);
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.paypo, Type.nonseamless);
			const response = await axios.post(
				`${baseUrl}/api/v1/transactions/${transactionId}/refund`,
				{ amount: convertedAmount, description: `Refund for ${order.trans_id}` },
				{
					headers: this._authHeaders(token),
					metadata: { reqId, order, name: AcqName.paypo, type: Type.nonseamless, steps: Steps.refundOrder },
				}
			);

			const refund = response.data || {};
			return {
				success: true,
				status_code: refund.status || 'REFUNDED',
				payment_ref: refund.id || order.trans_id,
				payment_id: transactionId,
				raw_response: refund,
			};
		} catch (err) {
			console.error('PayPo refund error:', err.response?.data || err.message);
			const errBody = err.response?.data || {};
			const errorMessages = Array.isArray(errBody.errors) ? errBody.errors.map((e) => e.message || e).join('; ') : null;
			return {
				success: false,
				message: errorMessages || errBody.message || err.message,
				error_code: errBody.error_code || errBody.code || err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Handles PayPo transaction push notifications. PayPo pushes carry no
	 * verified signature — the caller must confirm via statusCheck before
	 * fulfilment (TODO(go-live): confirm the signature scheme).
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const { body = {}, query = {} } = webhookData || {};
			const payload = body.transaction || body;
			const paymentId = payload.id || body.id || query.id || '';
			const status = String(payload.status || body.status || query.status || '').toUpperCase();
			const isSuccess = PAYPO_SUCCESS_STATUSES.includes(status);

			let failureDetails = {};
			if (!isSuccess && status) {
				const failureInput = classifyPaypoFailure(payload);
				failureInput.step = FAILURE_STEPS.WEBHOOK;
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: isSuccess,
				data: {
					status_code: status,
					payment_ref: payload.externalId || '',
					payment_id: paymentId,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('PayPo webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_authHeaders(token) {
		return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
	}

	/**
	 * Builds the PayPo transaction create payload. Amount is minor units (grosze)
	 * and currency is fixed to PLN.
	 */
	_buildTransactionPayload(order, credential, responseUrl) {
		const amountMinor = Math.round(Number(order.amount) * 100);
		const billing = order.billing_details || {};
		const [firstName, ...rest] = String(billing.name || '')
			.trim()
			.split(/\s+/);
		return {
			amount: amountMinor,
			currency: 'PLN',
			externalId: order.trans_id,
			order: {
				items: [
					{
						name: order.ord_title || order.desc || order.trans_id,
						quantity: 1,
						unitPrice: amountMinor,
						totalAmount: amountMinor,
					},
				],
			},
			customer: {
				email: billing.email || '',
				firstName: firstName || '',
				lastName: rest.join(' '),
			},
			returnUrl: `${responseUrl}?paypo_status=return`,
			notifyUrl: `${responseUrl}?paypo_status=notify`,
		};
	}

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
			console.error('Failed to persist PayPo createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PaypoNonSeamlessClient };
