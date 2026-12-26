const crypto = require('crypto');
const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Steps, Type } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');
const {
	API_STATUS_OK,
	CCAVENUE_FAILURE_STATUSES,
	COMMAND_ORDER_STATUS,
	COMMAND_REFUND_ORDER,
	ORDER_STATUS_ENVELOPE,
	REFUND_ORDER_ENVELOPE,
	REFUND_STATUS_REJECTED,
	RESULT_STATUS_FOUND,
	callDoWebTrans,
	classifyCcavenueFailure,
	decryptAES,
	decryptWithCandidateKeys,
	encryptAES,
	generateString,
	isCcavenuePaymentPending,
	isCcavenuePaymentSuccess,
	mapCcavenueRefundStatus,
	parseApiResponse,
	queryStringToObject,
	resolveApiUrl,
	resolveReferenceNo,
	resolveTrackingId,
	sanitizeRefundRefNo,
} = require('../utils/ccavenueProtocol.js');

// ---------------------------------------------------------------------------
// CCAvenue NON-SEAMLESS (hosted redirect) client.
//
// The CCAvenue crypto scheme, the DoWebTrans merchant API and the status/refund
// vocabulary are identical for the hosted and seamless flows, so they live in
// ../utils/ccavenueProtocol.js and are shared with the seamless client. Only the
// hosted-checkout behaviour is in this file. The `_`-prefixed methods below are
// thin delegates kept so the protocol stays reachable as `client._x(...)`.
//
// Everything asserted here was verified against the merchant's CCAvenue sandbox
// on 2026-08-06. Four things that behave differently from the integration docs,
// and that this client is built around:
//
//   1. THREE status vocabularies, with a DIFFERENT word for a captured payment
//      in each: the browser callback/webhook says 'Success', `orderStatusTracker`
//      says 'Successful', and `orderLookup` says 'Shipped' (all three share
//      Initiated/Awaited/Timeout/Aborted/Failure). Cross-checked on 5 paid
//      orders: orderLookup 'Shipped' ⇔ orderStatusTracker 'Successful', 5/5.
//      This client's status path is the tracker, so 'Successful' is what it sees
//      in practice — but success is decided with isCcavenuePaymentSuccess(),
//      which accepts all three, and never with a literal comparison.
//   2. NO `tracking_id` on the API path. CCAvenue's own reference is
//      `reference_no` (a NUMBER) there; `tracking_id` exists only in the browser
//      callback. Both are read through resolveTrackingId() and coerced to String,
//      because `acquirer_transaction_id` is what keys every later refund.
//   3. `refund_ref_no` must be STRICTLY alphanumeric — '-' and '_' are both
//      rejected with "Refund reference number should be alphanumeric.". Our
//      trans_ids contain hyphens, so the reference is built via
//      sanitizeRefundRefNo().
//   4. There is NO per-refund read endpoint (refundStatus / orderRefundStatus /
//      getRefundStatus / refundStatusTracker all answer `Invalid command name`).
//      Refund state is derived at ORDER level from orderStatusTracker.
//
// Two further tracker facts this file relies on:
//   * `order_capt_amt` does NOT exist on an orderStatusTracker reply (it is an
//     orderLookup field), and the tracker's field set is state-dependent — an
//     Initiated order also omits order_bank_ref_no/order_gtw_id/
//     order_fraud_status. Assume nothing is present.
//   * a merchant `order_no` is NOT unique on a CCAvenue account: a retry
//     allocates a new `reference_no` under the same `order_no`, and querying by
//     `order_no` alone silently answers about a different attempt. See
//     _fetchOrderStatus — `reference_no` is always sent once known.
//
// NOTE for go-live: statusCheck reports CCAvenue's OWN `order_status` as
// `status_code`, because the service layer resolves it through the merchant's
// configured `status_mapping.find(e => e.aqcode === status_code)`. That mapping
// must therefore carry the orderStatusTracker vocabulary — **'Successful'** →
// captured, 'Initiated'/'Awaited' → pending, 'Timeout' → failed — and not just
// the callback words, or a genuinely paid order never leaves INPROGRESS even
// though this client correctly returns success. ('Shipped' is worth mapping to
// captured as well, since it is the same state under orderLookup's name.)
// ---------------------------------------------------------------------------

// CCAvenue caps `refund_ref_no` well below this, but 30 alphanumeric characters
// is comfortably inside every observed limit and leaves room for the order
// prefix plus a per-attempt unique suffix.
const REFUND_REF_MAX_LENGTH = 30;

// Structural characters that must be escaped in the *checkout* plaintext.
//
// The hosted hand-off plaintext is `key=value&key=value` (the DoWebTrans API
// uses JSON.stringify instead — do not mix the two). CCAvenue does not
// URL-decode these values, so full encodeURIComponent() would put literal '%20'
// into a shopper's billing name. Only the three characters that can break the
// serialisation are escaped: an unescaped '&' or '=' in a merchant- or
// shopper-supplied value silently splits into extra fields, which at best
// corrupts the payload and at worst injects a field that appears later in the
// string (e.g. a coupon code carrying '&amount=1'). '%' must be escaped first so
// the substitutions stay reversible.
const CHECKOUT_ESCAPES = Object.freeze([
	['%', '%25'],
	['&', '%26'],
	['=', '%3D'],
]);

/**
 * Escapes a single checkout value so it cannot break `key=value&...` framing.
 * Null/undefined become '' rather than the literal string 'undefined'.
 * @param {*} value - Raw payload value.
 * @returns {string} Escaped value.
 */
function escapeCheckoutValue(value) {
	if (value == null) {
		return '';
	}
	let escaped = String(value);
	for (const [character, replacement] of CHECKOUT_ESCAPES) {
		escaped = escaped.split(character).join(replacement);
	}
	return escaped;
}

