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

// Rapyd hosted-checkout non-seamless client.
//
// Flow: create a Rapyd Checkout page (POST /v1/checkout) → redirect the
// customer to `redirect_url`. Rapyd redirects back to our response URL;
// statusCheck reads the checkout + payment status (GET /v1/checkout/{id}).
// Every Rapyd request is HMAC-SHA256 signed; webhooks carry the signature in a
// `signature` header signed over `url_path + salt + timestamp + access_key +
// secret_key + body`.
//
// TODO(go-live): confirm against the merchant's Rapyd account —
//  - BASE_URL: prod `https://api.rapyd.net`, sandbox `https://sandboxapi.rapyd.net`.
//  - credential key names: ACCESS_KEY / SECRET_KEY (secret must never be logged).
//  - exact signature encoding: base64( hex( HMAC_SHA256(to_sign, SECRET_KEY) ) ),
//    to_sign = method + url_path + salt + timestamp + access_key + secret_key + body.
//  - checkout status endpoint `/v1/checkout/{id}` vs a separate payment endpoint.
//  - payment status codes: CLO=paid, ACT=pending, CAN=cancelled, EXP=expired,
//    ERR/REJ=declined, and the `payment.paid` boolean.
//  - webhook signature header name (`signature`) and the exact url_path used
//    (WEBHOOK_PATH default `/core/acquirer_webhook/rapyd`).
//  - money units: amount sent in MAJOR units (assumed).
//  - COUNTRY source: credential.COUNTRY else order billing country (ISO-2).

const DEFAULT_BASE_URL = 'https://sandboxapi.rapyd.net';
const REFUNDS_PATH = '/v1/refunds';
const WEBHOOK_PATH = '/core/acquirer_webhook/rapyd';

// Rapyd payment status codes.
const RAPYD_SUCCESS_STATUS = 'CLO';
const RAPYD_USER_STATUSES = ['CAN', 'EXP'];

/**
 * Classifies a non-success Rapyd payment. Customer cancellation ('CAN') and
 * expiry ('EXP') are USER; declines ('ERR'/'REJ') are ACQUIRER, using the
 * proprietary `failure_code` / `failure_message` when present. Step is 3DS when
 * the message is authentication-related, otherwise AUTHORIZATION.
 * @param {object} payment - Rapyd payment object ({ status, paid, failure_code, failure_message })
 * @param {object} [checkout] - Rapyd checkout object (fallback for status)
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyRapydFailure(payment = {}, checkout = {}) {
	const status = payment.status || checkout.status || null;
	const code = payment.failure_code || status || null;
	const message = payment.failure_message || payment.failure_message_detail || null;
	const isUser = RAPYD_USER_STATUSES.includes(status);
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(message || '');
	let resolvedMessage;
	if (isUser) {
		resolvedMessage = status === 'CAN' ? 'Payment cancelled by customer' : 'Payment expired before completion';
	} else {
		resolvedMessage = message || `Payment failed at Rapyd (${status || 'FAILED'})`;
	}
	return {
		source: isUser ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: resolvedMessage,
		step: is3ds ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class RapydNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.rapyd, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { ACCESS_KEY, SECRET_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!ACCESS_KEY || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Rapyd credentials');
			return this._createErrorResponse('Rapyd configuration error');
		}

		try {
			const returnUrl = `${appUrl}/core/payment/response/${order._id}`;
			const payload = {
				amount: Number(order.amount),
				currency: (order.curr_code || '').toUpperCase(),
				country: credential.COUNTRY || order.billing_details?.address?.country,
				merchant_reference_id: order.trans_id,
				complete_checkout_url: returnUrl,
				cancel_checkout_url: returnUrl,
			};

			const path = '/v1/checkout';
			const bodyString = JSON.stringify(payload);
			const headers = this._headers('post', path, bodyString, credential);

			const response = await axios.post(`${baseUrl}${path}`, bodyString, {
				headers,
				metadata: { reqId, order, name: AcqName.rapyd, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const checkout = response.data?.data || {};
			if (checkout.id && checkout.redirect_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: checkout.id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: checkout.redirect_url,
						form_fields: { checkout_id: checkout.id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.rapyd}_${Type.nonseamless}`,
				};
			}

			const errStatus = response.data?.status || {};
			const message = errStatus.message || 'Rapyd checkout creation failed';
			await this._persistCreateOrderFailure(order, errStatus.error_code || 'CREATE_CHECKOUT_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errStatus = e.response?.data?.status;
			const apiError = errStatus?.message || e.message || 'Rapyd transaction creation failed';
			console.error('Error in createOrder rapyd_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, errStatus?.error_code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: errStatus ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const checkoutId = order.callbackdata?.checkout_id || order.temp_order_id;
			if (!checkoutId) {
				return this._statusFailure('FAILED', 'No checkout reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Rapyd checkout id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const path = `/v1/checkout/${checkoutId}`;
			const headers = this._headers('get', path, '', credential);
			const response = await axios.get(`${baseUrl}${path}`, {
				headers,
				metadata: { reqId, order, name: AcqName.rapyd, type: Type.nonseamless, steps: Steps.statusCheck },
			});
			const checkout = response.data?.data || {};
			const payment = checkout.payment || {};
			if (payment.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: payment.id });
			}

			const paymentStatus = payment.status || checkout.status || '';
			const isSuccess = paymentStatus === RAPYD_SUCCESS_STATUS && payment.paid === true;
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyRapydFailure(payment, checkout));
			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: paymentStatus,
					payment_ref: checkout.merchant_reference_id || order.trans_id,
					payment_id: payment.id || checkout.id || '',
					raw_response: checkout,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Rapyd statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Rapyd status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}



	/**
	 * Verifies a Rapyd webhook: HMAC-SHA256 over
	 * `url_path + salt + timestamp + access_key + secret_key + rawBody`, encoded
	 * as base64(hex(...)) and compared against the `signature` header.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { ACCESS_KEY, SECRET_KEY } = credential;
			const { headers = {}, rawBody = '', body = {} } = webhookData || {};
			const urlPath = credential.WEBHOOK_PATH || WEBHOOK_PATH;
			const salt = headers.salt || '';
			const timestamp = headers.timestamp || '';
			const signature = headers.signature || '';

			let verified = false;
			if (ACCESS_KEY && SECRET_KEY && signature) {
				const toSign = `${urlPath}${salt}${timestamp}${ACCESS_KEY}${SECRET_KEY}${rawBody}`;
				const hex = crypto.createHmac('sha256', SECRET_KEY).update(toSign).digest('hex');
				const expected = Buffer.from(hex).toString('base64');
				const expectedBuf = Buffer.from(expected);
				const signatureBuf = Buffer.from(String(signature));
				verified = expectedBuf.length === signatureBuf.length && crypto.timingSafeEqual(expectedBuf, signatureBuf);
			}

			const data = body.data || {};
			const isPaid = data.status === RAPYD_SUCCESS_STATUS && data.paid === true;

			return {
				success: verified && isPaid,
				verified,
				data: {
					status_code: data.status,
					payment_ref: data.merchant_reference_id,
					payment_id: data.id,
					raw_response: body,
					...(verified && !isPaid ? toStatusFailureFields(classifyRapydFailure(data)) : {}),
				},
			};
		} catch (error) {
			console.error('Rapyd webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.rapyd, Type.nonseamless);
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const paymentId = order.acquirer_transaction_id;

			if (!paymentId) {
				return {
					success: false,
					message: 'Unable to resolve Rapyd payment id for refund',
					error_code: 'MISSING_PAYMENT_ID',
					status_code: 'REFUND_FAILED',
				};
			}

			const payload = {
				payment: paymentId,
				amount: convertedAmount,
			};
			const bodyString = JSON.stringify(payload);
			const headers = this._headers('post', REFUNDS_PATH, bodyString, credential);

			const response = await axios.post(`${baseUrl}${REFUNDS_PATH}`, bodyString, {
				headers,
				metadata: { reqId, order, name: AcqName.rapyd, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const refundData = response.data?.data || {};
			// Map Rapyd refund status codes to PayFlow standard codes
			// Rapyd status: COM=completed/success, REJ=rejected, PENDING=pending, CLO=closed
			let mappedStatus = 'REFUND_PENDING';
			if (refundData.status === 'COM' || refundData.status === 'Completed') {
				mappedStatus = 'REFUNDED';
			} else if (refundData.status === 'REJ' || refundData.status === 'FAILED') {
				mappedStatus = 'REFUND_FAILED';
			}

			return {
				success: true,
				status_code: mappedStatus,
				refundid: refundData.id,
				payment_ref: refundData.id || order.trans_id,
				payment_id: order.trans_id,
				message: `Refund ${mappedStatus}`,
				raw_response: refundData,
			};
		} catch (err) {
			console.error('RapydNonSeamlessClient refund error:', err.response?.data?.status?.message || err.message);
			const acquirerDown = err.isAxiosError && !err.response;
			const errorMessage = err.response?.data?.status?.message || err.message || 'Rapyd refund failed';
			const errorCode = err.response?.data?.status?.error_code || err.response?.status || 'REFUND_FAILED';

			return {
				success: false,
				message: errorMessage,
				error_code: errorCode,
				status_code: 'REFUND_FAILED',
				acquirer_down: acquirerDown,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Builds the HMAC-SHA256 signature for a Rapyd request.
	 * to_sign = method + url_path + salt + timestamp + access_key + secret_key + body,
	 * signed with SECRET_KEY, hex-digested, then base64-encoded.
	 */
	_signature(method, path, bodyString, salt, timestamp, credential) {
		const toSign =
			method.toLowerCase() +
			path +
			salt +
			timestamp +
			credential.ACCESS_KEY +
			credential.SECRET_KEY +
			(bodyString || '');
		const hex = crypto.createHmac('sha256', credential.SECRET_KEY).update(toSign).digest('hex');
		return Buffer.from(hex).toString('base64');
	}

	/**
	 * Assembles the signed Rapyd request headers (access_key, salt, timestamp,
	 * signature, Content-Type). salt is 8 random bytes hex; timestamp is unix seconds.
	 */
	_headers(method, path, bodyString, credential) {
		const salt = crypto.randomBytes(8).toString('hex');
		const timestamp = Math.floor(Date.now() / 1000).toString();
		const signature = this._signature(method, path, bodyString, salt, timestamp, credential);
		return {
			access_key: credential.ACCESS_KEY,
			salt,
			timestamp,
			signature,
			'Content-Type': 'application/json',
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
			console.error('Failed to persist Rapyd createOrder failure_reason to DB:', _dbErr);
		}
	}
}


module.exports = { RapydNonSeamlessClient };
