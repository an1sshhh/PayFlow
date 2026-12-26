const crypto = require('crypto');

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

// Airtel Money (Airtel Africa OpenAPI) non-seamless mobile-money client.
//
// Flow: authenticate (client_id + client_secret → OAuth2 Bearer token) →
// collection request (USSD push) sent to the customer's msisdn → the customer
// approves the payment prompt on their phone. There is NO redirect to an
// acquirer-hosted page: createOrder renders the local 'airtel_push' waiting
// view and the final state arrives via statusCheck polling / Airtel callback.
// Mobile money — no card, so seamless mode is not applicable.
//
// TODO(go-live): confirm BASE_URL (sandbox `https://openapiuat.airtel.africa`,
// prod `https://openapi.airtel.africa`), credential key names
// (CLIENT_ID / CLIENT_SECRET, optional CALLBACK_HASH_KEY; disbursement PIN
// encryption is out of scope for collection), the `X-Country` / `X-Currency`
// header values per operating market, transaction status codes
// (TS/TF/TA/TIP), msisdn format (local, no country code), amount as INTEGER
// currency units, and the callback hash scheme against the merchant's Airtel
// Africa account.

const DEFAULT_BASE_URL = 'https://openapiuat.airtel.africa';
const DEFAULT_COUNTRY = 'KE';
const DEFAULT_CURRENCY = 'KES';

// Airtel Africa transaction status codes.
const AIRTEL_SUCCESS_STATUS = 'TS';
const AIRTEL_FAILURE_STATUS = 'TF';

