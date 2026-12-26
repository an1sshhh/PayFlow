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

// Easebuzz seamless / direct (server-to-server card + 3DS) client.
//
// Flow (three steps):
//   1) initiateLink — POST `/payment/initiateLink` with a forward SHA-512 hash
//      (key|txnid|amount|productinfo|firstname|email|udf1..udf10|salt). Easebuzz
//      returns { status: 1, data: "<access_key>" }. Same hash contract as the
//      Easebuzz non-seamless client (helpers are duplicated below verbatim).
//   2) _submitCard — POST the raw card data + access_key directly to Easebuzz's
//      seamless card-submit endpoint. The response carries either a bank/ACS 3DS
//      redirect URL (challenge) or a terminal (frictionless) result. We persist
//      temp_order_id = access_key so the response handler / statusCheck can
//      reconcile.
//   3) On the 3DS return / callback we verify the reverse SHA-512 hash and read
//      the status ('success' | 'failure' | 'userCancelled'); statusCheck falls
//      back to the `/transaction/v2.1/retrieve` API when no signed callback body
//      is present.
//
// ============================================================================
// GO-LIVE — MUST VERIFY against Easebuzz's Seamless / Direct integration kit
// before this client is enabled for any live merchant:
//
//  * BASE_URL           — prod `https://pay.easebuzz.in`, test
//                         `https://testpay.easebuzz.in`. Confirm the seamless
//                         card-submit host is the same as the checkout host.
//  * KEY / SALT         — per-merchant credentials (SALT is a secret — NEVER
//                         log it, and never log PAN/CVV).
//  * SUBMIT_CARD_PATH   — *** THE BIGGEST UNKNOWN ***. The exact seamless
//    + FIELD NAMES        card-submit endpoint path AND its request field names
//                         (access_key / payment_mode / card_number / card_name /
//                         card_exp_month / card_exp_year / card_cvv) are NOT
//                         confirmed from public docs. Easebuzz's Direct API kit
//                         is the source of truth. Isolated in `_submitCard()` so
//                         only that helper needs changing once verified.
//  * 3DS redirect field — which field on the submit response carries the ACS /
//                         bank redirect URL (`_extractRedirectUrl` guesses at
//                         several common names). UNVERIFIED.
//  * amount units       — assumed major units, 2-decimal string (INR rupees),
//                         matching the non-seamless client. Confirm.
//  * exp date format     — card_exp_month sent as MM (int), card_exp_year as a
//                         4-digit int. Some Easebuzz kits want a 2-digit year.
//                         Confirm in the kit.
//  * payment_mode        — 'CC' (credit) / 'DC' (debit). We default to 'CC' and
//                         honour order card_type when present. Confirm codes.
//  * forward/reverse hash sequences and udf1..udf10 ordering (shared with NSL).
//  * retrieve status codes returned by `/transaction/v2.1/retrieve`.
// ============================================================================

const DEFAULT_BASE_URL = 'https://pay.easebuzz.in';

// *** UNVERIFIED (see GO-LIVE above) — best-effort seamless card-submit path. ***
const SUBMIT_CARD_PATH = '/payment/api/v1/pay';

// Easebuzz uses ten user-defined fields; both hash directions include all ten
// in this fixed order, so we always send them (empty when unused).
const UDF_KEYS = ['udf1', 'udf2', 'udf3', 'udf4', 'udf5', 'udf6', 'udf7', 'udf8', 'udf9', 'udf10'];

/** Parse "MM/YY" or "MM/YYYY" into { exp_month, exp_year } (4-digit year). */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let exp_year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		exp_year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		exp_year = parseInt(yearStr, 10);
	}
	return { exp_month: parseInt(month, 10), exp_year };
}

