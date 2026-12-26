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

// Easebuzz hosted-checkout (PayU-style) non-seamless client.
//
// Flow: createOrder POSTs to `/payment/initiateLink` with a forward SHA-512
// hash and receives an `access_key`; we redirect the customer to
// `${baseUrl}/pay/${access_key}`. Easebuzz POSTs the result back to our
// response URL; statusCheck verifies the reverse SHA-512 hash and, when the
// callback is absent, falls back to the `/transaction/v2.1/retrieve` API.
//
// TODO(go-live): confirm BASE_URL (prod `https://pay.easebuzz.in`, test
// `https://testpay.easebuzz.in`), the retrieve host, and the exact udf1..udf10
// ordering / status strings against the merchant's Easebuzz integration kit.

const DEFAULT_BASE_URL = 'https://pay.easebuzz.in';

// Easebuzz posts these ten user-defined fields; both hash directions include
// all ten in this fixed order, so we always send them (empty when unused).
const UDF_KEYS = ['udf1', 'udf2', 'udf3', 'udf4', 'udf5', 'udf6', 'udf7', 'udf8', 'udf9', 'udf10'];

/**
 * Classifies a failed Easebuzz callback/retrieve response. 'userCancelled' is a
 * customer abandonment (USER); any other non-success status is an acquirer-side
 * decline (ACQUIRER), with the code taken from the bank/PG error fields.
 * @param {object} resp - Easebuzz response fields
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyEasebuzzFailure(resp = {}) {
	const isCancelled = resp.status === 'userCancelled';
	const code = resp.error || resp.error_code || resp.bank_ref_num || null;
	const message =
		resp.error_Message ||
		resp.error_desc ||
		(isCancelled ? 'Transaction cancelled by customer' : 'Payment failed at Easebuzz');
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(message);
	return {
		source: isCancelled ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class EasebuzzNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.easebuzz, Type.nonseamless);
	}

	/**
	 * Initiates an Easebuzz payment link and redirects to the hosted page.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { KEY, SALT } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!KEY || !SALT) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Easebuzz credentials');
			return this._createErrorResponse('Easebuzz configuration error');
		}

		const billing = order.billing_details || {};
		const fields = {
			key: KEY,
			txnid: order.trans_id,
			amount: Number(order.amount).toFixed(2),
			productinfo: order.ord_title || order.desc || order.trans_id,
			firstname: billing.name || '',
			email: billing.email || '',
			phone: billing.phone || '',
			surl: `${appUrl}/core/payment/response/${order._id}`,
			furl: `${appUrl}/core/payment/response/${order._id}`,
		};
		UDF_KEYS.forEach((k) => (fields[k] = ''));
		fields.hash = this._forwardHash(fields, SALT);

		try {
			const response = await axios.post(`${baseUrl}/payment/initiateLink`, new URLSearchParams(fields).toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.easebuzz, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			// Easebuzz returns { status: 1, data: "<access_key>" } on success.
			if (Number(resp.status) === 1 && resp.data) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.data });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: `${baseUrl}/pay/${resp.data}`,
						form_fields: { access_key: resp.data },
						method: 'GET',
					},
					acquirer_type: `${AcqName.easebuzz}_${Type.nonseamless}`,
				};
			}

			const message =
				(typeof resp.data === 'string' ? resp.data : resp.error_desc || resp.message) ||
				'Easebuzz link initiation failed';
			await this._persistCreateOrderFailure(order, 'INITIATE_LINK_REJECTED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const apiError =
				e.response?.data?.error_desc ||
				e.response?.data?.message ||
				e.message ||
				'Easebuzz transaction creation failed';
			console.error('Error in createOrder easebuzz_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Verifies the Easebuzz callback reverse hash and classifies the outcome.
	 * Falls back to the retrieve API when no callback payload is present.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { KEY, SALT } = credential;
			const callback = order.callbackdata || {};

			// Prefer the acquirer's server-to-server truth (retrieve API) when we
			// have no signed callback body to trust.
			if (!callback.status || !callback.hash) {
				return await this._retrieve(reqId, order, credential);
			}

			const expected = this._reverseHash(callback, KEY, SALT);
			const hashValid = !!callback.hash && expected === String(callback.hash).toLowerCase();
			if (!hashValid) {
				return this._statusFailure('TAMPERED', 'Easebuzz response hash mismatch', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'HASH_MISMATCH',
					message: 'Easebuzz response signature verification failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			if (callback.easepayid) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: callback.easepayid });
			}

			const isSuccess = callback.status === 'success';
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyEasebuzzFailure(callback));

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: callback.status,
					payment_ref: callback.txnid,
					payment_id: callback.easepayid || '',
					raw_response: callback,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Easebuzz statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Easebuzz status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Webhooks carry the same signed payload as the browser callback, so we
	 * verify and classify them through the same path.
	 */
	async webhook(reqId, webhookData, credential) {
		const data = webhookData || {};
		const { KEY, SALT } = credential;
		const expected = this._reverseHash(data, KEY, SALT);
		const verified = !!data.hash && expected === String(data.hash).toLowerCase();
		return {
			success: verified && data.status === 'success',
			verified,
			data: {
				status_code: data.status,
				payment_ref: data.txnid,
				payment_id: data.easepayid,
				raw_response: data,
				...(verified && data.status !== 'success' ? toStatusFailureFields(classifyEasebuzzFailure(data)) : {}),
			},
		};
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Server-to-server status via `/transaction/v2.1/retrieve`.
	 * hash = SHA-512(`key|txnid|amount|email|phone|salt`).
	 */
	async _retrieve(reqId, order, credential) {
		const { KEY, SALT } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const billing = order.billing_details || {};
		const amount = Number(order.amount).toFixed(2);
		const email = billing.email || '';
		const phone = billing.phone || '';
		const hashSeq = [KEY, order.trans_id, amount, email, phone, SALT].join('|');
		const hash = crypto.createHash('sha512').update(hashSeq).digest('hex');

		const body = { key: KEY, txnid: order.trans_id, amount, email, phone, hash };
		const response = await axios.post(`${baseUrl}/transaction/v2.1/retrieve`, new URLSearchParams(body).toString(), {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			metadata: { reqId, order, name: AcqName.easebuzz, type: Type.nonseamless, steps: Steps.statusCheck },
		});

		const resp = response.data || {};
		const txn = resp.msg && typeof resp.msg === 'object' ? resp.msg : {};
		const status = txn.status;

		if (txn.easepayid) {
			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: txn.easepayid });
		}

		const isSuccess = status === 'success';
		const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyEasebuzzFailure(txn));

		return {
			success: isSuccess,
			data: {
				status: true,
				status_code: status || 'PENDING',
				payment_ref: order.trans_id,
				payment_id: txn.easepayid || '',
				raw_response: resp,
				...failureDetails,
			},
		};
	}

	_forwardHash(fields, salt) {
		// key|txnid|amount|productinfo|firstname|email|udf1..udf10|salt
		const seq = [fields.key, fields.txnid, fields.amount, fields.productinfo, fields.firstname, fields.email]
			.concat(UDF_KEYS.map((k) => fields[k] || ''))
			.concat([salt])
			.join('|');
		return crypto.createHash('sha512').update(seq).digest('hex');
	}

	_reverseHash(fields, key, salt) {
		// salt|status|udf10..udf1|email|firstname|productinfo|amount|txnid|key
		const seq = [salt, fields.status]
			.concat(
				UDF_KEYS.slice()
					.reverse()
					.map((k) => fields[k] || '')
			)
			.concat([fields.email || '', fields.firstname || '', fields.productinfo || '', fields.amount, fields.txnid, key])
			.join('|');
		return crypto.createHash('sha512').update(seq).digest('hex');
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
			console.error('Failed to persist Easebuzz createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { EasebuzzNonSeamlessClient };
