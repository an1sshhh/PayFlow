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

// Cybersource Secure Acceptance — hosted checkout, non-seamless (signed POST_FORM).
//
// Flow: createOrder builds a set of signed fields, HMAC-signs them and returns a
// self-submitting POST_FORM. The customer's browser POSTs the form to the Secure
// Acceptance endpoint, completes card entry + 3DS on Cybersource's hosted page,
// and Cybersource POSTs a *signed* response back to our receipt URL. That POST
// body arrives on `order.callbackdata`; statusCheck re-signs the returned fields
// and compares against Cybersource's `signature` before trusting `decision`.
//
// TODO(go-live) — confirm against the merchant's Secure Acceptance profile:
//   - Endpoint URLs: test 'https://testsecureacceptance.cybersource.com/pay',
//     prod 'https://secureacceptance.cybersource.com/pay'.
//   - Credential field names: PROFILE_ID, ACCESS_KEY, SECRET_KEY (per-profile
//     security key). SECRET_KEY must never be logged.
//   - signed_field_names ordering (below) and that it INCLUDES both
//     'signed_field_names' and 'unsigned_field_names' themselves.
//   - signature = base64 of the RAW HMAC-SHA256 digest (not hex) over
//     `f1=v1,f2=v2,...` built from signed_field_names in listed order.
//   - signed_date_time format 'YYYY-MM-DDTHH:mm:ssZ' (seconds precision, 'Z').
//   - decision meanings: ACCEPT=success, DECLINE/ERROR=acquirer failure,
//     CANCEL=customer cancelled; reason_code semantics (see map below).
//   - amount is MAJOR units with 2 decimals; currency upper-cased ISO-4217.

const DEFAULT_ACTION_URL = 'https://testsecureacceptance.cybersource.com/pay';

// Where Secure Acceptance sends its server-to-server "merchant POST"
// notification (see webhook()). Set per transaction with the signed
// `override_backoffice_post_url` field, so no Business Center profile set-up
// is needed.
const MERCHANT_POST_PATH = '/core/acquirer_webhook/cybersourcensl';

// Where a verified merchant POST is kept on the order (a decision summary, no
// card or billing data) for status checks made before Transaction Details has
// indexed the transaction.
//
// Under acquirer_info, not payment_method_details: merchant-facing responses copy
// payment_method_details into their `payment_details` as-is, which exposed this
// internal summary to merchants (the same data already reaches them through
// integration_response). acquirer_info is never sent to merchants, and it is the
// one field every status-check path loads, including the webhook re-check,
// whose order projection omits payment_method_details.
const NOTIFICATION_PATH = 'acquirer_info.cybersource_notification';

// Fixed signed-field ordering. MUST include 'signed_field_names' and
// 'unsigned_field_names' themselves — Cybersource signs the field-name list.
const SIGNED_FIELDS = [
	'access_key',
	'profile_id',
	'transaction_uuid',
	'signed_field_names',
	'unsigned_field_names',
	'signed_date_time',
	'locale',
	'transaction_type',
	'reference_number',
	'amount',
	'currency',
	'override_custom_receipt_page',
	// Billing address. Card authorization fails ("Your order was declined")
	// when the profile displays a billing address but neither the merchant
	// supplies one nor the profile collects it from the customer.
	'bill_to_forename',
	'bill_to_surname',
	'bill_to_email',
	'bill_to_phone',
	'bill_to_address_line1',
	'bill_to_address_city',
	'bill_to_address_state',
	'bill_to_address_postal_code',
	'bill_to_address_country',
];

// Common Cybersource reason_code → message. Always prefer the response `message`
// field; this only backfills when Cybersource sends none.
const CYBERSOURCE_REASON_CODES = Object.freeze({
	100: 'Successful transaction',
	102: 'One or more fields contain invalid data',
	202: 'Expired card — customer should use another card',
	203: 'General decline of the card — customer should contact their bank',
	204: 'Insufficient funds — customer should use another card or top up',
	231: 'Invalid account number — customer should check card details',
});

/**
 * Classifies a non-success Cybersource Secure Acceptance response. DECLINE/ERROR
 * are acquirer-side declines (ACQUIRER); CANCEL is a customer abandonment (USER).
 * `code` is the Cybersource `reason_code`; message prefers the response `message`
 * and falls back to the reason-code map. Step is 3DS for authentication-related
 * failures, otherwise AUTHORIZATION.
 * @param {object} resp - Signed Secure Acceptance response fields
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyCybersourceFailure(resp = {}) {
	const isUser = resp.decision === 'CANCEL';
	const code = resp.reason_code != null ? String(resp.reason_code) : null;
	const message =
		resp.message || (code != null ? CYBERSOURCE_REASON_CODES[code] : null) || 'Payment failed at Cybersource';
	const is3ds = /3-?d(s|secure)|authenticat|otp/i.test(message);
	return {
		source: isUser ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: isUser ? 'Payment cancelled by customer' : message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

/**
 * Builds the `bill_to_*` signed fields from the order.
 *
 * Every name in SIGNED_FIELD_NAMES must be present in the signed data — the
 * signature is computed over `f=v` pairs for the full list — so missing values
 * are emitted as empty strings rather than omitted, keeping the signature and
 * the posted form in agreement.
 *
 * Source precedence per field: `billing_details` (address nested under
 * `.address`) → `additional_info.billing_address` → the order's top-level
 * customer fields. The `additional_info` path lets a merchant supply a billing
 * address on the intent without the full `billing_details` structure; card
 * authorization is declined when the profile shows a billing address and none
 * is supplied.
 * @param {object} order - The order document
 * @returns {object} bill_to_* field map
 */
function buildBillTo(order) {
	const billing = order.billing_details || {};
	const address = billing.address || {};
	const extra = order.additional_info?.billing_address || {};
	const str = (v) => (v == null ? '' : String(v).trim());
	const pick = (...vals) => str(vals.find((v) => v != null && String(v).trim() !== ''));
	return {
		bill_to_forename: pick(billing.first_name, extra.first_name, order.customer_first_name),
		bill_to_surname: pick(billing.last_name, extra.last_name, order.customer_last_name),
		bill_to_email: pick(billing.email, extra.email, order.customer_email),
		bill_to_phone: pick(billing.phone, extra.phone, order.customer_mobile),
		bill_to_address_line1: pick(address.line1, extra.line1),
		bill_to_address_city: pick(address.city, extra.city),
		bill_to_address_state: pick(address.state, extra.state),
		bill_to_address_postal_code: pick(address.postal_code, extra.postal_code),
		bill_to_address_country: pick(address.country, extra.country, order.customer_country),
	};
}

/**
 * Translates a Transaction Details (TSS) record into the Secure Acceptance
 * `decision` vocabulary, so a server-side status check produces the same
 * `status_code` values (ACCEPT / DECLINE / ERROR / REVIEW) as the browser
 * POST-back and matches the same `status_mapping` rows.
 *
 * The authorization application's `rCode` is authoritative (1 = success,
 * 0 = declined, -1 = error). Reason 480 is a Decision Manager hold. When no
 * `ics_auth` application is present, reason 100 alone is treated as success.
 * @param {object} tss - GET /tss/v2/transactions/{id} response body
 * @returns {string|null} Decision, or null when the record cannot be classified
 */
function tssToDecision(tss = {}) {
	const info = tss.applicationInformation || {};
	const reasonCode = info.reasonCode != null ? String(info.reasonCode) : null;
	if (reasonCode === '480') {
		return 'REVIEW';
	}
	const auth = (info.applications || []).find((a) => a.name === 'ics_auth');
	const rCode = auth?.rCode != null ? String(auth.rCode) : null;
	if (rCode === '1') {
		return 'ACCEPT';
	}
	if (rCode === '0') {
		return 'DECLINE';
	}
	if (rCode === '-1') {
		return 'ERROR';
	}
	return reasonCode === '100' ? 'ACCEPT' : null;
}

const CYBERSOURCE_DEFAULT_HOST = 'apitest.cybersource.com';
const TRANSACTIONS_PATH = '/tss/v2/transactions';

/**
 * Builds Cybersource HTTP-Signature headers. The digest (base64 SHA-256 of the
 * body) is included on POST only. The signature is the base64 HMAC-SHA256 of the
 * canonical signing string, keyed with the base64-decoded shared SECRET_KEY.
 * @param {string} method - 'post' | 'get'
 * @param {string} resourcePath - e.g. '/pts/v2/payments'
 * @param {string} bodyString - Exact request body (POST); ignored for GET
 * @param {object} credential - { MERCHANT_ID, API_KEY_ID, SECRET_KEY (base64), HOST }
 * @returns {object} Header map (Content-Type, Accept, v-c-merchant-id, Date, Host, [Digest], Signature)
 */
function cybersourceSignedHeaders(method, resourcePath, bodyString, credential) {
	const { MERCHANT_ID, API_KEY_ID, SECRET_KEY, HOST } = credential;
	const host = HOST || CYBERSOURCE_DEFAULT_HOST;
	const date = new Date().toUTCString();
	const isPost = method.toLowerCase() === 'post';

	const headers = {
		'v-c-merchant-id': MERCHANT_ID,
		Date: date,
		Host: host,
		'Content-Type': 'application/json',
		// Cybersource's REST APIs serve hal+json, as their SDKs request. A plain
		// `application/json` Accept is rejected before the request is processed —
		// the Payments/Refunds APIs (/pts/v2/...) answer with a bare-text
		// "404 Resource not found" and Transaction Details (/tss/v2/...) with 406 —
		// which reads like an unprovisioned merchant, not a header problem. Verified
		// against the sandbox. `Accept` is not a signed header, so this does not
		// affect the signature.
		Accept: 'application/hal+json;charset=utf-8',
	};

	const signedHeaderNames = ['host', 'date', '(request-target)'];
	const signingLines = [`host: ${host}`, `date: ${date}`, `(request-target): ${method.toLowerCase()} ${resourcePath}`];

	if (isPost) {
		const digest = `SHA-256=${crypto
			.createHash('sha256')
			.update(bodyString || '')
			.digest('base64')}`;
		headers.Digest = digest;
		signingLines.push(`digest: ${digest}`);
		signedHeaderNames.push('digest');
	}

	signingLines.push(`v-c-merchant-id: ${MERCHANT_ID}`);
	signedHeaderNames.push('v-c-merchant-id');

	const signingString = signingLines.join('\n');

	const signature = crypto
		.createHmac('sha256', Buffer.from(SECRET_KEY || '', 'base64'))
		.update(signingString)
		.digest('base64');

	headers.Signature =
		`keyid="${API_KEY_ID}", algorithm="HmacSHA256", ` +
		`headers="${signedHeaderNames.join(' ')}", signature="${signature}"`;
	return headers;
}

/**
 * Sends a signed Cybersource REST request (Payments, Refunds, Transaction
 * Details) with the merchant's REST HTTP Signature key pair. Builds the canonical
 * body string and headers and dispatches via the shared axios logger; the POST
 * body is sent as the exact string the digest was computed over.
 * @param {string} reqId - Request id for logging
 * @param {string} method - 'get' | 'post'
 * @param {string} resourcePath - e.g. '/tss/v2/transactions/{id}'
 * @param {object|null} body - JSON body (POST) or null
 * @param {object} credential - { MERCHANT_ID, API_KEY_ID, SECRET_KEY (base64), HOST, BASE_URL? }
 * @param {object} order - Order, for the log entry
 * @param {string} steps - Steps.* label for the log entry
 * @param {string} [type] - Type.* label for the log entry
 * @returns {Promise<object>} The parsed response body (`resp.data`)
 */
async function sendCybersourceRest(
	reqId,
	method,
	resourcePath,
	body,
	credential,
	order,
	steps,
	type = Type.nonseamless
) {
	const baseUrl = (credential.BASE_URL || `https://${credential.HOST || CYBERSOURCE_DEFAULT_HOST}`).replace(/\/$/, '');
	const url = `${baseUrl}${resourcePath}`;
	const bodyString = body ? JSON.stringify(body) : '';
	const config = {
		headers: cybersourceSignedHeaders(method, resourcePath, bodyString, credential),
		metadata: { reqId, order, name: AcqName.cybersource, type, steps },
	};
	if (method.toLowerCase() === 'get') {
		const resp = await axios.get(url, config);
		return resp.data;
	}
	const resp = await axios.post(url, bodyString, config);
	return resp.data;
}

/**
 * Maps a Cybersource refund `status` to the refund status codes
 * `processRefund` understands. Anything unmapped stays null so the caller's
 * `default` branch logs it rather than this map silently inventing a result.
 *
 * `PENDING` is Cybersource's **successful** answer to a refund request, not a
 * maybe: the refund is accepted and queued for the settlement batch (their REST
 * example shows exactly this). It becomes `TRANSMITTED` when sent to the
 * processor and `SETTLED` once complete; refund webhooks report that step as
 * `BATCHED`. There is no synchronous status beyond `PENDING` to wait for.
 *
 * It is therefore mapped to `REFUND_SUCCESS`, the same way PayTabs maps its
 * approved (`A`) refund to `REFUNDED`. Reporting `REFUND_PENDING` instead left
 * the order at `REFUND_PENDING`, which `refundOrderService` does not accept as a
 * refundable state — so the first partial refund blocked every later one — and
 * left `refunded_amount` at 0, so the over-refund guard compared against the
 * wrong number. Only a real failure (below) is a failure.
 * @param {string} status - Cybersource `status` from the refunds response
 * @returns {string|null} A PayFlow refund status code, or null when unrecognised
 */
function mapCybersourceRefundStatus(status) {
	switch (status) {
		case 'PENDING':
		case 'ACCEPTED':
		case 'BATCHED':
		case 'TRANSMITTED':
		case 'SETTLED':
		case 'COMPLETED':
			return 'REFUND_SUCCESS';
		case 'DECLINED':
		case 'INVALID_REQUEST':
		case 'VOIDED':
		case 'CANCELLED':
			return 'REFUND_FAILED';
		default:
			return status || null;
	}
}

/**
 * Maps a Transaction Details (TSS) record for a REFUND to a PayFlow refund status
 * code — the same codes the PayPal / Cashfree refund status checks emit, so the
 * same `status_mapping` rows apply.
 *
 * The refund itself is the `ics_credit` application: its `rCode` 0 / -1 is a
 * decline / error, and its `status` moves PENDING (accepted, queued for the
 * settlement batch) → TRANSMITTED (sent to the processor), or VOIDED if the
 * refund was cancelled before the batch ran.
 *
 * `PENDING` reads as refunded here for the same reason as in
 * mapCybersourceRefundStatus: the refund was accepted and `refund()` already
 * counted it. Reporting `REFUND_PENDING` would drag an order that is already
 * REFUNDED back to REFUND_PENDING on the next status check (same status rank, so
 * the guard allows it) and re-block further refunds.
 * @param {object} tss - GET /tss/v2/transactions/{refundId} response body
 * @param {boolean} isPartial - Whether refunds so far total less than the capture
 * @returns {string|null} PayFlow refund status code, or the native status when unknown
 */
function mapTssRefundStatus(tss = {}, isPartial = false) {
	const info = tss.applicationInformation || {};
	const credit = (info.applications || []).find((a) => a.name === 'ics_credit');
	const rCode = credit?.rCode != null ? String(credit.rCode) : null;
	if (rCode === '0' || rCode === '-1') {
		return 'REFUND_FAILED';
	}
	const nativeStatus = String(credit?.status || info.status || '').toUpperCase();
	switch (nativeStatus) {
		case 'PENDING':
		case 'BATCHED':
		case 'TRANSMITTED':
		case 'SETTLED':
		case 'COMPLETED':
			return isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
		case 'VOIDED':
		case 'CANCELLED':
		case 'FAILED':
		case 'DECLINED':
			return 'REFUND_FAILED';
		default:
			return nativeStatus || null;
	}
}