/**
 * True when a `refundOrder` result is a rejection.
 *
 * The observed response is `{ reason, refund_status }` — there is **no** `status`
 * field, so testing `status === '0'` treats every refund (accepted or not) as
 * declined. `refund_status: 1` is the rejection; `status` is still honoured when
 * present, for older/other envelope shapes.
 *
 * Rejection requires positive evidence: an unrecognised envelope is deliberately
 * NOT reported as a failure, because the caller increments nothing on failure but
 * a merchant retry after a false failure would refund real money twice, whereas a
 * false "accepted" only leaves the record pending for reconciliation.
 * TODO(go-live): confirm `refund_status: 0` on an accepted refund — the sandbox
 * had no paid order to refund, so only the rejection path was observable.
 * @param {object} result - Decrypted Refund_Order_Result.
 * @returns {boolean} True when CCAvenue rejected the refund.
 */
function isRefundRejected(result = {}) {
	if (Number(result.refund_status) === REFUND_STATUS_REJECTED) {
		return true;
	}
	return result.status != null && String(result.status) !== API_STATUS_OK;
}

class CcavenueNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.ccavenue, Type.nonseamless);
	}

	/**
	 * Initiates a CCAvenue non-seamless (hosted) payment.
	 *
	 * Builds the encrypted `encRequest` blob and returns it as a self-submitting
	 * form, so the shopper's browser POSTs it straight to CCAvenue's hosted page.
	 * Nothing here talks to CCAvenue, which is why every failure below is OUR_END.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document.
	 * @param {object} merchantInfo - Merchant details (unused; kept for the contract).
	 * @param {object} credential - Contains { MERCHANT_ID, WORKING_KEY, ACCESS_CODE, URL }.
	 *   `STATUS_URL` is part of the CCAvenue credential too but is deliberately NOT
	 *   required here: createOrder never calls the merchant API, and `resolveApiUrl`
	 *   derives the endpoint from the checkout `URL` when it is absent. Requiring it
	 *   would stop every merchant configured before STATUS_URL existed from being
	 *   able to create an order at all — and it would not even help those orders,
	 *   since statusCheck reads `order.acquirer_info`, a credential snapshot taken
	 *   at creation.
	 * @returns {Promise<object>} { success, render_type, render_data }
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { MERCHANT_ID, WORKING_KEY, ACCESS_CODE, URL } = credential || {};
		if (!MERCHANT_ID || !WORKING_KEY || !ACCESS_CODE) {
			// Persist acquirer-wise failure classification (additive — status flow unchanged).
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required CCAvenue credentials');
			return this._renderError('Missing required CCAvenue credentials', 'CCAvenue configuration error');
		}

		if (!URL) {
			// Without a checkout URL the rendered form would POST the encrypted payload
			// back at our own host page, stranding the shopper on a blank response while
			// the order sits INPROGRESS. Never defaulted to secure.ccavenue.com either:
			// guessing the host would send a sandbox merchant to India production.
			await this._persistCreateOrderFailure(
				order,
				'MISSING_TRANSACTION_URL',
				'No CCAvenue checkout URL configured for this merchant'
			);
			return this._renderError('CCAvenue checkout endpoint not configured', 'CCAvenue configuration error');
		}

		const billingDetails = order.billing_details;
		// line2 is optional; joining it unconditionally used to send the literal
		// 'undefined' as part of the shopper's address.
		const billingAddress = [billingDetails?.address?.line1, billingDetails?.address?.line2].filter(Boolean).join(' ');

		const payload = {
			merchant_id: MERCHANT_ID,
			promo_code: order.coupon_code ? order.coupon_code : '',
			order_id: order.trans_id,
			currency: order.curr_code,
			// CCAvenue takes MAJOR units — PROVEN against the sandbox 2026-08-06:
			// `amount: 499` renders "Amount 499.0" and `amount: 49900` renders
			// "Amount 49900.0", i.e. rupees, not paise.
			//
			// Posted unconverted, and that is correct ONLY because `order.amount` is
			// already major by the time a client sees it on the payment path:
			// captureOrder does `order.amount = order.amount / 100`
			// (payment/service.js) before calling createOrder. In the database
			// `order.amount` is MINOR (a ₹102 order stores 10200).
			//
			// Do not infer the refund unit from this line — the refund path never gets
			// that division, so it hands the client the request's minor-unit amount and
			// `convertRefundAmount` has to divide instead. CCAvenue is on the
			// `decimalFormatCombinations` list for exactly that reason.
			amount: Number(order.amount),
			redirect_url: `${appUrl}/core/payment/response/${order._id}`,
			cancel_url: `${appUrl}/core/payment/response/${order._id}`,
			language: 'EN',
			merchant_param1: order.desc,
			merchant_param2: order.ord_title,
			billing_name: billingDetails ? billingDetails.name : '',
			billing_address: billingAddress,
			billing_city: billingDetails ? billingDetails.address.city : '',
			billing_state: '',
			billing_zip: '',
			billing_country: billingDetails ? billingDetails.address.country : '',
			billing_tel: billingDetails ? billingDetails.phone : '',
			billing_email: billingDetails ? billingDetails.email : '',
		};

		try {
			const plainString = this._serializeCheckoutPayload(payload);
			const encRequest = this._encryptAES(plainString, WORKING_KEY);

			if (!encRequest || encRequest === '') {
				await this._persistCreateOrderFailure(order, 'ENCRYPTION_FAILED', 'CCAvenue request encryption failed');
				return this._renderError('Encryption failed', 'Payment processing error');
			}

			const formdata = {
				encRequest: encRequest,
				access_code: ACCESS_CODE,
				_id: order._id,
			};

			// Contract: the live consumer gates on `success` + `render_type`, and the view
			// layer on render_data.view_name === 'post_form'. viewTypes has no POST_FORM
			// member — RENDER plus the 'post_form' view is the whole mechanism.
			return {
				success: true,
				render_type: viewTypes.RENDER,
				render_data: {
					type: 'POST_FORM',
					view_name: 'post_form',
					action_url: URL,
					method: 'POST',
					form_fields: formdata,
				},
			};
		} catch (e) {
			console.error('Error in createTransaction ccavenue_nonseamless', e);
			await this._persistCreateOrderFailure(
				order,
				'CREATE_ORDER_EXCEPTION',
				e.message || 'CCAvenue transaction creation failed'
			);
			return this._renderError('Transaction creation failed', 'Payment processing error');
		}
	}

	/**
	 * Resolves the payment status.
	 *
	 * `orderStatusTracker` is always asked first, even when the browser already
	 * delivered a callback (the Razorpay NSL pattern). The redirect payload is
	 * AES-CBC with no MAC and a fixed IV, so a customer holding their own genuine
	 * `encResp` can bit-flip fields in it; only the API is authoritative.
	 * CCAVENUE_NONSEAMLESS is in order/service.js's `triggerAcquirerTypes` for the
	 * same reason. The stored callback is used only when CCAvenue is unreachable.
	 *
	 * A captured payment reports `order_status: 'Successful'` on this path — the
	 * tracker's word, not the callback's 'Success' — so success is decided by
	 * isCcavenuePaymentSuccess(), which accepts every vocabulary and lets the same
	 * code read either source. 'Initiated' and
	 * 'Awaited' are pending: reported as not-yet-successful, but never with
	 * failure_* fields, so nothing downstream records a failure reason for an
	 * in-flight payment.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document; may carry callbackdata.encResp.
	 * @param {object} credential - Contains { WORKING_KEY, ACCESS_CODE, STATUS_URL }.
	 * @returns {Promise<object>} { success, data }
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { WORKING_KEY } = credential || {};

			const apiStatus = await this._fetchOrderStatus(reqId, order, credential);

			// The decrypted CCAvenue payload, reported verbatim as raw_response.
			//
			// FLAT by design: the `Order_Status_Result` envelope is unwrapped, so
			// raw_response holds CCAvenue's own fields directly (order_no, order_status,
			// reference_no, ...) and nothing of ours. Do NOT re-wrap it — consumers read
			// `raw_response.order_status`, and status_source is what identifies the source.
			let statusResp;
			// Which payload the reported state actually came from. Surfaced on the
			// response because the two are easy to confuse — both carry an `order_status`
			// — yet they are not equally trustworthy: the DoWebTrans reply is
			// authoritative, while the callback blob is AES-CBC with no MAC and a fixed
			// IV, so a customer holding their own genuine `encResp` can bit-flip fields in
			// it. Without this marker a consumer cannot tell whether it is looking at
			// API-verified state or a stale, unauthenticated browser payload.
			let statusSource;
			if (apiStatus.success) {
				statusResp = apiStatus.result;
				statusSource = 'DOWEBTRANS_API';
			} else {
				// CCAvenue unreachable, rejecting, or reporting "No Record Found": fall back
				// to the stored callback so an outage does not blank out an order whose
				// result we already hold.
				const encResp = order.callbackdata?.encResp || order.callbackdata?.encRequest;
				if (!encResp) {
					console.error('CCAvenue statusCheck error:', apiStatus.error);
					return this._errorStatus(order, {
						source: apiStatus.source || FAILURE_SOURCES.OUR_END,
						code: apiStatus.code || 'NO_RESPONSE_DATA',
						message: apiStatus.error || 'No response data received',
					});
				}
				statusResp = this._queryStringToObject(this._decryptAES(encResp, WORKING_KEY));
				statusSource = 'BROWSER_CALLBACK';
			}

			// `tracking_id` (callback) or `reference_no` (API, a NUMBER) — whichever
			// arrived, always as a String. This is what every later refund is keyed on,
			// so reading only `tracking_id` here left API-verified orders unrefundable.
			const trackingId = resolveTrackingId(statusResp);
			if (trackingId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: trackingId });
			}

			const isSuccess = isCcavenuePaymentSuccess(statusResp);
			const isPending = isCcavenuePaymentPending(statusResp);

			// Acquirer-wise failure classification: only for terminal failure
			// order_status values (Failure/Aborted/Invalid/Timeout). Success ('Success' /
			// 'Successful' / 'Shipped') and pending ('Initiated'/'Awaited') never produce
			// failure_* fields, so the generic clear-on-success in the persistence layer
			// keeps working and an in-flight payment never acquires a failure reason.
			const failureDetails =
				!isSuccess && !isPending && CCAVENUE_FAILURE_STATUSES.includes(statusResp.order_status)
					? toStatusFailureFields(classifyCcavenueFailure(statusResp))
					: {};

			// Reconcile outstanding refunds, mirroring Razorpay/Airwallex NSL: the
			// returned in-memory array (not a DB re-read) drives final_status, so an
			// idempotent poll that already flipped the record still reports correctly.
			//
			// final_status must be CCAvenue's OWN status code, because the service layer
			// resolves it via `status_mapping.find(e => e.aqcode === status_code)` before
			// updating order.status. PARTIAL_REFUNDED / REFUND_FAILED are the exceptions:
			// CCAvenue has no distinct code for a partial refund, and its refund failure
			// vocabulary overlaps the payment-side one, so the app-level value is used.
			const final_status = await this._resolveRefundFinalStatus(reqId, order, credential, statusResp);

			const resp = {
				status: true,
				status_code: final_status || statusResp.order_status,
				// The API response carries `order_no`, not `order_id` (which is
				// callback-only), so both are read before falling back to our own token.
				payment_ref: this._resolpayflowmentRef(statusResp, order),
				payment_id: trackingId,
				// Lets the generic persistence layer pick the reference up too, for orders
				// whose payment response never landed but whose status check found one.
				acquirer_transaction_id: trackingId,
				// 'DOWEBTRANS_API' = re-read from orderStatusTracker (authoritative).
				// 'BROWSER_CALLBACK' = the stored, unauthenticated redirect blob, used only
				// when CCAvenue could not be reached. raw_response below is that payload.
				status_source: statusSource,
				raw_response: statusResp,
				...failureDetails,
			};

			return {
				success: isSuccess,
				data: resp,
			};
		} catch (error) {
			console.error('checkstatusTransaction error:', error);
			return this._errorStatus(order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'CCAvenue status check failed',
				reportedMessage: error.message,
			});
		}
	}

	/**
	 * Refunds a captured CCAvenue transaction (full or partial) via the
	 * `refundOrder` command.
	 *
	 * CCAvenue keys refunds on its own `reference_no` (`tracking_id` in the browser
	 * callback, `reference_no` on the API, stored on the order as
	 * `acquirer_transaction_id`), not on the merchant order id, so a refund is
	 * impossible before a payment response or status check has recorded one — that
	 * case is reported rather than sent.
	 *
	 * `refund_ref_no` is generated strictly alphanumeric: CCAvenue rejects '-' and
	 * '_' with "Refund reference number should be alphanumeric.", so a reference
	 * built by concatenating a hyphenated trans_id failed EVERY refund with a
	 * reason that pointed at the format instead of the cause.
	 *
	 * `refundAmount` arrives in MINOR units (the merchant API's contract, and the
	 * unit `order.amount` and `refunded_amount` are stored in), but CCAvenue's
	 * `refund_amount` is MAJOR — so it must be divided. That is what
	 * `convertRefundAmount` does via the `decimalFormatCombinations` entry; passing
	 * the minor value straight through refunded 100x, observed live 2026-08-07.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document.
	 * @param {object} credential - Contains { WORKING_KEY, ACCESS_CODE, STATUS_URL }.
	 * @param {number} refundAmount - Amount to refund, in MINOR units.
	 * @returns {Promise<object>} Refund result consumed by refundOrderService.
	 */
	async refund(reqId, order, credential, refundAmount) {
		const referenceNo = this._resolveReferenceNo(order);
		if (!referenceNo) {
			return {
				success: false,
				message: 'CCAvenue reference_no (tracking id) not available for this order',
				status_code: 'REFUND_FAILED',
				error_code: 'MISSING_REFERENCE',
			};
		}

		const refundRefNo = this._buildRefundRefNo(order);
		if (!refundRefNo) {
			return {
				success: false,
				message: 'Unable to build an alphanumeric CCAvenue refund reference',
				status_code: 'REFUND_FAILED',
				error_code: 'INVALID_REFUND_REFERENCE',
			};
		}

		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.ccavenue, Type.nonseamless);
			const apiResult = await this._callApi(reqId, order, credential, {
				command: COMMAND_REFUND_ORDER,
				envelopeKey: REFUND_ORDER_ENVELOPE,
				step: Steps.refundOrder,
				payload: {
					reference_no: String(referenceNo),
					refund_amount: String(convertedAmount),
					refund_ref_no: refundRefNo,
				},
				evaluateResponse: (result) => ({
					customStatusCode: isRefundRejected(result || {}) ? StepStatus.REFUND_FAIL : StepStatus.REFUND_SUCCESS,
				}),
			});

			if (!apiResult.success) {
				return {
					success: false,
					message: apiResult.error || 'CCAvenue refund request failed',
					acquirer_down: apiResult.acquirerDown || false,
					error_code: apiResult.code || 'REFUND_FAILED',
					raw_response: apiResult.raw,
				};
			}

			const result = apiResult.result || {};
			if (isRefundRejected(result)) {
				return {
					success: false,
					// `reason` is where refundOrder puts its rejection text — including the
					// alphanumeric-reference complaint that used to fail every refund.
					message: result.reason || result.error_desc || 'CCAvenue refund declined',
					error_code: String(result.refund_status ?? result.status ?? 'REFUND_FAILED'),
					raw_response: result,
				};
			}

			// Accepted. CCAvenue settles refunds asynchronously and exposes no per-refund
			// read endpoint, so the record is written pending and statusCheck's
			// order-level reconciliation moves it to its terminal state later.
			return {
				success: true,
				status_code: mapCcavenueRefundStatus(result.refund_status),
				refundid: refundRefNo,
				payment_ref: order.trans_id,
				payment_id: String(referenceNo),
				raw_response: result,
				payment_gateway_response: {
					supplier_id: String(referenceNo),
					sub_supplier_id: refundRefNo,
					created: result.refund_date || '',
				},
			};
		} catch (error) {
			const message = error.response?.data?.message || error.message || 'CCAvenue refund failed';
			console.error('Error in CCAvenue refund:', message);
			return {
				success: false,
				message: `CCAvenue Error: ${message}`,
				acquirer_down: Boolean(error.isAxiosError && !error.response),
				error_code: error.response?.status || 'UNKNOWN_ERROR',
				raw_response: error.response?.data || { error: error.message },
			};
		}
	}

	/**
	 * Reads the current refund state for a refund on this order.
	 *
	 * CCAvenue exposes **no per-refund read endpoint** — `refundStatus`,
	 * `orderRefundStatus`, `getRefundStatus` and `refundStatusTracker` all answer
	 * `Invalid command name`; only orderStatusTracker/refundOrder/cancelOrder/
	 * orderLookup exist on the account. So this reports the ORDER-level refund
	 * state from orderStatusTracker. Kept on the same
	 * `(reqId, order, credential, refundId)` signature as PhonePe's so a future
	 * shared refund-status resolver can call it uniformly.
	 *
	 * Every lookup failure and unknown status maps to pending, never failed — and
	 * every captured-payment word ('Successful' from the tracker, 'Shipped' from
	 * orderLookup, 'Success' from the callback) maps to pending here rather than
	 * fabricating a completed refund out of a settled payment.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document.
	 * @param {object} credential - Merchant CCAvenue credential.
	 * @param {string} refundId - Local refund reference (informational only).
	 * @returns {Promise<object>} { success, pending, data: { status, status_code } }
	 */
	async refundStatus(reqId, order, credential, refundId) {
		try {
			const apiStatus = await this._fetchOrderStatus(reqId, order, credential);
			if (!apiStatus.success) {
				return {
					success: false,
					pending: true,
					data: { status: 'REFUND_PENDING', status_code: '', refundid: refundId },
				};
			}

			const rawStatus = apiStatus.result?.order_status || '';
			const status = mapCcavenueRefundStatus(rawStatus);
			return {
				success: true,
				pending: status === 'REFUND_PENDING',
				data: { status, status_code: rawStatus, refundid: refundId, raw_response: apiStatus.result },
			};
		} catch (error) {
			console.error('Error in CCAvenue refundStatus:', error.message);
			return {
				success: false,
				pending: true,
				data: { status: 'REFUND_PENDING', status_code: '', refundid: refundId },
			};
		}
	}

	/**
	 * Reconciles local refund records against CCAvenue's order-level refund state.
	 *
	 * A refund is written REFUND_PENDING at creation and CCAvenue settles it
	 * asynchronously, so this reads orderStatusTracker — the only refund-visible
	 * command on the account — and writes the resolved status back to each pending
	 * refund record and to the order.
	 *
	 * Because CCAvenue reports refunds only at order level, a fully-refunded order
	 * settles every outstanding record; a partial refund leaves them pending rather
	 * than guessing which record a partial amount belongs to. Amounts are never
	 * inferred from the order status — `refunded_amount` is incremented from the
	 * refund record's own amount, and only by the poll that actually transitions
	 * the record, so a racing status check cannot double-count.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order the refunds belong to.
	 * @param {object} credential - Merchant CCAvenue credential.
	 * @param {object} [statusResp] - Already-fetched orderStatusTracker result, if any.
	 * @returns {Promise<{ success: boolean, refunds: Array, error?: string }>}
	 */
	async fetchAndUpdateRefunds(reqId, order, credential, statusResp = null) {
		try {
			let result = statusResp;
			if (!result) {
				const apiStatus = await this._fetchOrderStatus(reqId, order, credential);
				if (!apiStatus.success) {
					return { success: false, refunds: [], error: apiStatus.error || 'CCAvenue order status lookup failed' };
				}
				result = apiStatus.result;
			}

			// CCAvenue's word EXACTLY as it sent it. This is what ends up on the record as
			// `acquirer_status` and is handed back by _resolveRefundFinalStatus as the
			// order's `status_code`, which order/service.js resolves with an EXACT compare
			// against `status_mapping.aqcode`. Upper-casing it here made a captured order
			// report 'SUCCESSFUL', which matches no mapping row, so the live API said the
			// payment succeeded and the order still never left its previous status.
			// Normalisation is for comparison only — never for the reported value.
			const rawStatus = String(result?.order_status || '').trim();
			// mapCcavenueRefundStatus deliberately counts none of the captured-payment
			// words ('Successful' on the tracker, 'Shipped' on orderLookup) as a refund:
			// they mean the PAYMENT settled, so treating one as a refund would fabricate
			// completed refunds and credit refunded_amount for a capture. They fall
			// through to REFUND_PENDING like any other non-refund state. It upper-cases
			// internally, so passing it the original casing is safe.
			const resolvedStatus = mapCcavenueRefundStatus(rawStatus);
			const refundObjects = await Refund.find({ trans_id: order.trans_id });

			const updatedRefunds = [];
			for (const obj of refundObjects) {
				const current = typeof obj.toObject === 'function' ? obj.toObject() : { ...obj };

				// ONLY pending records reconcile. Admitting REFUND_FAILED here (the
				// Airwallex NSL pattern) is wrong for CCAvenue: it reports refunds only at
				// ORDER level, so an order-level 'Refunded' caused by a *second* refund
				// would resurrect the declined record and double-count refunded_amount.
				if (current.status !== 'REFUND_PENDING') {
					// Already terminal — keep as is, but attach CCAvenue's own status so
					// statusCheck can report it as status_code.
					updatedRefunds.push({ ...current, acquirer_status: rawStatus });
					continue;
				}

				// PARTIAL_REFUNDED must stay pending: an order-level partial state does not
				// say which record the money belongs to, so settling one here would credit
				// an arbitrary refund.
				if (resolvedStatus === 'REFUND_PENDING' || resolvedStatus === 'PARTIAL_REFUNDED') {
					updatedRefunds.push({ ...current, acquirer_status: rawStatus });
					continue;
				}

				if (resolvedStatus === 'REFUNDED') {
					// Flip the record first — this status-guarded update is the idempotency
					// lock (a per-document compare-and-set), so only the poll that actually
					// transitions the record increments the order's refunded_amount.
					const refundRecordUpdate = await Refund.updateOne(
						{ _id: current._id, status: 'REFUND_PENDING' },
						{ status: 'REFUNDED', remaining_amnt: 0 }
					);
					if (refundRecordUpdate.modifiedCount > 0) {
						await Order.updateOne(
							{ _id: order._id },
							{ status: 'REFUNDED', $inc: { refunded_amount: Number(current.amount || 0) } }
						);
					}
					updatedRefunds.push({ ...current, status: 'REFUNDED', remaining_amnt: 0, acquirer_status: rawStatus });
					continue;
				}

				// REFUND_FAILED — no amount movement, just make sure the record does not
				// sit pending forever. Status-guarded for the same reason as above: without
				// it a record could oscillate REFUNDED → REFUND_FAILED → REFUNDED and
				// re-increment refunded_amount on each pass.
				await Refund.updateOne({ _id: current._id, status: 'REFUND_PENDING' }, { status: 'REFUND_FAILED' });
				if (String(order.status || '').toUpperCase() !== 'REFUND_FAILED') {
					await Order.updateOne({ _id: order._id }, { status: 'REFUND_FAILED' });
				}
				updatedRefunds.push({ ...current, status: 'REFUND_FAILED', acquirer_status: rawStatus });
			}

			return { success: true, refunds: updatedRefunds };
		} catch (error) {
			console.error('Error in fetchAndUpdateRefunds (CCAvenue NSL):', error.message);
			return { success: false, refunds: [], error: error.message || 'Error processing refund update' };
		}
	}

	/**
	 * Verifies and normalises a CCAvenue server-to-server notification.
	 *
	 * CCAvenue posts the same AES-encrypted payload it uses for the browser
	 * redirect (`encResp`), so authenticity comes from the payload decrypting
	 * under the merchant's working key rather than from a signature header. Note
	 * the scheme has no MAC and a fixed IV, so a successful decrypt proves key
	 * *selection*, not authenticity — statusCheck re-asks the API before anything
	 * is treated as settled. A payload that fails to decrypt is rejected as
	 * unverified and never updates an order.
	 *
	 * !!! UNVERIFIED !!! No sandbox webhook could be triggered without a completed
	 * card payment, so the notification payload shape is not confirmed. It is
	 * treated as the browser CALLBACK vocabulary (Success/Aborted/Failure/Invalid)
	 * with a `tracking_id`, which is what CCAvenue's own docs describe;
	 * isCcavenuePaymentSuccess() and resolveTrackingId() accept all three
	 * vocabularies, so a webhook that turns out to speak 'Successful' or 'Shipped'
	 * with a `reference_no` still resolves correctly.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} webhookData - Envelope: { body, headers, rawBody, credential }.
	 * @param {object} credential - Contains { WORKING_KEY } or { WORKING_KEYS }.
	 * @returns {Promise<object>} { success, verified, transaction_id, data }
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const body = webhookData?.body || webhookData || {};
			const encResp = body.encResp || body.enc_response || body.encResponse || body.encRequest;
			// When the merchant could not be identified before decryption the dispatcher
			// supplies every configured CCAvenue working key; the one that decrypts wins.
			const candidateKeys = [
				credential?.WORKING_KEY,
				webhookData?.credential?.WORKING_KEY,
				...(credential?.WORKING_KEYS || []),
				...(webhookData?.credential?.WORKING_KEYS || []),
				...(webhookData?.WORKING_KEYS || []),
			].filter(Boolean);

			if (!encResp || candidateKeys.length === 0) {
				return {
					success: false,
					verified: false,
					message: encResp
						? 'CCAvenue working key unavailable for webhook verification'
						: 'No CCAvenue payload received',
				};
			}

			const statusResp = this._decryptWithCandidateKeys(encResp, candidateKeys);
			if (!statusResp) {
				// Undecryptable under every candidate working key — treat as unverified
				// rather than surfacing a partially-parsed payload.
				return { success: false, verified: false, message: 'CCAvenue webhook payload failed verification' };
			}

			const trackingId = resolveTrackingId(statusResp);
			const isSuccess = isCcavenuePaymentSuccess(statusResp);
			const isPending = isCcavenuePaymentPending(statusResp);
			return {
				success: isSuccess,
				verified: true,
				// The reference is stored on the order as acquirer_transaction_id, which is
				// how the shared dispatcher resolves the order; order_id (our
				// merchant_order_token) is carried as payment_ref for the fallback.
				transaction_id: trackingId,
				data: {
					status_code: statusResp.order_status,
					payment_ref: statusResp.order_id || statusResp.order_no || '',
					payment_id: trackingId,
					acquirer_transaction_id: trackingId,
					raw_response: statusResp,
					...(!isSuccess && !isPending && CCAVENUE_FAILURE_STATUSES.includes(statusResp.order_status)
						? toStatusFailureFields(classifyCcavenueFailure(statusResp))
						: {}),
				},
			};
		} catch (error) {
			console.error('CCAvenue webhook error:', error.message);
			return { success: false, verified: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	// --- Protocol delegates -------------------------------------------------
	// CCAvenue's crypto, the DoWebTrans envelope and the status/refund vocabulary
	// are flow-agnostic and live in ../utils/ccavenueProtocol.js, shared with the
	// seamless client. These wrappers keep them reachable as instance methods.

	_decryptWithCandidateKeys(encResp, candidateKeys) {
		return decryptWithCandidateKeys(encResp, candidateKeys);
	}

	_resolveReferenceNo(order) {
		return resolveReferenceNo(order);
	}

	_resolveApiUrl(credential = {}) {
		return resolveApiUrl(credential);
	}

	async _callApi(reqId, order, credential, options) {
		return callDoWebTrans(reqId, order, credential, { ...options, mode: Type.nonseamless });
	}

	_parseApiResponse(responseData, envelopeKey, workingKey) {
		return parseApiResponse(responseData, envelopeKey, workingKey);
	}

	/**
	 * The failed-status envelope. `status_code` is always 'ERROR' and never
	 * 'FAILED': FAIL outranks CAPTURED in STATUS_PRIORITY and cannot be walked
	 * back, so a CCAvenue outage — or a "No Record Found" for an order CCAvenue
	 * has simply not registered yet — would otherwise permanently fail an order
	 * that was in fact paid.
	 * @param {object} order - Order document.
	 * @param {object} failure - { source, code, message, reportedMessage }.
	 * @returns {object} { success: false, data }
	 */
	_errorStatus(order, { source, code, message, reportedMessage }) {
		return {
			success: false,
			data: {
				status_code: 'ERROR',
				message: reportedMessage !== undefined ? reportedMessage : message,
				payment_ref: order.trans_id,
				acquirer_transaction_id: '',
				...toStatusFailureFields({
					source: source || FAILURE_SOURCES.OUR_END,
					code: code || 'NO_RESPONSE_DATA',
					message: message || 'No response data received from CCAvenue',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				}),
			},
		};
	}

	/**
	 * The merchant-side order reference to report. The browser callback carries
	 * `order_id`; the orderStatusTracker API carries `order_no` instead, so both
	 * are read before falling back to what we sent.
	 * @param {object} statusResp - Decrypted CCAvenue response.
	 * @param {object} order - Order document.
	 * @returns {string} Merchant order reference.
	 */
	_resolpayflowmentRef(statusResp = {}, order = {}) {
		return statusResp.order_id || statusResp.order_no || order.merchant_order_token || order.trans_id || '';
	}

	/**
	 * Builds a `refund_ref_no` CCAvenue will accept: strictly alphanumeric, unique
	 * per attempt, and still traceable to the order.
	 *
	 * Verified 2026-08-06 — both '-' and '_' are rejected with "Refund reference
	 * number should be alphanumeric.", so `${trans_id}_${Date.now()}` failed every
	 * refund for any order whose trans_id contained a separator (all of ours do).
	 * The order prefix keeps it human-traceable; the base36 timestamp plus two
	 * random characters keep it unique, which is what stops a retried request being
	 * booked twice. The prefix is truncated — never the suffix — so uniqueness
	 * survives the length cap. The authoritative link back to the order is the
	 * `refundid` stored on the refund record, not this string.
	 * @param {object} order - Order document.
	 * @returns {string} Alphanumeric reference, '' only if nothing could be built.
	 */
	_buildRefundRefNo(order = {}) {
		// Use cryptographically secure random bytes for uniqueness instead of weak Date.now() + Math.random()
		const randomBytes = crypto.randomBytes(4).toString('hex');
		const unique = `${Date.now().toString(36)}${randomBytes}`.toUpperCase();
		const suffix = sanitizeRefundRefNo(unique, REFUND_REF_MAX_LENGTH);
		const prefix = sanitizeRefundRefNo(order.trans_id, Math.max(REFUND_REF_MAX_LENGTH - suffix.length, 0));
		return `${prefix}${suffix}`;
	}

	/**
	 * Queries orderStatusTracker for this order, trying each known key in turn.
	 *
	 * CCAvenue accepts the merchant order number, its own reference number, or both
	 * — but sending a pair that DISAGREES returns "No Record Found", so the keys are
	 * tried one at a time, `reference_no` first. See `_buildStatusLookups` for why
	 * they can disagree.
	 *
	 * `reference_no` is preferred because a merchant `order_no` is NOT unique on a
	 * CCAvenue account: each retry allocates a fresh `reference_no` under the same
	 * `order_no`, and an `order_no`-only query was observed answering about a
	 * *different* attempt ('Successful' for an order whose current attempt was
	 * 'Awaited'), i.e. reporting an unpaid attempt as paid. `order_no` remains the
	 * only key available before a payment response has landed.
	 *
	 * No `version` field is ever sent: `version=1.2` is not rejected, it silently
	 * drops the result envelope (see the protocol module).
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document.
	 * @param {object} credential - Merchant CCAvenue credential.
	 * @returns {Promise<object>} { success, result, error, code, source }
	 */
	async _fetchOrderStatus(reqId, order, credential) {
		const lookups = this._buildStatusLookups(order);
		if (lookups.length === 0) {
			return { success: false, error: 'No CCAvenue order reference available', code: 'MISSING_REFERENCE' };
		}

		// The FIRST failure is the one reported: `lookups` is ordered most-authoritative
		// first, so `reference_no`'s verdict is the meaningful one. Reporting whichever
		// attempt happened to fail last would let a fallback key's transport blip mask
		// a definitive "No Record Found".
		let firstFailure = null;
		for (const payload of lookups) {
			// Sequential by design: each key is a fallback for the previous one, so there
			// is nothing to parallelise and the first hit must win.
			// eslint-disable-next-line no-await-in-loop
			const outcome = await this._lookupOrderStatus(reqId, order, credential, payload);
			if (outcome.success) {
				return outcome;
			}
			firstFailure = firstFailure || outcome;
			// Only "not found" is worth retrying under a different key. A transport,
			// auth or encryption failure will fail identically for every key, so
			// retrying would just multiply the calls against a struggling acquirer.
			if (outcome.code !== 'ORDER_STATUS_NOT_FOUND') {
				break;
			}
		}
		return firstFailure;
	}

	/**
	 * The order-status lookup keys to try, most authoritative first.
	 *
	 * They are tried SEPARATELY rather than sent together, because CCAvenue answers
	 * "No Record Found" when `order_no` and `reference_no` disagree — verified
	 * against the sandbox. They can legitimately disagree: `resolveReferenceNo()`
	 * falls back to `order.temp_order_id`, which belongs to another acquirer's id
	 * namespace, and a merchant `order_no` is not unique on a CCAvenue account.
	 * Sending a mismatched pair made a genuinely captured payment read as ERROR.
	 *
	 * `reference_no` is CCAvenue's own unique id and is tried first. `order_no` is
	 * tried as both `trans_id` (what createOrder registers) and
	 * `merchant_order_token` (what it registered before that change), so a status
	 * check keeps working for orders created either side of it.
	 * @param {object} order - Order document.
	 * @returns {Array<object>} DoWebTrans payloads to try in order.
	 */
	_buildStatusLookups(order = {}) {
		const lookups = [];
		const referenceNo = this._resolveReferenceNo(order);
		if (referenceNo) {
			lookups.push({ reference_no: String(referenceNo) });
		}
		const orderNos = [order.trans_id, order.merchant_order_token].filter(Boolean).map(String);
		for (const orderNo of new Set(orderNos)) {
			lookups.push({ order_no: orderNo });
		}
		return lookups;
	}

	/**
	 * Runs one orderStatusTracker lookup and validates the result envelope.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document.
	 * @param {object} credential - Merchant CCAvenue credential.
	 * @param {object} payload - The single lookup key, e.g. `{ reference_no }`.
	 * @returns {Promise<object>} { success, result, error, code, source }
	 */
	async _lookupOrderStatus(reqId, order, credential, payload) {
		try {
			const apiResult = await this._callApi(reqId, order, credential, {
				command: COMMAND_ORDER_STATUS,
				envelopeKey: ORDER_STATUS_ENVELOPE,
				step: Steps.statusCheck,
				payload,
				// Journey tagging only, but it must use the same predicates as the caller:
				// a captured payment on this path is 'Successful', so comparing
				// order_status/order_bank_response to 'Success' tagged every real capture
				// as a failed status check.
				evaluateResponse: (result) => {
					if (isCcavenuePaymentSuccess(result || {})) {
						return { customStatusCode: StepStatus.STATUS_SUCCESS };
					}
					if (isCcavenuePaymentPending(result || {})) {
						return { customStatusCode: StepStatus.PAYMENT_PENDING };
					}
					return { customStatusCode: StepStatus.STATUS_FAIL };
				},
			});

			if (!apiResult.success) {
				return apiResult;
			}

			const result = apiResult.result || {};
			// The envelope's inner `status`: 0 = record found, 1 = not found
			// ({"Order_Status_Result":{"error_desc":"No Record Found","status":1}}).
			if (result.status != null && String(result.status) !== String(RESULT_STATUS_FOUND)) {
				return {
					success: false,
					error: result.error_desc || `CCAvenue order status lookup failed (status ${result.status})`,
					code: 'ORDER_STATUS_NOT_FOUND',
					source: FAILURE_SOURCES.ACQUIRER,
				};
			}
			if (!result.order_status) {
				return {
					success: false,
					error: result.error_desc || 'CCAvenue returned no order_status',
					code: 'NO_ORDER_STATUS',
					source: FAILURE_SOURCES.ACQUIRER,
				};
			}
			return { success: true, result };
		} catch (error) {
			const message = error.response?.data?.message || error.message || 'CCAvenue order status lookup failed';
			console.error('Error in CCAvenue _fetchOrderStatus:', message);
			return {
				success: false,
				error: message,
				code: 'STATUS_CHECK_EXCEPTION',
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			};
		}
	}

	/**
	 * Runs refund reconciliation when the order is being polled for refunds, and
	 * derives the status code statusCheck should report. Returns '' when there is
	 * nothing to reconcile, leaving the payment status untouched.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document.
	 * @param {object} credential - Merchant CCAvenue credential.
	 * @param {object} statusResp - orderStatusTracker/callback result already in hand.
	 * @returns {Promise<string>} status code to report, or ''.
	 */
	async _resolveRefundFinalStatus(reqId, order, credential, statusResp) {
		// CCAvenue does NOT change order_status after a refund (it stays 'Successful'
		// or 'Shipped'), so we MUST check our own refund records regardless of what
		// CCAvenue reports. Trigger reconciliation whenever:
		// - the caller set refundCheck (from order/service.js which checks RefundModel)
		// - OR the order is already in a refund state
		// - OR there are refund records in the DB for this transaction
		const orderStatus = String(order.status || '').toUpperCase();
		const isRefundPoll =
			order.refundCheck ||
			orderStatus === 'REFUND_PENDING' ||
			orderStatus === 'PARTIAL_REFUNDED' ||
			orderStatus === 'REFUNDED' ||
			orderStatus === 'REFUND_FAILED';

		if (!isRefundPoll) {
			// Last resort: check DB directly for refund records even when no flag is set
			const RefundModel = require('../../../../../database/models/refundModel.js');
			const hasRefunds = await RefundModel.exists({ trans_id: order.trans_id });
			if (!hasRefunds) {
				return '';
			}
		}

		// The callback payload has no refund fields, so reconciliation always reads
		// the API; a fetched orderStatusTracker result is reused as-is.
		const source = statusResp?.order_status && statusResp?.status !== undefined ? statusResp : null;
		const updatedRefund = await this.fetchAndUpdateRefunds(reqId, order, credential, source);
		if (!updatedRefund.success || updatedRefund.refunds.length === 0) {
			// If we know from the order status that a refund was initiated but
			// fetchAndUpdateRefunds returned nothing, preserve the current refund status
			// so that CCAvenue's 'Successful' doesn't overwrite it.
			if (['REFUND_PENDING', 'PARTIAL_REFUNDED', 'REFUNDED'].includes(orderStatus)) {
				return orderStatus;
			}
			return '';
		}

		const pending = updatedRefund.refunds.filter((obj) => obj.status === 'REFUND_PENDING');
		const failed = updatedRefund.refunds.filter((obj) => obj.status === 'REFUND_FAILED');
		const succeeded = updatedRefund.refunds.filter(
			(obj) => obj.status === 'REFUNDED' || obj.status === 'PARTIAL_REFUNDED'
		);

		// Return app-level status codes (not CCAvenue's raw ones) to prevent the
		// service layer from mapping them through payment status_mapping which would
		// resolve them as CAPTURED.
		if (pending.length > 0) {
			return 'REFUND_PENDING';
		}
		if (failed.length > 0) {
			return 'REFUND_FAILED';
		}
		if (succeeded.length > 0) {
			const totalRefunded = succeeded.reduce((sum, obj) => sum + Number(obj.amount || 0), 0);
			const totalAmount = succeeded[0]?.total_amount ? Number(succeeded[0].total_amount) : Number(order.amount);
			const isFullyRefunded = Math.round(totalRefunded) >= Math.round(totalAmount);
			return isFullyRefunded ? 'REFUNDED' : 'PARTIAL_REFUNDED';
		}
		return '';
	}

	/**
	 * The hosted-checkout error render. Keeps the failure shape identical across
	 * every createOrder bail-out.
	 * @param {string} message - Internal message.
	 * @param {string} errormsg - Shopper-facing message rendered by the view.
	 * @returns {object} { success: false, render_type, render_data }
	 */
	_renderError(message, errormsg) {
		return {
			success: false,
			message,
			render_type: viewTypes.RENDER,
			render_data: {
				view_name: 'error',
				action_url: '',
				form_fields: {},
				errormsg,
			},
		};
	}

	/**
	 * Persists a `failure_reason`-only update for createOrder failures. CCAvenue
	 * createOrder never contacts the acquirer (it only builds the encrypted
	 * hosted-page form), so every failure here is OUR_END. Additive — no status
	 * write, and DB errors never break the payment flow.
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
			console.error('Failed to persist CCAvenue createOrder failure_reason to DB:', _dbErr);
		}
	}

	/**
	 * Serialises the hosted-checkout payload into CCAvenue's `key=value&...`
	 * plaintext, escaping the characters that would otherwise break the framing.
	 *
	 * The shared `generateString` is the raw serialiser (it is also how CCAvenue's
	 * own callback payload is shaped, which is why the delegate below keeps it);
	 * this is the request-side variant. Do not confuse either with the DoWebTrans
	 * API, which encrypts `JSON.stringify(payload)` instead.
	 * @param {object} payload - Flat checkout payload.
	 * @returns {string} Escaped `key=value&...` plaintext.
	 */
	_serializeCheckoutPayload(payload = {}) {
		return Object.keys(payload)
			.map((key) => `${key}=${escapeCheckoutValue(payload[key])}`)
			.join('&');
	}

	_generateString(data) {
		return generateString(data);
	}

	_encryptAES(plainText, workingKey) {
		return encryptAES(plainText, workingKey);
	}

	_decryptAES(encText, workingKey) {
		return decryptAES(encText, workingKey);
	}

	_queryStringToObject(queryString) {
		return queryStringToObject(queryString);
	}
}

module.exports = { CcavenueNonSeamlessClient };
