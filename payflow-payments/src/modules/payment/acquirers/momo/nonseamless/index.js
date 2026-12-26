const crypto = require('crypto');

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

// MoMo wallet (Vietnam) non-seamless client — hosted-wallet redirect/QR flow
// (v2 gateway "captureWallet"). SL is not applicable: MoMo is a wallet, no card
// data ever touches the PayFlow host page.
//
// Flow: createOrder POSTs a signed JSON request to `/v2/gateway/api/create` and
// redirects the customer to the returned `payUrl` (web) — MoMo also returns a
// `deeplink` for its app. MoMo redirects back to our response URL and fires an
// IPN (webhook) with an HMAC-SHA256 `signature` over the returned fields in
// alphabetical order, keyed by the private SECRET_KEY. statusCheck POSTs a
// signed query to `/v2/gateway/api/query`. `resultCode === 0` means success.
//
// TODO(go-live): verify against the merchant's MoMo onboarding pack before
// enabling live traffic —
// - BASE_URL: sandbox `https://test-payment.momo.vn`, prod
//   `https://payment.momo.vn` (default below is prod).
// - Credential names: PARTNER_CODE / ACCESS_KEY / SECRET_KEY.
// - Signature raw strings (CRITICAL — exact alphabetical `key=value&...`
//   concatenation, HMAC-SHA256 hex keyed by SECRET_KEY):
//   create: accessKey, amount, extraData, ipnUrl, orderId, orderInfo,
//           partnerCode, redirectUrl, requestId, requestType
//   query:  accessKey, orderId, partnerCode, requestId
//   refund: accessKey, amount, description, orderId, partnerCode, requestId,
//           transId
//   IPN:    accessKey, amount, extraData, message, orderId, orderInfo,
//           orderType, partnerCode, payType, requestId, responseTime,
//           resultCode, transId
// - Amount is an integer in VND (no minor units — NO ×100).
// - requestType 'captureWallet' (confirm vs 'payWithMethod' for newer
//   integrations).
// - resultCode table: 0 = success; 1006 = user declined/cancelled on wallet;
//   pending-style codes (e.g. 1000 waiting for user, 7000/7002 processing,
//   9000 authorized) are currently treated as non-success failures by
//   statusCheck — confirm desired pending handling at go-live.

const DEFAULT_BASE_URL = 'https://payment.momo.vn';

// MoMo resultCodes that mean the customer declined/cancelled on the wallet.
const MOMO_USER_DECLINE_CODES = ['1006'];