/**
 * Classifies a failed Airtel Money transaction payload (status response or
 * callback). Airtel reports the terminal state under
 * `data.transaction.status` (or `status_code` on callbacks) with detail in
 * `status.result_code` / `status.message`. A customer refusing/cancelling the
 * USSD prompt maps to USER; everything else that Airtel declined maps to
 * ACQUIRER.
 * @param {object} payload - Airtel response body ({ data: { transaction }, status }) or callback ({ transaction })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAirtelmoneyFailure(payload = {}) {
	const status = payload.status || {};
	const transaction = (payload.data && payload.data.transaction) || payload.transaction || {};
	const code =
		status.result_code || status.response_code || transaction.status || transaction.status_code || status.code || null;
	const message =
		transaction.message || status.message || `Airtel Money payment failed (${code || AIRTEL_FAILURE_STATUS})`;
	const mentionsCustomer = /user|subscriber|customer/i.test(message);
	const mentionsDecline = /declin|denied|cancel|reject|refus/i.test(message);
	let source = FAILURE_SOURCES.ACQUIRER;
	if (mentionsCustomer && mentionsDecline) {
		source = FAILURE_SOURCES.USER;
	}
	return {
		source,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class AirtelmoneyNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.airtelmoney, Type.nonseamless);
	}

	/**
	 * Authenticates with Airtel Money and returns an OAuth2 Bearer token.
	 */
	async generateToken(reqId, order, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const response = await axios.post(
			`${baseUrl}/auth/oauth2/token`,
			{
				client_id: credential.CLIENT_ID,
				client_secret: credential.CLIENT_SECRET,
				grant_type: 'client_credentials',
			},
			{
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.airtelmoney, type: Type.nonseamless, steps: Steps.generateToken },
			}
		);
		return response.data?.access_token;
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { CLIENT_ID, CLIENT_SECRET } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const country = credential.COUNTRY || DEFAULT_COUNTRY;
		const currency = (order.curr_code || credential.CURRENCY || DEFAULT_CURRENCY).toUpperCase();

		if (!CLIENT_ID || !CLIENT_SECRET) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Airtel Money credentials');
			return this._createErrorResponse('Airtel Money configuration error');
		}

		try {
			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'Airtel Money authentication failed');
				return this._createErrorResponse('Payment processing error');
			}

			// Airtel Money amounts are INTEGER currency units (no minor units).
			const payload = {
				reference: order.trans_id,
				subscriber: {
					country,
					currency,
					msisdn: order.customer_mobile,
				},
				transaction: {
					amount: Math.round(Number(order.amount)),
					country,
					currency,
					id: order.trans_id,
				},
			};

			const response = await axios.post(`${baseUrl}/merchant/v1/payments/`, payload, {
				headers: {
					Authorization: `Bearer ${token}`,
					'X-Country': country,
					'X-Currency': currency,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.airtelmoney, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			if (resp.status?.success && resp.data?.transaction) {
				// USSD push sent to the customer — no redirect. Render the local
				// waiting view; the result arrives via statusCheck poll / callback.
				await Order.updateOne({ _id: order._id }, { temp_order_id: order.trans_id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'airtel_push',
						action_url: `${appUrl}/core/payment/response/${order._id}`,
						form_fields: {
							message: 'Approve the payment prompt on your phone',
							reference: order.trans_id,
						},
					},
					acquirer_type: `${AcqName.airtelmoney}_${Type.nonseamless}`,
				};
			}

			const failedCode = resp.status?.result_code || resp.status?.response_code || resp.status?.code || 'PUSH_FAILED';
			const failedMessage = resp.status?.message || 'Airtel Money collection request failed';
			await this._persistCreateOrderFailure(order, failedCode, failedMessage, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.status?.message || errBody?.message || e.message || 'Airtel Money collection failed';
			console.error('Error in createOrder airtelmoney_nonseamless', apiError);
			let source = FAILURE_SOURCES.OUR_END;
			if (e.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			const failedCode =
				errBody?.status?.result_code || errBody?.status?.code || errBody?.error || 'CREATE_ORDER_EXCEPTION';
			await this._persistCreateOrderFailure(order, failedCode, apiError, { source });
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const country = credential.COUNTRY || DEFAULT_COUNTRY;
			const currency = (order.curr_code || credential.CURRENCY || DEFAULT_CURRENCY).toUpperCase();

			const token = await this.generateToken(reqId, order, credential);
			const response = await axios.get(`${baseUrl}/standard/v1/payments/${order.trans_id}`, {
				headers: {
					Authorization: `Bearer ${token}`,
					'X-Country': country,
					'X-Currency': currency,
				},
				metadata: { reqId, order, name: AcqName.airtelmoney, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const body = response.data || {};
			const transaction = body.data?.transaction || {};
			if (transaction.airtel_money_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: transaction.airtel_money_id });
			}

			// 'TS' = success, 'TF' = failed; 'TIP' (in progress) / 'TA' (ambiguous)
			// stay pending — no failure fields so the generic layer does not
			// misclassify a payment the customer has not yet approved.
			const isSuccess = transaction.status === AIRTEL_SUCCESS_STATUS;
			const isFailure = transaction.status === AIRTEL_FAILURE_STATUS;
			let failureDetails = {};
			if (isFailure) {
				failureDetails = toStatusFailureFields(classifyAirtelmoneyFailure(body));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: transaction.status || 'PENDING',
					payment_ref: transaction.id || order.trans_id,
					payment_id: transaction.airtel_money_id || '',
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Airtel Money statusCheck error:', error.message);
			let source = FAILURE_SOURCES.OUR_END;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Airtel Money status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Best-effort full refund. The Airtel Money refund API takes only the
	 * `airtel_money_id` — full refunds, no partial amount, so
	 * `convertRefundAmount` is not applicable here.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const country = credential.COUNTRY || DEFAULT_COUNTRY;
			const currency = (order.curr_code || credential.CURRENCY || DEFAULT_CURRENCY).toUpperCase();
			const airtelMoneyId = order.acquirer_transaction_id;
			if (!airtelMoneyId) {
				return { success: false, message: 'No Airtel Money transaction id available for refund' };
			}

			const token = await this.generateToken(reqId, order, credential);
			const response = await axios.post(
				`${baseUrl}/standard/v1/payments/refund`,
				{ transaction: { airtel_money_id: airtelMoneyId } },
				{
					headers: {
						Authorization: `Bearer ${token}`,
						'X-Country': country,
						'X-Currency': currency,
						'Content-Type': 'application/json',
					},
					metadata: { reqId, order, name: AcqName.airtelmoney, type: Type.nonseamless, steps: Steps.refundOrder },
				}
			);

			const body = response.data || {};
			if (body.status?.success) {
				return {
					success: true,
					status_code: body.data?.transaction?.status || body.status?.code || 'SUCCESS',
					payment_ref: order.trans_id,
					payment_id: body.data?.transaction?.airtel_money_id || airtelMoneyId,
					raw_response: body,
				};
			}
			return { success: false, message: body.status?.message || 'Airtel Money refund failed', raw_response: body };
		} catch (error) {
			console.error('Airtel Money refund error:', error.message);
			return { success: false, message: error.message };
		}
	}

	/**
	 * Handles the Airtel Money transaction callback. Airtel POSTs
	 * `{ transaction: { id, message, status_code, airtel_money_id } }`,
	 * optionally signed with a hash over the raw body when callback signing is
	 * enabled (verified against `credential.CALLBACK_HASH_KEY`).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { CALLBACK_HASH_KEY } = credential || {};
			const { headers = {}, rawBody = '' } = webhookData || {};
			const body = webhookData?.body || webhookData || {};
			const transaction = body.transaction || {};
			const signature = body.hash || headers['x-auth-signature'] || '';

			// Hash verification is optional — only enforced when the merchant has
			// callback signing enabled and a key is configured.
			let verified = true;
			if (CALLBACK_HASH_KEY && signature) {
				const expected = crypto.createHmac('sha256', CALLBACK_HASH_KEY).update(rawBody).digest('base64');
				verified =
					expected.length === String(signature).length &&
					crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
			}

			const status = transaction.status_code || transaction.status || '';
			const isSuccess = status === AIRTEL_SUCCESS_STATUS;
			let failureDetails = {};
			if (verified && status === AIRTEL_FAILURE_STATUS) {
				failureDetails = toStatusFailureFields(classifyAirtelmoneyFailure(body));
			}

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: status,
					payment_ref: transaction.id || '',
					payment_id: transaction.airtel_money_id || '',
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Airtel Money webhook error:', error.message);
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
			console.error('Failed to persist Airtel Money createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { AirtelmoneyNonSeamlessClient };
