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

// NganLuong (Vietnam) hosted-checkout non-seamless client.
//
// Flow: createOrder POSTs a form-urlencoded `SetExpressCheckout` request to the
// NganLuong checkout v3.1 endpoint and redirects the customer to the returned
// `checkout_url`; the checkout `token` is saved as `temp_order_id`. The final
// status is confirmed via `GetTransactionDetail` (statusCheck), which is also
// how IPN/webhook notifications are verified — NganLuong exposes no documented
// webhook signature, so the webhook re-fetches the transaction by token.
//
// TODO(go-live) — public NganLuong documentation is THIN; ALL of the following
// are UNVERIFIED and must be confirmed against the merchant onboarding pack
// before live traffic:
//   - BASE_URL: prod `https://www.nganluong.vn`, sandbox
//     `https://sandbox.nganluong.vn:8088` (note the non-standard sandbox port).
//   - Endpoint path `/checkout/version_3/index.php`, request parameter names,
//     and whether the response is URL-encoded or XML (both are parsed here
//     defensively).
//   - Credential field names: MERCHANT_ID / MERCHANT_PASSWORD / RECEIVER_EMAIL
//     (merchant_password is sent as the MD5 hex of MERCHANT_PASSWORD — an
//     NganLuong protocol requirement, not a security measure; the raw password
//     is never sent or logged).
//   - `total_amount` is an integer VND amount (no decimals); `currency` is
//     fixed to 'vnd' — NganLuong is VND-only.
//   - `payment_method` 'ATM_ONLINE' + empty `bank_code` (lets the customer
//     pick a bank on the hosted page); other methods (NL wallet, VISA,
//     IB_ONLINE, QRCODE) need merchant enablement.
//   - error_code / transaction_status tables ('00' = success is assumed;
//     the PENDING ('01') and cancel codes are unconfirmed).
//   - Refunds: no public refund API in checkout v3.1 — refund() returns
//     REFUND_NOT_SUPPORTED (manual via the NganLuong merchant portal).
// Seamless (raw-card S2S) is NOT applicable — NganLuong is redirect-only.

const DEFAULT_BASE_URL = 'https://www.nganluong.vn';
const CHECKOUT_PATH = '/checkout/version_3/index.php';
const API_VERSION = '3.1';

// NganLuong success code for both `error_code` (API level) and
// `transaction_status` (payment level). TODO(go-live): confirm full code table.
const NL_SUCCESS_CODE = '00';
// Assumed "not yet paid / pending" transaction_status. TODO(go-live): confirm.
const NL_PENDING_STATUS = '01';

/**
 * Defensively parses an NganLuong checkout API response, which may arrive as a
 * URL-encoded string (`error_code=00&token=...`), an XML document
 * (`<result><error_code>00</error_code>...</result>`, values possibly
 * CDATA-wrapped), or an already-parsed object.
 * @param {string|object|null|undefined} raw - Raw response body
 * @returns {Object<string, string>} Flat key/value map of response fields
 */
function parseNganluongResponse(raw) {
	if (raw == null) {
		return {};
	}
	if (typeof raw === 'object') {
		return raw;
	}
	const text = String(raw).trim();
	const parsed = {};
	if (text.startsWith('<')) {
		// Leaf-tag XML extraction: `[^<]*` keeps container tags (e.g. <result>)
		// from swallowing their children; CDATA wrappers are stripped.
		const tagRegex = /<(\w+)>(?:<!\[CDATA\[)?([^<]*?)(?:\]\]>)?<\/\1>/g;
		let match;
		while ((match = tagRegex.exec(text)) !== null) {
			parsed[match[1]] = match[2].trim();
		}
		return parsed;
	}
	for (const [key, value] of new URLSearchParams(text)) {
		parsed[key] = value;
	}
	return parsed;
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * NganLuong payload (createOrder rejection, GetTransactionDetail failure, or
 * webhook data). NganLuong error codes are proprietary (not ISO 8583), so an
 * explicit message is always passed. A description mentioning cancellation
 * (including Vietnamese "hủy"/"huy") maps to USER; everything else is a
 * genuine ACQUIRER failure.
 * @param {object} payload - Parsed NganLuong fields ({ error_code, transaction_status, description, error_message, message })
 * @param {string} defaultStep - FAILURE_STEPS value for the failing stage
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyNganluongFailure(payload = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const errorCode = payload.error_code && payload.error_code !== NL_SUCCESS_CODE ? payload.error_code : null;
	const code = errorCode || payload.transaction_status || null;
	const acquirerText = payload.description || payload.error_message || payload.message || null;
	const isUserCancel = /cancel|hủy|\bhuy\b/i.test(String(acquirerText || ''));
	let message = acquirerText;
	if (!message) {
		if (isUserCancel) {
			message = 'Payment cancelled by customer on NganLuong page';
		} else {
			message = `NganLuong payment failed (${code || 'FAILED'})`;
		}
	}
	return {
		source: isUserCancel ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: defaultStep,
	};
}

class NganluongNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.nganluong, Type.nonseamless);
	}

	/**
	 * Creates an NganLuong checkout token via `SetExpressCheckout` and redirects
	 * the customer to the returned hosted `checkout_url`.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { MERCHANT_ID, MERCHANT_PASSWORD, RECEIVER_EMAIL } = credential || {};

		if (!MERCHANT_ID || !MERCHANT_PASSWORD || !RECEIVER_EMAIL) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required NganLuong credentials');
			return this._createErrorResponse('NganLuong configuration error', {
				source: FAILURE_SOURCES.OUR_END,
				code: 'MISSING_CREDENTIALS',
				message: 'Missing required NganLuong credentials',
				step: FAILURE_STEPS.CREATE_ORDER,
			});
		}

		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		const payload = {
			merchant_id: MERCHANT_ID,
			merchant_password: this._md5(MERCHANT_PASSWORD),
			version: API_VERSION,
			function: 'SetExpressCheckout',
			receiver_email: RECEIVER_EMAIL,
			order_code: order.trans_id,
			// NganLuong is VND-only: integer amount, no minor units.
			total_amount: String(Math.round(Number(order.amount))),
			payment_method: 'ATM_ONLINE',
			bank_code: '',
			currency: 'vnd',
			return_url: responseUrl,
			cancel_url: responseUrl,
			notify_url: `${appUrl}/core/acquirer_webhook/nganluong`,
			buyer_email: order.customer_email || '',
			buyer_fullname: `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim(),
			buyer_mobile: order.customer_mobile || '',
		};

		try {
			const response = await axios.post(this._checkoutUrl(credential), new URLSearchParams(payload).toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.nganluong, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = parseNganluongResponse(response.data);

			if (resp.error_code === NL_SUCCESS_CODE && resp.checkout_url) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.token || '' });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: resp.checkout_url,
						form_fields: { token: resp.token || '' },
						method: 'GET',
					},
					acquirer_type: `${AcqName.nganluong}_${Type.nonseamless}`,
				};
			}

			// Acquirer answered but did not issue a checkout token. An unparseable
			// response (no error_code at all) is OUR_END; a rejection with an
			// error_code is classified from the acquirer payload.
			let failureInput;
			if (resp.error_code) {
				failureInput = classifyNganluongFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'INVALID_CREATE_RESPONSE',
					message: 'Unparseable NganLuong SetExpressCheckout response',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
			}
			await this._persistFailure(order, failureInput, {
				error_code: resp.error_code || null,
				description: resp.description || resp.error_message || null,
			});
			return this._createErrorResponse('Payment processing error', failureInput);
		} catch (e) {
			const errData = parseNganluongResponse(e.response?.data);
			const apiError = errData.description || errData.error_message || e.message || 'NganLuong order creation failed';
			console.error('Error in createOrder nganluong_nonseamless:', apiError);
			const failureInput = {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: errData.error_code || String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message: apiError,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			await this._persistFailure(order, failureInput, {
				error_code: errData.error_code || null,
				description: errData.description || errData.error_message || null,
			});
			return this._createErrorResponse('Payment processing error', failureInput);
		}
	}

	/**
	 * Confirms the payment via `GetTransactionDetail` using the checkout token
	 * saved as `temp_order_id`. transaction_status '00' = paid; '01' is treated
	 * as pending (no failure emitted); anything else is a terminal failure.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				return this._statusFailure('FAIL', 'Missing NganLuong checkout token', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_TRANSACTION_TOKEN',
					message: 'Missing NganLuong checkout token (temp_order_id) for status check',
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			const resp = await this._getTransactionDetail(reqId, order, order.temp_order_id, credential);

			if (resp.error_code !== NL_SUCCESS_CODE) {
				// The lookup itself failed at NganLuong.
				return this._statusFailure(
					'FAIL',
					resp.description || resp.error_message || 'NganLuong transaction lookup failed',
					order,
					classifyNganluongFailure(resp, FAILURE_STEPS.STATUS_CHECK)
				);
			}

			const transactionStatus = resp.transaction_status;
			const isSuccess = transactionStatus === NL_SUCCESS_CODE;
			const isPending = transactionStatus === NL_PENDING_STATUS;
			let statusCode;
			if (isSuccess) {
				statusCode = 'CAPTURED';
			} else if (isPending) {
				statusCode = 'PENDING';
			} else {
				statusCode = 'FAIL';
			}

			// Pending emits no failure fields — the generic layer only persists
			// failure_reason on terminal failure and clears it on success.
			let failureDetails = {};
			if (!isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(classifyNganluongFailure(resp, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: isSuccess,
				data: {
					status_code: statusCode,
					payment_ref: resp.order_code || order.trans_id,
					payment_id: resp.transaction_id || order.temp_order_id,
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('NganLuong statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message || 'NganLuong status check failed', order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'NganLuong status check failed',
				step: FAILURE_STEPS.STATUS_CHECK,
			});
		}
	}

	/**
	 * NganLuong checkout v3.1 exposes no public refund API — refunds are manual
	 * via the NganLuong merchant portal. TODO(go-live): if the merchant account
	 * has a refund function enabled, implement it here (and register the
	 * NGANLUONG_NSL combo in shared/utils/common.js convertRefundAmount).
	 */
	async refund(reqId, order, credential, refundAmount) {
		return {
			success: false,
			status_code: 'REFUND_NOT_SUPPORTED',
			message: 'Refunds are not supported via the NganLuong API; process refunds in the NganLuong merchant portal.',
		};
	}

	/**
	 * Handles the NganLuong IPN notification. NganLuong publishes no webhook
	 * signature scheme, so verification is refetch-based: when credentials are
	 * available the transaction is re-fetched by token via GetTransactionDetail
	 * and the verified detail is authoritative; otherwise the raw notification
	 * is classified as-is with `verified: false`.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const data = webhookData?.body || webhookData || {};
			const token = data.token || data.temp_order_id || '';
			if (!token) {
				return { success: false, message: 'Missing token in NganLuong webhook data' };
			}

			let details = data;
			let verified = false;
			if (credential?.MERCHANT_ID && credential?.MERCHANT_PASSWORD) {
				const fetched = await this._getTransactionDetail(reqId, null, token, credential);
				if (fetched.error_code === NL_SUCCESS_CODE) {
					details = fetched;
					verified = true;
				}
			}

			const transactionStatus = details.transaction_status;
			const isSuccess = transactionStatus === NL_SUCCESS_CODE;
			const isPending = transactionStatus === NL_PENDING_STATUS;
			let statusCode;
			if (isSuccess) {
				statusCode = 'CAPTURED';
			} else if (isPending) {
				statusCode = 'PENDING';
			} else {
				statusCode = 'FAIL';
			}

			let failureDetails = {};
			if (statusCode === 'FAIL') {
				failureDetails = toStatusFailureFields(classifyNganluongFailure(details, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: true,
				verified,
				data: {
					status_code: statusCode,
					payment_ref: details.order_code || data.order_code || '',
					payment_id: details.transaction_id || data.transaction_id || '',
					token,
					raw_response: { webhook: data, verification: verified ? details : null },
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('NganLuong webhook error:', error.message);
			return { success: false, message: error.message, raw_response: webhookData };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/** Full checkout API URL, honouring a per-merchant BASE_URL override. */
	_checkoutUrl(credential) {
		const baseUrl = (credential?.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
		return `${baseUrl}${CHECKOUT_PATH}`;
	}

	/**
	 * MD5 hex digest. NganLuong's protocol requires `merchant_password` to be
	 * the MD5 of the merchant password — this is their spec, not a security
	 * control. The raw password is never sent, stored, or logged.
	 */
	_md5(value) {
		return crypto.createHash('md5').update(String(value)).digest('hex');
	}

	/** Fetches a transaction by checkout token via `GetTransactionDetail`. */
	async _getTransactionDetail(reqId, order, token, credential) {
		const payload = {
			merchant_id: credential.MERCHANT_ID,
			merchant_password: this._md5(credential.MERCHANT_PASSWORD),
			version: API_VERSION,
			function: 'GetTransactionDetail',
			token,
		};
		const response = await axios.post(this._checkoutUrl(credential), new URLSearchParams(payload).toString(), {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			metadata: {
				reqId,
				order,
				name: AcqName.nganluong,
				type: Type.nonseamless,
				steps: order ? Steps.statusCheck : Steps.webhook,
			},
		});
		return parseNganluongResponse(response.data);
	}

	_createErrorResponse(errormsg, failureInput) {
		return {
			success: false,
			message: errormsg,
			...(failureInput ? toStatusFailureFields(failureInput) : {}),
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
				payment_id: order.temp_order_id || '',
				...toStatusFailureFields(failureInput),
			},
		};
	}

	async _persistCreateOrderFailure(order, code, message) {
		await this._persistFailure(
			order,
			{ source: FAILURE_SOURCES.OUR_END, code, message, step: FAILURE_STEPS.CREATE_ORDER },
			null
		);
	}

	/**
	 * Direct failure_reason write — some createOrder callers do not persist the
	 * flat failure_* fields from the return object, so the direct write is the
	 * one that survives everywhere (flat fields are returned as well,
	 * belt-and-suspenders for the newer S2S intent path).
	 */
	async _persistFailure(order, failureInput, raw) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{ failure_reason: normalizeFailure({ ...failureInput, raw: raw || null }) }
			);
		} catch (_dbErr) {
			console.error('Failed to persist NganLuong createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { NganluongNonSeamlessClient };