/**
 * Builds the partial failure input for a failed MoMo response/IPN payload.
 * `resultCode` 0 is success (never passed here); 1006 (customer declined the
 * payment confirmation on the wallet) maps to USER; everything else maps to
 * ACQUIRER with MoMo's own `resultCode`/`message` carried through.
 * @param {object} payload - MoMo response/IPN payload ({ resultCode, message })
 * @param {string} [step] - Pipeline step override (defaults to AUTHORIZATION)
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyMomoFailure(payload = {}, step = FAILURE_STEPS.AUTHORIZATION) {
	const code = payload.resultCode != null ? String(payload.resultCode) : null;
	const isUserDecline = code != null && MOMO_USER_DECLINE_CODES.includes(code);
	const source = isUserDecline ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER;
	let message = payload.message;
	if (!message) {
		message = isUserDecline
			? 'Payment declined by customer on MoMo wallet'
			: `MoMo payment failed (${code || 'FAILED'})`;
	}
	return { source, code, message, step };
}

class MomoNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.momo, Type.nonseamless);
	}

	/**
	 * Creates a MoMo captureWallet payment and redirects the customer to the
	 * hosted `payUrl`.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { PARTNER_CODE, ACCESS_KEY, SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!PARTNER_CODE || !ACCESS_KEY || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required MoMo credentials');
			return this._createErrorResponse('MoMo configuration error');
		}

		// MoMo amounts are integer VND — no minor-unit conversion (NO ×100).
		const amount = Number(order.amount);
		const orderId = order.trans_id;
		const requestId = order.trans_id;
		const orderInfo = order.desc || order.ord_title || order.trans_id;
		const redirectUrl = `${appUrl}/core/payment/response/${order._id}`;
		const ipnUrl = `${appUrl}/core/acquirer_webhook/momo`;
		const requestType = 'captureWallet';
		const extraData = '';

		// Raw signature string — fields in exact alphabetical order (CRITICAL).
		const rawSignature =
			`accessKey=${ACCESS_KEY}&amount=${amount}&extraData=${extraData}` +
			`&ipnUrl=${ipnUrl}&orderId=${orderId}&orderInfo=${orderInfo}` +
			`&partnerCode=${PARTNER_CODE}&redirectUrl=${redirectUrl}` +
			`&requestId=${requestId}&requestType=${requestType}`;
		const signature = this._hmac(rawSignature, SECRET_KEY);

		const payload = {
			partnerCode: PARTNER_CODE,
			requestId,
			amount,
			orderId,
			orderInfo,
			redirectUrl,
			ipnUrl,
			requestType,
			extraData,
			lang: 'vi',
			signature,
		};

		try {
			const response = await axios.post(`${baseUrl}/v2/gateway/api/create`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.momo, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			if (Number(resp.resultCode) === 0 && resp.payUrl) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: orderId });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: resp.payUrl,
						form_fields: { orderId },
						method: 'GET',
					},
					acquirer_type: `${AcqName.momo}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but did not create a payable request.
			const failureInput = classifyMomoFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			await this._persistCreateOrderFailure(order, failureInput.code || 'CREATE_ORDER_FAILED', failureInput.message, {
				source: failureInput.source,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.message || e.message || 'MoMo transaction creation failed';
			console.error('Error in createOrder momo_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, errBody?.resultCode ?? 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Queries the final transaction status via the signed `/v2/gateway/api/query`
	 * endpoint. `resultCode === 0` is success.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { PARTNER_CODE, ACCESS_KEY, SECRET_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const orderId = order.temp_order_id || order.trans_id;
			const requestId = order.trans_id;

			if (!PARTNER_CODE || !ACCESS_KEY || !SECRET_KEY) {
				return this._statusFailure('FAILED', 'MoMo configuration error', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required MoMo credentials',
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			// Raw signature string — fields in exact alphabetical order (CRITICAL).
			const rawSignature = `accessKey=${ACCESS_KEY}&orderId=${orderId}&partnerCode=${PARTNER_CODE}&requestId=${requestId}`;
			const payload = {
				partnerCode: PARTNER_CODE,
				requestId,
				orderId,
				lang: 'vi',
				signature: this._hmac(rawSignature, SECRET_KEY),
			};

			const response = await axios.post(`${baseUrl}/v2/gateway/api/query`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.momo, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			const isSuccess = Number(resp.resultCode) === 0;

			if (resp.transId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: String(resp.transId) });
			}

			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyMomoFailure(resp, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: resp.resultCode,
					payment_ref: resp.orderId || orderId,
					payment_id: resp.transId ? String(resp.transId) : '',
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('MoMo statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'MoMo status check failed',
				step: FAILURE_STEPS.STATUS_CHECK,
			});
		}
	}

	/**
	 * Refunds via the signed `/v2/gateway/api/refund` endpoint. Requires the
	 * original MoMo `transId` (stored as `acquirer_transaction_id`) and a fresh
	 * orderId/requestId pair for the refund transaction.
	 * TODO(go-live): confirm partial-refund support and the refund signature
	 * field order against the merchant's MoMo onboarding pack.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { PARTNER_CODE, ACCESS_KEY, SECRET_KEY } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const transId = order.acquirer_transaction_id;

			if (!PARTNER_CODE || !ACCESS_KEY || !SECRET_KEY) {
				return { success: false, status_code: 'REFUND_CONFIG_ERROR', message: 'Missing required MoMo credentials' };
			}
			if (!transId) {
				return {
					success: false,
					status_code: 'REFUND_NO_PAYMENT_ID',
					message: 'Missing MoMo transId for refund',
				};
			}

			// MoMo amounts are integer VND — convertRefundAmount passes MOMO_NSL
			// through unchanged; round to guard against float artefacts.
			const amount = Math.round(convertRefundAmount(refundAmount, AcqName.momo, Type.nonseamless));
			const randomSuffix = crypto.randomInt(1000, 10000);
			const orderId = `${order.trans_id}-RF-${randomSuffix}`;
			const requestId = orderId;
			const description = `Refund for order ${order.trans_id}`;

			// Raw signature string — fields in exact alphabetical order (CRITICAL).
			const rawSignature =
				`accessKey=${ACCESS_KEY}&amount=${amount}&description=${description}` +
				`&orderId=${orderId}&partnerCode=${PARTNER_CODE}&requestId=${requestId}&transId=${transId}`;
			const payload = {
				partnerCode: PARTNER_CODE,
				orderId,
				requestId,
				amount,
				transId,
				lang: 'vi',
				description,
				signature: this._hmac(rawSignature, SECRET_KEY),
			};

			const response = await axios.post(`${baseUrl}/v2/gateway/api/refund`, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.momo, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const refunded = Number(resp.resultCode) === 0;
			return {
				success: refunded,
				status_code: refunded ? 'REFUND_INITIATED' : 'REFUND_FAILED',
				message: refunded ? 'Refund initiated' : resp.message || 'MoMo refund failed',
				payment_ref: orderId,
				payment_id: resp.transId ? String(resp.transId) : '',
				raw_response: resp,
			};
		} catch (error) {
			console.error('MoMo refund error:', error.message);
			return { success: false, status_code: 'REFUND_EXCEPTION', message: error.message };
		}
	}

	/**
	 * Verifies a MoMo IPN. The `signature` is an HMAC-SHA256 over the returned
	 * fields in alphabetical order (accessKey from the credential, remaining
	 * fields from the IPN body), keyed by the SECRET_KEY. A signature mismatch is
	 * classified as OUR_END (misconfigured keys or a forged call — never trust
	 * the payload); a verified `resultCode !== 0` is classified acquirer-wise.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { ACCESS_KEY, SECRET_KEY } = credential;
			const data = webhookData || {};
			if (!ACCESS_KEY || !SECRET_KEY) {
				return { success: false, message: 'Missing MoMo credentials for webhook verification' };
			}

			const receivedSignature = data.signature ? String(data.signature) : '';
			const computedSignature = this._computeIpnSignature(data, ACCESS_KEY, SECRET_KEY);
			// timingSafeEqual throws on length mismatch, so length-check first.
			const verified =
				receivedSignature.length === computedSignature.length &&
				crypto.timingSafeEqual(Buffer.from(receivedSignature), Buffer.from(computedSignature));

			if (!verified) {
				return {
					success: false,
					verified: false,
					message: 'MoMo IPN signature verification failed',
					data: {
						status_code: 'SIGNATURE_MISMATCH',
						payment_ref: data.orderId || '',
						raw_response: data,
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'SIGNATURE_MISMATCH',
							message: 'MoMo IPN signature verification failed',
							step: FAILURE_STEPS.WEBHOOK,
						}),
					},
				};
			}

			const isSuccess = Number(data.resultCode) === 0;
			let failureDetails = {};
			if (!isSuccess) {
				failureDetails = toStatusFailureFields(classifyMomoFailure(data, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: true,
				verified: true,
				data: {
					status_code: data.resultCode,
					payment_ref: data.orderId,
					payment_id: data.transId ? String(data.transId) : '',
					raw_response: data,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('MoMo webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_hmac(rawSignature, secretKey) {
		return crypto.createHmac('sha256', secretKey).update(rawSignature).digest('hex');
	}

	/**
	 * Builds the IPN raw-signature string from the documented field list in
	 * alphabetical order (missing fields participate as empty strings, matching
	 * MoMo's own concatenation) and returns the HMAC-SHA256 hex digest.
	 */
	_computeIpnSignature(data, accessKey, secretKey) {
		const field = (key) => (data[key] != null ? data[key] : '');
		const rawSignature =
			`accessKey=${accessKey}&amount=${field('amount')}&extraData=${field('extraData')}` +
			`&message=${field('message')}&orderId=${field('orderId')}&orderInfo=${field('orderInfo')}` +
			`&orderType=${field('orderType')}&partnerCode=${field('partnerCode')}&payType=${field('payType')}` +
			`&requestId=${field('requestId')}&responseTime=${field('responseTime')}` +
			`&resultCode=${field('resultCode')}&transId=${field('transId')}`;
		return this._hmac(rawSignature, secretKey);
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
			console.error('Failed to persist MoMo createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { MomoNonSeamlessClient };