/**
 * Looks up the current status of every refund recorded against an order, via
 * the Transaction Details API (GET /tss/v2/transactions/{acq_refund_id}), and
 * reduces them to one refund status for the status check — the pattern the
 * PayPal / Cashfree / dLocal clients use. Read-only: nothing is written.
 *
 * Returns null when there are no refunds with a Cybersource id or no lookup
 * succeeds, so the caller falls back to the payment's own status.
 * @param {string} reqId - Request id for logging
 * @param {object} order - Order document (needs trans_id)
 * @param {object} restCredential - { MERCHANT_ID, API_KEY_ID, SECRET_KEY, HOST }
 * @param {string} [type] - Type.* label for the log entries
 * @returns {Promise<object|null>} Normalised refund status, or null
 */
async function fetchCybersourceRefundStatus(reqId, order, restCredential, type = Type.nonseamless) {
	try {
		const refundRecords = await Refund.find({ trans_id: order.trans_id }).lean();
		const refundsWithIds = (refundRecords || []).filter((r) => r.acq_refund_id);
		if (refundsWithIds.length === 0) {
			return null;
		}

		const results = await Promise.all(
			refundsWithIds.map(async (record) => {
				try {
					const tss = await sendCybersourceRest(
						reqId,
						'get',
						`${TRANSACTIONS_PATH}/${encodeURIComponent(record.acq_refund_id)}`,
						null,
						restCredential,
						order,
						Steps.fetchRefunds,
						type
					);
					return tss?.id ? { record, tss } : null;
				} catch (_err) {
					// One unreadable refund (e.g. not indexed yet) must not hide the others.
					return null;
				}
			})
		);
		const found = results.filter(Boolean);
		if (found.length === 0) {
			return null;
		}

		// Partial vs full: TSS amounts are MAJOR units, the refund record's
		// total_amount (the captured amount) is MINOR — compare in minor units,
		// counting only refunds that have not failed.
		const refundedMinor = found
			.filter(({ tss }) => mapTssRefundStatus(tss) !== 'REFUND_FAILED')
			.reduce(
				(sum, { tss }) => sum + Math.round(Number(tss.orderInformation?.amountDetails?.totalAmount || 0) * 100),
				0
			);
		const latest = found[found.length - 1];
		const capturedMinor = Number(latest.record.total_amount ?? order.amount);
		const mappedStatus = mapTssRefundStatus(latest.tss, refundedMinor < capturedMinor);

		return {
			status_code: mappedStatus,
			payment_ref: String(latest.tss.id),
			payment_id: String(latest.tss.id),
			refund_id: String(latest.tss.id),
			payment_type: 'refund',
			message: `Cybersource refund ${mappedStatus}`,
			// Complete Cybersource refund records, one per refund.
			raw_response: found.map(({ tss }) => tss),
		};
	} catch (error) {
		console.error('Error in Cybersource refund status check:', error.message);
		return null;
	}
}

/**
 * Refusal of a webhook notification (bad signature, missing key, …).
 *
 * Thrown rather than returned: handleAcquirerWebHook processes any result
 * without `transaction_id` using the trans_id it parsed from the (unverified)
 * body, so a returned refusal could still trigger processing. A throw ends the
 * request there — the service answers 500 and processes nothing — and
 * Cybersource retries it, which helps when the cause is our own configuration.
 */
class CybersourceWebhookError extends Error {
	constructor(message) {
		super(message);
		this.name = 'CybersourceWebhookError';
	}
}

/**
 * A result handleAcquirerWebHook answers 200 without processing anything —
 * its `isTestWebhook` path, meant for notifications that carry no payment to
 * update. Used for verified notifications about transactions PayFlow does not
 * have, so Cybersource does not retry them.
 * @param {string} acqName - Acquirer label for logging
 * @param {string} message - What was acknowledged
 * @param {object} [extra] - Extra fields for the log
 * @returns {object} Acknowledge-only result
 */
function webhookAcknowledgement(acqName, message, extra = {}) {
	return { success: true, isTestWebhook: true, message, acqName, ...extra };
}

class CybersourceNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.cybersource, Type.nonseamless);
	}

	/**
	 * Builds a signed Secure Acceptance POST_FORM. No S2S call — the browser
	 * submits the returned form to Cybersource's hosted page.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { PROFILE_ID, ACCESS_KEY, SECRET_KEY } = credential;

		if (!PROFILE_ID || !ACCESS_KEY || !SECRET_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Cybersource credentials');
			return this._createErrorResponse('Cybersource configuration error');
		}

		try {
			const actionUrl = credential.URL || DEFAULT_ACTION_URL;
			// 'YYYY-MM-DDTHH:mm:ssZ' — seconds precision, trailing Z.
			const signedDateTime = `${new Date().toISOString().split('.')[0]}Z`;
			const billTo = buildBillTo(order);
			// Secure Acceptance only accepts an HTTPS merchant POST URL, so a
			// non-HTTPS appUrl (local development) simply goes without it.
			const merchantPostUrl = `${appUrl}${MERCHANT_POST_PATH}`;
			const merchantPost = /^https:\/\//i.test(merchantPostUrl)
				? { override_backoffice_post_url: merchantPostUrl }
				: {};
			const signedFieldNames = [...SIGNED_FIELDS, ...Object.keys(merchantPost)].join(',');

			const fields = {
				access_key: ACCESS_KEY,
				profile_id: PROFILE_ID,
				transaction_uuid: crypto.randomUUID(),
				signed_field_names: signedFieldNames,
				unsigned_field_names: '',
				signed_date_time: signedDateTime,
				locale: 'en',
				transaction_type: 'sale',
				reference_number: order.trans_id,
				amount: Number(order.amount).toFixed(2),
				currency: (order.curr_code || '').toUpperCase(),
				override_custom_receipt_page: `${appUrl}/core/payment/response/${order._id}`,
				...billTo,
				...merchantPost,
			};

			const signature = this._computeSignature(fields, signedFieldNames, SECRET_KEY);

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.RENDER,
				render_data: {
					type: 'POST_FORM',
					view_name: 'post_form',
					action_url: actionUrl,
					method: 'POST',
					form_fields: { ...fields, signature },
				},
				acquirer_type: `${AcqName.cybersource}_${Type.nonseamless}`,
			};
		} catch (e) {
			console.error('Error in createOrder cybersource_nonseamless', e.message);
			await this._persistCreateOrderFailure(
				order,
				'CREATE_ORDER_EXCEPTION',
				e.message || 'Cybersource transaction creation failed'
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Payment status, with the refund status layered on top once a refund exists
	 * — the pattern the PayPal / Cashfree clients use: `status_code` becomes the
	 * refund's (REFUND_PENDING / REFUNDED / PARTIAL_REFUNDED / REFUND_FAILED) and
	 * the payment's own result is kept under `payment_status`. Read-only.
	 *
	 * Only applied to a successful payment: refunds exist only for captured
	 * orders, and a failed payment lookup is reported as-is.
	 */
	async statusCheck(reqId, order, credential) {
		const result = await this._paymentStatus(reqId, order, credential);
		if (!result.success) {
			return result;
		}

		// Refund lookups use the REST key pair; without it, report the payment only.
		const restCredential = this._restCredential(credential);
		if (!restCredential) {
			return result;
		}

		const refundStatus = await fetchCybersourceRefundStatus(reqId, order, restCredential, Type.nonseamless);
		if (refundStatus) {
			result.data.payment_status = { ...result.data };
			result.data.refund_status = refundStatus;
			result.data.status_code = refundStatus.status_code;
			result.data.payment_type = 'refund';
			result.data.message = refundStatus.message;
		}
		return result;
	}

	/**
	 * Verifies Cybersource's signed browser POST-back (on `order.callbackdata`)
	 * and maps `decision` to the normalized status result.
	 */
	async _paymentStatus(reqId, order, credential) {
		try {
			const { SECRET_KEY } = credential;
			const resp = order.callbackdata || {};
			if (!resp.signature || !resp.signed_field_names) {
				// No browser POST-back on this call — a merchant-initiated status check,
				// a webhook re-check or a reconciliation. The POST-back is never
				// persisted, so ask Cybersource via the Transaction Details API.
				return await this._statusFromTransactionDetails(reqId, order, credential);
			}

			if (!this._verifySignature(resp, SECRET_KEY)) {
				return this._statusFailure('SIGNATURE_MISMATCH', 'Signature verification failed', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'SIGNATURE_MISMATCH',
					message: 'Cybersource response signature verification failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			if (resp.transaction_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: resp.transaction_id });
			}

			const isSuccess = resp.decision === 'ACCEPT';
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyCybersourceFailure(resp));

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: resp.decision,
					payment_ref: resp.req_reference_number || order.trans_id,
					payment_id: resp.transaction_id || '',
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Cybersource statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Cybersource status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Refund a Secure Acceptance payment (full or partial).
	 *
	 * Secure Acceptance has no refund endpoint of its own; its transactions are
	 * refunded through the REST Payments API as a follow-on to the original
	 * request: POST /pts/v2/payments/{transaction_id}/refunds. That API
	 * authenticates with the merchant's REST (HTTP Signature) key pair —
	 * REST_MERCHANT_ID / REST_API_KEY_ID / REST_SECRET_KEY (optional REST_HOST) —
	 * not the Secure Acceptance profile keys.
	 *
	 * `refundAmount` arrives in MINOR units; convertRefundAmount() converts it to
	 * the MAJOR-unit decimal Cybersource expects for CYBERSOURCE_NSL.
	 * @param {string} reqId - Request id for logging
	 * @param {object} order - Order document (needs acquirer_transaction_id, trans_id, curr_code)
	 * @param {object} credential - Acquirer credential row
	 * @param {number} refundAmount - Amount to refund, in minor units
	 * @returns {Promise<object>} Normalised refund result
	 */
	async refund(reqId, order, credential, refundAmount) {
		const transactionId = order.acquirer_transaction_id;
		if (!transactionId) {
			return {
				success: false,
				message: 'Missing Cybersource transaction_id for refund',
				error_code: 'MISSING_TRANSACTION_ID',
				raw_response: null,
			};
		}

		const restCredential = this._restCredential(credential);
		if (!restCredential) {
			return {
				success: false,
				message:
					'Cybersource REST credentials not configured: refunds need REST_MERCHANT_ID, ' +
					'REST_API_KEY_ID and REST_SECRET_KEY on the credential row',
				error_code: 'MISSING_REST_CREDENTIALS',
				raw_response: null,
			};
		}

		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.cybersource, Type.nonseamless);
			const payload = {
				clientReferenceInformation: { code: order.trans_id },
				orderInformation: {
					amountDetails: {
						totalAmount: Number(convertedAmount).toFixed(2),
						currency: (order.curr_code || '').toUpperCase(),
					},
				},
			};

			const resp = await sendCybersourceRest(
				reqId,
				'post',
				`/pts/v2/payments/${encodeURIComponent(transactionId)}/refunds`,
				payload,
				restCredential,
				order,
				Steps.refundOrder,
				Type.nonseamless
			);

			return {
				success: true,
				status_code: mapCybersourceRefundStatus(resp.status),
				acquirer_status_code: resp.status,
				refundid: resp.id,
				raw_response: resp,
			};
		} catch (err) {
			console.error(
				'CybersourceNonSeamlessClient refund error:',
				err.response?.data?.message || err.response?.data?.errorInformation?.message || err.message
			);
			return {
				success: false,
				message: err.response?.data?.message || err.response?.data?.errorInformation?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Receives Secure Acceptance's merchant POST notification, posted
	 * server-to-server to `/core/acquirer_webhook/cybersourcensl` for every
	 * decision (ACCEPT / REVIEW / DECLINE / ERROR / CANCEL), including when the
	 * customer never returns to the receipt page. It carries the same signed
	 * fields as the browser POST-back.
	 *
	 * Verified with the profile SECRET_KEY of the order the service resolved
	 * from `req_reference_number`; only signed fields are used, as the guide
	 * requires. The decision summary and `transaction_id` are stored on the
	 * order, then the service's webhookCallAndUpdate re-checks the status via
	 * statusCheck, which falls back to that summary while Transaction Details has
	 * not indexed the transaction yet. The order's status is not written here.
	 *
	 * A refused notification throws (the service answers 500 and processes
	 * nothing): returning a result would let the service fall back to the
	 * unverified `req_reference_number` and process it anyway.
	 * @param {string} reqId - Request id for logging
	 * @param {object} webhookData - Envelope: { body, headers, rawBody, ... }
	 * @param {object} credential - The order's credential (resolved by the service)
	 * @returns {Promise<object>} Normalised webhook result
	 * @throws {CybersourceWebhookError} When the notification is not signed or does not verify
	 */
	async webhook(reqId, webhookData, credential) {
		const acqName = `${AcqName.cybersource}_${Type.nonseamless}`;
		const envelope = webhookData || {};
		const fields = envelope.body && typeof envelope.body === 'object' ? envelope.body : envelope;
		if (!fields.signature || !fields.signed_field_names) {
			throw new CybersourceWebhookError('Not a signed Secure Acceptance notification');
		}
		if (!this._verifySignature(fields, credential?.SECRET_KEY)) {
			throw new CybersourceWebhookError('Secure Acceptance notification signature verification failed');
		}

		// "Ignore any response fields in the POST that are not in the
		// signed_field_names field" (Hosted Checkout guide).
		const signed = Object.fromEntries(
			String(fields.signed_field_names)
				.split(',')
				.filter((name) => Object.hasOwn(fields, name))
				.map((name) => [name, fields[name]])
		);
		const reference = signed.req_reference_number ? String(signed.req_reference_number) : null;
		// Never query with a missing value: Mongo drops `undefined` from a filter,
		// which would match an arbitrary order.
		// Also the fields the controller's enrichLogWithOrder needs, so the webhook's
		// own log entries carry payflowTxnId / merchantId / amount instead of blanks.
		// One query, not two.
		const orderProjection = {
			trans_id: 1,
			acquirer_transaction_id: 1,
			merchant_order_token: 1,
			merchant: 1,
			amount: 1,
			curr_code: 1,
			status: 1,
		};
		const order = reference ? await Order.findOne({ trans_id: reference }, orderProjection).lean() : null;
		if (!order) {
			return webhookAcknowledgement(acqName, 'No PayFlow order for this Secure Acceptance notification; acknowledged');
		}

		await this._storeNotification(order, signed);

		const decision = signed.decision;
		const failureDetails = decision === 'ACCEPT' ? {} : toStatusFailureFields(classifyCybersourceFailure(signed));
		return {
			success: true,
			transaction_id: order.trans_id,
			status_code: decision,
			pay_id: signed.transaction_id || '',
			event: decision,
			acqName,
			// For the controller's log enrichment only: it reads `data.order` and
			// strips it from the body it answers Cybersource with. Without it the
			// webhook's log entries carry no transaction id.
			order,
			data: {
				status_code: decision,
				payment_ref: order.trans_id,
				payment_id: signed.transaction_id || '',
				source: 'MERCHANT_POST_NOTIFICATION',
				raw_response: signed,
				...failureDetails,
			},
		};
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Computes the Secure Acceptance signature: base64 of the RAW HMAC-SHA256
	 * digest over `f1=v1,f2=v2,...` built from `signedFieldNames` in listed order.
	 * @param {object} fields - Field name → value map
	 * @param {string} signedFieldNames - Comma-joined field names to sign, in order
	 * @param {string} secretKey - Per-profile Secure Acceptance secret key
	 * @returns {string} base64-encoded signature
	 */
	_computeSignature(fields, signedFieldNames, secretKey) {
		const dataToSign = signedFieldNames
			.split(',')
			.map((f) => `${f}=${fields[f]}`)
			.join(',');
		return crypto.createHmac('sha256', secretKey).update(dataToSign).digest('base64');
	}

	/**
	 * Constant-time verification of a Secure Acceptance POST-back. Recomputes the
	 * signature over the response's own `signed_field_names` and compares against
	 * the received `signature`. Length-checks before `timingSafeEqual`.
	 * @param {object} resp - Response fields (must carry signed_field_names + signature)
	 * @param {string} secretKey - Per-profile secret key
	 * @returns {boolean}
	 */
	_verifySignature(resp, secretKey) {
		if (!secretKey || !resp.signed_field_names || !resp.signature) {
			return false;
		}
		const expected = this._computeSignature(resp, resp.signed_field_names, secretKey);
		const expectedBuf = Buffer.from(expected);
		const receivedBuf = Buffer.from(String(resp.signature));
		return expectedBuf.length === receivedBuf.length && crypto.timingSafeEqual(expectedBuf, receivedBuf);
	}

	_createErrorResponse(errormsg) {
		return {
			success: false,
			message: errormsg,
			render_type: viewTypes.RENDER,
			render_data: { view_name: 'error', action_url: '', form_fields: {}, errormsg },
		};
	}

	/**
	 * The merchant's REST (HTTP Signature) key pair, in the shape the REST
	 * transport expects, from the REST_* fields on the credential row. These are
	 * distinct from the Secure Acceptance profile keys (SECRET_KEY there is the
	 * profile's). Null when any required field is missing.
	 * @param {object} credential - Acquirer credential row
	 * @returns {{ MERCHANT_ID: string, API_KEY_ID: string, SECRET_KEY: string, HOST: string }|null}
	 */
	_restCredential(credential) {
		const { REST_MERCHANT_ID, REST_API_KEY_ID, REST_SECRET_KEY, REST_HOST } = credential || {};
		if (!REST_MERCHANT_ID || !REST_API_KEY_ID || !REST_SECRET_KEY) {
			return null;
		}
		return { MERCHANT_ID: REST_MERCHANT_ID, API_KEY_ID: REST_API_KEY_ID, SECRET_KEY: REST_SECRET_KEY, HOST: REST_HOST };
	}

	_statusFailure(statusCode, message, order, failureInput, rawResponse = null) {
		return {
			success: false,
			data: {
				status_code: statusCode,
				message,
				payment_ref: order.trans_id,
				acquirer_transaction_id: order.acquirer_transaction_id || '',
				raw_response: rawResponse,
				...toStatusFailureFields(failureInput),
			},
		};
	}

	/**
	 * Server-side status check via the REST Transaction Details API
	 * (GET /tss/v2/transactions/{transaction_id}).
	 *
	 * Secure Acceptance has no status endpoint of its own; the REST API covers its
	 * transactions but authenticates with the merchant's REST (HTTP Signature) key
	 * pair, which is distinct from the Secure Acceptance profile keys. Those are
	 * read from REST_MERCHANT_ID / REST_API_KEY_ID / REST_SECRET_KEY (optional
	 * REST_HOST) on the same credential row.
	 *
	 * The record must belong to this order — its clientReferenceInformation.code
	 * is our reference_number — before its outcome is trusted.
	 * @param {string} reqId - Request id for logging
	 * @param {object} order - Order document (needs acquirer_transaction_id, trans_id)
	 * @param {object} credential - Acquirer credential row
	 * @returns {Promise<object>} Normalised status-check result
	 */
	async _statusFromTransactionDetails(reqId, order, credential) {
		// A verified merchant POST (webhook()) answers whenever Transaction Details
		// cannot: no transaction id to look up, no REST key pair, or not indexed yet.
		const notification = this._storedNotification(order);
		const transactionId = order.acquirer_transaction_id || notification?.transaction_id;
		if (!transactionId && notification) {
			return this._statusFromNotification(order, notification);
		}
		if (!transactionId) {
			// Couldn't determine the outcome — not a failed payment. STATUS_CHECK_ERROR
			// has no status_mapping row, so the order's status is left untouched.
			return this._statusFailure('STATUS_CHECK_ERROR', 'No response data received', order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'NO_RESPONSE_DATA',
				message: 'No Cybersource POST-back and no transaction_id to look up',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}

		const restCredential = this._restCredential(credential);
		if (!restCredential && notification) {
			return this._statusFromNotification(order, notification);
		}
		if (!restCredential) {
			return this._statusFailure('STATUS_CHECK_ERROR', 'Cybersource REST credentials not configured', order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'MISSING_REST_CREDENTIALS',
				message:
					'No Cybersource POST-back on this call; a server-side lookup needs REST_MERCHANT_ID, ' +
					'REST_API_KEY_ID and REST_SECRET_KEY on the credential row',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}

		let tss;
		try {
			tss = await sendCybersourceRest(
				reqId,
				'get',
				`/tss/v2/transactions/${encodeURIComponent(transactionId)}`,
				null,
				restCredential,
				order,
				Steps.statusCheck,
				Type.nonseamless
			);
		} catch (err) {
			const raw = err.response?.data || { error: err.message };
			// Per the Transaction Search and Details guide, a 404 for a real request
			// ID means the transaction is not indexed yet: retry after 5 minutes, up
			// to five times. We only reach here with a transaction_id taken from a
			// signature-verified POST-back, so the transaction does exist — report
			// this as transient, not as a failed payment.
			const notIndexedYet = err.response?.status === 404;
			if (notIndexedYet && notification) {
				return this._statusFromNotification(order, notification);
			}
			return this._statusFailure(
				'STATUS_CHECK_ERROR',
				notIndexedYet
					? 'Cybersource transaction not yet available; retry in 5 minutes'
					: 'Cybersource transaction lookup failed',
				order,
				{
					source: FAILURE_SOURCES.OUR_END,
					code: notIndexedYet ? 'TSS_NOT_YET_AVAILABLE' : String(err.response?.status || 'TSS_LOOKUP_FAILED'),
					message: err.response?.data?.message || err.message || 'Transaction Details lookup failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				},
				raw
			);
		}

		const reference = tss?.clientReferenceInformation?.code;
		if (reference && order.trans_id && reference !== order.trans_id) {
			return this._statusFailure(
				'REFERENCE_MISMATCH',
				'Cybersource transaction belongs to a different order',
				order,
				{
					source: FAILURE_SOURCES.OUR_END,
					code: 'REFERENCE_MISMATCH',
					message: `Transaction ${transactionId} has reference ${reference}, expected ${order.trans_id}`,
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				},
				tss
			);
		}

		const decision = tssToDecision(tss);
		const isSuccess = decision === 'ACCEPT';
		let failureDetails = {};
		if (!isSuccess) {
			failureDetails = toStatusFailureFields(
				classifyCybersourceFailure({
					decision,
					reason_code: tss?.applicationInformation?.reasonCode,
					message: tss?.errorInformation?.message,
				})
			);
		}

		return {
			success: isSuccess,
			data: {
				status: true,
				status_code: decision || tss?.applicationInformation?.status || 'UNKNOWN',
				payment_ref: reference || order.trans_id,
				payment_id: tss?.id || transactionId,
				source: 'TRANSACTION_DETAILS_API',
				raw_response: tss,
				...failureDetails,
			},
		};
	}

	/**
	 * Keeps a verified merchant POST on the order: Cybersource's transaction_id
	 * (only when the order has none — the browser POST-back may already have set
	 * it) and a decision summary at NOTIFICATION_PATH. The summary holds no card
	 * or billing data. Two separate writes, so a failure to store the summary
	 * (e.g. a null acquirer_info) cannot lose the transaction_id. DB
	 * errors never fail the notification.
	 * @param {object} order - Order (needs _id, trans_id, acquirer_transaction_id)
	 * @param {object} signed - The notification's signed fields
	 * @returns {Promise<void>}
	 */
	async _storeNotification(order, signed) {
		try {
			if (signed.transaction_id && !order.acquirer_transaction_id) {
				await Order.updateOne(
					{ _id: order._id, acquirer_transaction_id: { $in: [null, ''] } },
					{ $set: { acquirer_transaction_id: String(signed.transaction_id) } }
				);
			}
			await Order.updateOne(
				{ _id: order._id },
				{
					$set: {
						[NOTIFICATION_PATH]: {
							decision: signed.decision || null,
							reason_code: signed.reason_code ?? null,
							message: signed.message || null,
							transaction_id: signed.transaction_id || null,
							req_reference_number: signed.req_reference_number || order.trans_id,
							auth_code: signed.auth_code || null,
							signed_date_time: signed.signed_date_time || null,
							received_at: new Date(),
						},
					},
				}
			);
		} catch (dbErr) {
			console.error('Failed to store Cybersource merchant POST notification:', dbErr.message);
		}
	}

	/**
	 * The stored merchant POST summary, when it belongs to this order and this
	 * transaction.
	 * @param {object} order - Order document
	 * @returns {object|null} Stored notification, or null
	 */
	_storedNotification(order) {
		const n = order.acquirer_info?.cybersource_notification;
		if (!n?.decision) {
			return null;
		}
		const otherOrder = n.req_reference_number && order.trans_id && n.req_reference_number !== order.trans_id;
		const otherTransaction =
			n.transaction_id && order.acquirer_transaction_id && n.transaction_id !== order.acquirer_transaction_id;
		return otherOrder || otherTransaction ? null : n;
	}

	/**
	 * Status from a stored, signature-verified merchant POST. Same `decision`
	 * vocabulary as the browser POST-back and the Transaction Details mapping,
	 * so the same status_mapping rows apply.
	 * @param {object} order - Order document
	 * @param {object} notification - Stored notification summary
	 * @returns {object} Normalised status-check result
	 */
	_statusFromNotification(order, notification) {
		const decision = notification.decision;
		const isSuccess = decision === 'ACCEPT';
		let failureDetails = {};
		if (!isSuccess) {
			failureDetails = toStatusFailureFields(
				classifyCybersourceFailure({
					decision,
					reason_code: notification.reason_code,
					message: notification.message,
				})
			);
		}
		return {
			success: isSuccess,
			data: {
				status: true,
				status_code: decision,
				payment_ref: notification.req_reference_number || order.trans_id,
				payment_id: notification.transaction_id || order.acquirer_transaction_id || '',
				source: 'MERCHANT_POST_NOTIFICATION',
				raw_response: notification,
				...failureDetails,
			},
		};
	}

	/**
	 * Persists a `failure_reason`-only update for createOrder failures. Cybersource
	 * createOrder never contacts the acquirer (it only builds the signed hosted-page
	 * form), so every failure here is OUR_END. Additive — no status write, and DB
	 * errors never break the payment flow.
	 * @param {object} order - The order document (needs `_id`)
	 * @param {string} code - Proprietary failure code
	 * @param {string} message - Human-readable failure message
	 * @returns {Promise<void>}
	 */
	async _persistCreateOrderFailure(order, code, message) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{
					failure_reason: normalizeFailure({
						source: FAILURE_SOURCES.OUR_END,
						code,
						message,
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Cybersource createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { CybersourceNonSeamlessClient, CybersourceWebhookError };