/**
 * Classifies a failed Easebuzz callback / retrieve / submit response.
 * 'userCancelled' is a customer abandonment (USER); any other non-success
 * status is an acquirer-side decline (ACQUIRER), with the code taken from the
 * bank/PG error fields. 3DS/authentication-related failures map to step '3DS',
 * everything else to AUTHORIZATION. (Duplicated verbatim from the Easebuzz
 * non-seamless client — same acquirer error contract.)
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

class EasebuzzSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.easebuzz, Type.seamless);
	}

	/**
	 * Seamless / direct card charge: initiate a payment link, then submit the
	 * card data server-to-server. Card data is collected on the PayFlow host page
	 * and sent to Easebuzz directly; PayFlow drives the resulting 3DS redirect.
	 * Only CARD is supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details?.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `Easebuzz seamless supports CARD only, got ${pt}` },
				};
			}

			const { KEY, SALT } = credential || {};
			if (!KEY || !SALT) {
				await this._persistFailure(order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required Easebuzz credentials',
					step: FAILURE_STEPS.CREATE_ORDER,
				});
				return this._errorRender('Easebuzz configuration error');
			}

			// --- Step 1: initiateLink -> access_key -----------------------------------
			const accessKey = await this._initiateLink(reqId, order, credential);
			if (!accessKey.success) {
				await this._persistFailure(order, {
					source: accessKey.source || FAILURE_SOURCES.ACQUIRER,
					code: accessKey.code || 'INITIATE_LINK_REJECTED',
					message: accessKey.message || 'Easebuzz link initiation failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				});
				return this._errorRender('Payment processing error');
			}

			// --- Step 2: submit card data (S2S) ---------------------------------------
			const submitResp = await this._submitCard(accessKey.data, order.payment_method_details.card_details, credential, {
				reqId,
				order,
			});

			// access_key is our handle for reconciliation regardless of outcome.
			await Order.updateOne({ _id: order._id }, { temp_order_id: accessKey.data });

			// 3DS / bank ACS challenge -> hand the browser to the redirect URL.
			const redirectUrl = this._extractRedirectUrl(submitResp);
			if (redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			// Frictionless / terminal success -> reconcile via our response handler.
			const inner = submitResp?.data && typeof submitResp.data === 'object' ? submitResp.data : {};
			const statusStr = inner.status || (Number(submitResp?.status) === 1 ? 'success' : submitResp?.status);
			if (statusStr === 'success') {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline — persist the acquirer-wise failure classification.
			const failResp = Object.keys(inner).length ? inner : submitResp || {};
			const failureInput = classifyEasebuzzFailure(failResp);
			await this._persistFailure(order, {
				...failureInput,
				raw: {
					status: statusStr || null,
					error: failResp.error || null,
					error_Message: failResp.error_Message || failResp.error_desc || null,
				},
			});
			return this._errorRender(failureInput.message || 'Easebuzz payment failed');
		} catch (e) {
			const apiError =
				e.response?.data?.error_desc ||
				e.response?.data?.message ||
				e.message ||
				'Easebuzz transaction creation failed';
			console.error('EasebuzzSeamlessClient createOrder error:', apiError);
			await this._persistFailure(order, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message: apiError,
				step: FAILURE_STEPS.CREATE_ORDER,
			});
			return this._errorRender('Payment processing error');
		}
	}

	/**
	 * Verifies the Easebuzz callback reverse hash and classifies the outcome.
	 * Falls back to the `/transaction/v2.1/retrieve` API when no signed callback
	 * payload is present. (Mirrors the non-seamless client's statusCheck.)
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
			console.error('EasebuzzSeamlessClient statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Easebuzz status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Webhooks carry the same signed payload as the browser callback. The
	 * generic dispatcher invokes this with the raw payload only, so we normalise
	 * and classify without re-verifying the hash here (statusCheck is the signed,
	 * credentialed verification path).
	 */
	async webhook(webhookData) {
		try {
			const data = webhookData?.body || webhookData || {};
			const isSuccess = data.status === 'success';
			let failureDetails = {};
			if (!isSuccess && data.status) {
				const failure = classifyEasebuzzFailure(data);
				if (failure.step !== FAILURE_STEPS.THREE_DS) {
					failure.step = FAILURE_STEPS.WEBHOOK;
				}
				failureDetails = toStatusFailureFields(failure);
			}
			return {
				success: isSuccess,
				data: {
					status_code: data.status,
					payment_ref: data.txnid,
					payment_id: data.easepayid || '',
					raw_response: data,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('EasebuzzSeamlessClient webhook error:', error.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: error.message },
			};
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Step 1 — POST `/payment/initiateLink` and return the access_key.
	 * @returns {{ success: boolean, data?: string, source?: string, code?: string, message?: string }}
	 */
	async _initiateLink(reqId, order, credential) {
		const { KEY, SALT } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		const fields = {
			key: KEY,
			txnid: order.trans_id,
			amount: Number(order.amount).toFixed(2),
			productinfo: order.ord_title || order.desc || order.trans_id,
			firstname: order.customer_first_name || '',
			email: order.customer_email || '',
			phone: order.customer_mobile || '',
			surl: `${appUrl}/core/payment/response/${order._id}`,
			furl: `${appUrl}/core/payment/response/${order._id}`,
		};
		UDF_KEYS.forEach((k) => (fields[k] = ''));
		fields.hash = this._forwardHash(fields, SALT);

		try {
			const response = await axios.post(`${baseUrl}/payment/initiateLink`, new URLSearchParams(fields).toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.easebuzz, type: Type.seamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			if (Number(resp.status) === 1 && resp.data) {
				return { success: true, data: resp.data };
			}

			const message =
				(typeof resp.data === 'string' ? resp.data : resp.error_desc || resp.message) ||
				'Easebuzz link initiation failed';
			return { success: false, source: FAILURE_SOURCES.ACQUIRER, code: 'INITIATE_LINK_REJECTED', message };
		} catch (e) {
			const apiError =
				e.response?.data?.error_desc || e.response?.data?.message || e.message || 'Easebuzz link initiation failed';
			console.error('EasebuzzSeamlessClient initiateLink error:', apiError);
			return {
				success: false,
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'INITIATE_LINK_EXCEPTION',
				message: apiError,
			};
		}
	}

	/**
	 * Step 2 — submit raw card data to Easebuzz's seamless card-submit endpoint.
	 *
	 * *** UNVERIFIED — endpoint path AND field names MUST be confirmed against
	 * the Easebuzz Direct/Seamless integration kit before go-live (see the
	 * GO-LIVE header). ***  Returns the parsed response body. NEVER logs the
	 * card_number / card_cvv.
	 * @returns {Promise<object>} Easebuzz submit-card response body
	 */
	async _submitCard(accessKey, cardDetails, credential, meta = {}) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const { exp_month, exp_year } = parseExpiry(cardDetails.exp_date);
		const paymentMode = cardDetails.card_type === 'DC' ? 'DC' : 'CC';

		const body = {
			access_key: accessKey,
			payment_mode: paymentMode,
			card_number: cardDetails.card_number,
			card_name: cardDetails.card_holder_name || '',
			card_exp_month: exp_month,
			card_exp_year: exp_year,
			card_cvv: cardDetails.card_cvv,
		};

		const response = await axios.post(`${baseUrl}${SUBMIT_CARD_PATH}`, new URLSearchParams(body).toString(), {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			metadata: {
				reqId: meta.reqId,
				order: meta.order,
				name: AcqName.easebuzz,
				type: Type.seamless,
				steps: Steps.submitCard,
			},
		});
		return response.data;
	}

	/**
	 * Best-effort extraction of the 3DS / bank ACS redirect URL from the submit
	 * response. Field name is UNVERIFIED — checks several common shapes.
	 * @returns {string|null}
	 */
	_extractRedirectUrl(submitResp) {
		if (!submitResp) {
			return null;
		}
		const d = submitResp.data;
		return (
			submitResp.redirect_url ||
			submitResp.url ||
			submitResp.acs_url ||
			(d && typeof d === 'object' && (d.redirect_url || d.redirectUrl || d.url || d.acs_url)) ||
			(typeof d === 'string' && /^https?:\/\//i.test(d) ? d : null) ||
			null
		);
	}

	/**
	 * Server-to-server status via `/transaction/v2.1/retrieve`.
	 * hash = SHA-512(`key|txnid|amount|email|phone|salt`).
	 */
	async _retrieve(reqId, order, credential) {
		const { KEY, SALT } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const amount = Number(order.amount).toFixed(2);
		const email = order.customer_email || '';
		const phone = order.customer_mobile || '';
		const hashSeq = [KEY, order.trans_id, amount, email, phone, SALT].join('|');
		const hash = crypto.createHash('sha512').update(hashSeq).digest('hex');

		const body = { key: KEY, txnid: order.trans_id, amount, email, phone, hash };
		const response = await axios.post(`${baseUrl}/transaction/v2.1/retrieve`, new URLSearchParams(body).toString(), {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			metadata: { reqId, order, name: AcqName.easebuzz, type: Type.seamless, steps: Steps.statusCheck },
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

	_errorRender(message) {
		return {
			status: false,
			type: viewTypes.RENDER,
			render_data: { view_name: 'error', message },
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

	async _persistFailure(order, failureInput) {
		try {
			await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
		} catch (_dbErr) {
			console.error('Failed to persist Easebuzz seamless failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { EasebuzzSeamlessClient };
