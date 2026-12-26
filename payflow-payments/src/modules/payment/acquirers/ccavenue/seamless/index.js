const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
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
	COMMAND_ORDER_LOOKUP,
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
	isCcavenuePaymentPending,
	isCcavenuePaymentSuccess,
	mapCcavenueRefundStatus,
	queryStringToObject,
	resolveReferenceNo,
	resolveTrackingId,
	sanitizeRefundRefNo,
	serializeCheckoutPayload,
} = require('../utils/ccavenueProtocol.js');

// ---------------------------------------------------------------------------
// CCAvenue SEAMLESS ("Direct" / non-hosted) client.
//
// Card data is collected on the PayFlow host page and posted server-to-server to
// CCAvenue's transaction servlet, so PayFlow — not CCAvenue — drives the shopper's
// browser. CCAvenue's reply to that S2S post is normally the 3DS/ACS auto-submit
// HTML document, which this client relays to the browser through its own view.
//
// Crypto, the DoWebTrans merchant API (status/refund) and the status vocabulary
// are identical to the non-seamless flow and live in ../utils/ccavenueProtocol.js.
// Nothing in here re-implements them. The status path uses the documented
// **Order Lookup API** (`command=orderLookup`) — the non-seamless client uses
// `orderStatusTracker` — because orderLookup is the integration kit's documented
// order-status call and its reply carries `tracking_id` directly.
//
// The order-side field names, the AES framing and the major-unit amount follow
// the conventions proven against the merchant's sandbox on the non-seamless
// flow; the card block follows CCAvenue's seamless/direct integration spec
// (card_name/card_number/expiry_month/expiry_year/cvv_number/issuing_bank,
// `payment_option`, `data_accept`). `_interpretResponse` copes with each reply
// shape CCAvenue can actually send: a 3DS/ACS document, a bare redirect, an
// HTML post-back carrying the encrypted result, a readable `key=value` result,
// or an error page.
// ---------------------------------------------------------------------------

// The seamless post is the same transaction servlet as the hosted flow, selected
// by `command=initiateTransaction` rather than the hosted default.
const SEAMLESS_COMMAND = 'initiateTransaction';

// `payment_option` selects the rail. Only cards are supported by this client, so
// only the card values are listed — do not add net-banking/UPI/wallet options
// here without an implementation.
const PAYMENT_OPTION_CREDIT_CARD = 'OPTCRDC';
const PAYMENT_OPTION_DEBIT_CARD = 'OPTDBCRD';

// The encrypted plaintext carries the same order fields as the hosted hand-off
// plus these card fields (per CCAvenue's seamless/direct integration spec).
// `issuing_bank` is deliberately sent blank: CCAvenue derives the issuer from
// the card BIN, and only some banks need it explicit.
const CARD_FIELDS = Object.freeze({
	paymentOption: 'payment_option',
	cardName: 'card_name',
	cardNumber: 'card_number',
	expiryMonth: 'expiry_month',
	expiryYear: 'expiry_year',
	cvv: 'cvv_number',
	issuingBank: 'issuing_bank',
});

// CCAvenue requires the merchant to assert PCI-DSS scope on every direct card
// post (`data_accept=Y`) — part of the direct-payment feature approval.
const DATA_ACCEPT_VALUE = 'Y';

// CCAvenue order-level statuses that mean the payment settled, NOT that money
// went back. 'Shipped' is orderLookup's word for a captured payment (the
// orderStatusTracker word is 'Successful'), so counting it as a refund would mark
// a live refund done and credit `refunded_amount` for an order that was merely
// captured.
//
// The shared `mapCcavenueRefundStatus` already excludes 'Shipped' from its refund
// success list, so this is defence in depth rather than a workaround: it keeps the
// money-side guarantee local to the client that does the crediting, so a future
// edit to the shared mapper cannot quietly reintroduce a fabricated refund.
const NON_REFUND_ORDER_STATUSES = ['SHIPPED'];

// `refund_ref_no` must be STRICTLY alphanumeric — verified against the sandbox
// 2026-08-06: both `-` and `_` come back as
// `{"reason":"Refund reference number should be alphanumeric.","refund_status":1}`,
// while a pure-alphanumeric reference clears validation. Our trans_ids carry
// hyphens, so the reference is built through sanitizeRefundRefNo and capped here.
// The cap is spent on the unique suffix first: the order prefix is truncated so
// the reference stays traceable, but the suffix — which is what makes a retry a
// distinct refund rather than a duplicate — is never cut.
const REFUND_REF_MAX_LENGTH = 30;

// Reply-shape sniffing for the S2S post. A 3DS step-up is an HTML document; an
// outright rejection is a `key=value` body (optionally with an encrypted
// `encResp`); a bare URL is a redirect target.
const HTML_BODY_PATTERN = /<\s*(!doctype|html|head|body|form|script|meta)\b/i;
// An HTML body is only a 3DS step-up if it actually carries somewhere to go.
// CCAvenue also answers field-validation and access-code errors with HTML at
// HTTP 200, and relaying one of those as a step-up strands the shopper on an
// error page inside our own chrome while the order sits INPROGRESS — so positive
// evidence is required and anything else declines. Any ONE of these suffices: a
// named 3DS protocol field, a form posting to an absolute URL, or a
// meta/script-driven navigation to an absolute URL.
const THREE_DS_FIELD_PATTERN = /name\s*=\s*["']?(pareq|creq|threedsmethoddata|termurl|md|acsurl)\b/i;
const THREE_DS_FORM_ACTION_PATTERN = /<\s*form[^>]+action\s*=\s*["']?\s*https?:\/\//i;
const THREE_DS_NAVIGATION_PATTERN =
	/(?:http-equiv\s*=\s*["']?refresh|location\s*(?:\.\s*(?:href|replace)\s*)?[=(])[^>]*https?:\/\//i;
// Some ACS deployments deliver the step-up inside an iframe rather than a
// top-level form; an iframe pointing at an absolute URL is as much a
// "somewhere to go" as a form posting to one.
const THREE_DS_IFRAME_PATTERN = /<\s*iframe\b[^>]*src\s*=\s*["']?\s*https?:\/\//i;
const ABSOLUTE_URL_PATTERN = /^https?:\/\/\S+$/i;
// Keys CCAvenue is known to return the encrypted result payload under.
// `encRequest` is deliberately NOT here: it is the *request* key, so anything
// arriving under it is CCAvenue echoing our own submitted payload back (some
// error paths do). Decrypting that would put a plaintext PAN and CVV into
// `raw_response`, which the generic persistence layer writes onto the order.
const ENC_RESPONSE_KEYS = ['encResp', 'enc_response', 'encResponse'];

/**
 * Splits CCAvenue's `MM/YY` or `MM/YYYY` expiry into zero-padded month and
 * four-digit year. Returns empty strings rather than throwing so a malformed
 * expiry surfaces as a CCAvenue field rejection instead of a 500.
 * @param {string} expDate - Raw `exp_date` from the card form.
 * @returns {{ expiryMonth: string, expiryYear: string }} Padded month, 4-digit year.
 */
function parseExpiry(expDate) {
	const [rawMonth, rawYear] = String(expDate || '')
		.split('/')
		.map((part) => (part || '').trim());
	if (!rawMonth || !rawYear) {
		return { expiryMonth: '', expiryYear: '' };
	}
	return {
		expiryMonth: rawMonth.padStart(2, '0'),
		expiryYear: rawYear.length === 2 ? `20${rawYear}` : rawYear,
	};
}

class CcavenueSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.ccavenue, Type.seamless);
	}

	/**
	 * Initiates a CCAvenue seamless (direct card, server-to-server) payment.
	 *
	 * The card fields are encrypted into `encRequest` and posted to CCAvenue's
	 * transaction servlet, so no card data is ever written to the Order document
	 * and nothing readable reaches the axios logs (the logged request body is the
	 * hex ciphertext plus `access_code`).
	 *
	 * CCAvenue's reply decides the outcome: HTML or a redirect target means the
	 * shopper must complete a 3DS step-up, which is relayed through the
	 * `ccavenue_3ds` view; a readable result payload is a synchronous approval or
	 * decline. Because the seamless reply shape is unverified, an unrecognised
	 * body is treated as a decline rather than optimistically as a success.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document, incl. payment_method_details.card_details.
	 * @param {object} merchantInfo - Merchant details (unused; kept for the contract).
	 * @param {object} credential - Contains { MERCHANT_ID, WORKING_KEY, ACCESS_CODE, URL }.
	 * @returns {Promise<object>} Pattern-A response: { success, render_type, render_data, data, ... }
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { MERCHANT_ID, WORKING_KEY, ACCESS_CODE } = credential || {};
		if (!MERCHANT_ID || !WORKING_KEY || !ACCESS_CODE) {
			await this._persistCreateOrderFailure(order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'MISSING_CREDENTIALS',
				message: 'Missing required CCAvenue credentials',
				step: FAILURE_STEPS.CREATE_ORDER,
			});
			return this._renderError('Missing required CCAvenue credentials', 'CCAvenue configuration error');
		}

		const transactionUrl = this._resolveTransactionUrl(credential);
		if (!transactionUrl) {
			// Never defaulted to secure.ccavenue.com: guessing the host would post a
			// sandbox or non-India merchant's card data at India production.
			await this._persistCreateOrderFailure(order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'MISSING_TRANSACTION_URL',
				message: 'No usable CCAvenue seamless transaction URL configured',
				step: FAILURE_STEPS.CREATE_ORDER,
			});
			return this._renderError('CCAvenue seamless endpoint not configured', 'CCAvenue configuration error');
		}

		const paymentType = order.payment_method_details?.type;
		if (paymentType !== 'CARD') {
			await this._persistCreateOrderFailure(order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'UNSUPPORTED_PAYMENT_TYPE',
				message: `CCAvenue seamless supports CARD only, got ${paymentType || 'none'}`,
				step: FAILURE_STEPS.CREATE_ORDER,
			});
			return this._renderError(
				`CCAvenue seamless supports CARD only, got ${paymentType || 'none'}`,
				'Unsupported payment method'
			);
		}

		const cardDetails = order.payment_method_details?.card_details || {};
		const cardNumber = String(cardDetails.card_number || '').replace(/\s+/g, '');
		if (!cardNumber || !cardDetails.card_cvv || !cardDetails.exp_date) {
			// Message names the missing fields, never their values.
			await this._persistCreateOrderFailure(order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'MISSING_CARD_DETAILS',
				message: 'Card number, expiry and CVV are required for a CCAvenue seamless payment',
				step: FAILURE_STEPS.CREATE_ORDER,
			});
			return this._renderError(
				'Card number, expiry and CVV are required for a CCAvenue seamless payment',
				'Card details incomplete'
			);
		}

		try {
			const payload = this._buildSeamlessPayload(order, credential, cardDetails, cardNumber);
			const encRequest = encryptAES(serializeCheckoutPayload(payload), WORKING_KEY);
			if (!encRequest) {
				await this._persistCreateOrderFailure(order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'ENCRYPTION_FAILED',
					message: 'CCAvenue request encryption failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				});
				return this._renderError('CCAvenue request encryption failed', 'Payment processing error');
			}

			// Only the ciphertext and the access code leave this process, so the axios
			// logger never sees a PAN, CVV or expiry.
			const form = new URLSearchParams({ encRequest, access_code: ACCESS_CODE });
			const response = await axios.post(transactionUrl, form.toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: {
					reqId,
					order,
					name: AcqName.ccavenue,
					type: Type.seamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const interpreted = this._interpretResponse(responseData, WORKING_KEY);
						if (interpreted.kind === 'html' || interpreted.kind === 'redirect') {
							return { customStatusCode: StepStatus.THREEDS_CHALLENGE_REQUIRED };
						}
						if (interpreted.kind === 'result') {
							// Never `order_status === 'Success'`: CCAvenue has three captured-payment
							// words and the API pair ('Successful' / 'Shipped') would log every paid
							// order as a failed create.
							if (isCcavenuePaymentSuccess(interpreted.result)) {
								return { customStatusCode: StepStatus.SUCCESS };
							}
							if (isCcavenuePaymentPending(interpreted.result)) {
								return { customStatusCode: StepStatus.PAYMENT_PENDING };
							}
						}
						return { customStatusCode: StepStatus.FAIL };
					},
				},
			});

			const interpreted = this._interpretResponse(response.data, WORKING_KEY);
			// Relative URLs inside a relayed ACS document resolve against the host that
			// served it, not against ours — carry the final response URL so the view can
			// emit a <base href>.
			const responseOrigin = this._resolveResponseOrigin(response, transactionUrl);

			if (interpreted.kind === 'html' || interpreted.kind === 'redirect') {
				return this._render3ds(order, interpreted, responseOrigin);
			}

			if (interpreted.kind === 'result') {
				// A captured payment, in any of CCAvenue's three vocabularies. Pending
				// ('Initiated'/'Awaited') is NOT a decline: it is still in flight, so it
				// takes the same non-terminal path — the shopper reaches our callback and
				// statusCheck resolves it — rather than persisting a failure_reason for a
				// payment that may yet capture.
				if (isCcavenuePaymentSuccess(interpreted.result) || isCcavenuePaymentPending(interpreted.result)) {
					return this._directSuccess(order, interpreted.result);
				}
				return await this._syncDecline(order, interpreted.result);
			}

			// Unrecognised body. Treated as a decline: an unverified integration must
			// not report a payment successful on a body it could not read.
			const message = interpreted.message || 'Unrecognised response from CCAvenue seamless';
			await this._persistCreateOrderFailure(order, {
				source: FAILURE_SOURCES.ACQUIRER,
				code: 'UNRECOGNISED_RESPONSE',
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
				raw: { body: interpreted.snippet || null },
			});
			return this._renderError(message, 'Payment processing error');
		} catch (error) {
			// Never log the axios error object: `error.config.data` holds the raw
			// request body, and `error.response.data` can be an entire ACS document.
			const message = error.response?.data?.message || error.message || 'CCAvenue seamless creation failed';
			console.error('CCAvenue seamless createOrder error:', message);

			// The request never reached CCAvenue only when axios produced no response.
			const acquirerDown = Boolean(error.isAxiosError && !error.response);
			await this._persistCreateOrderFailure(order, {
				// Unlike the non-seamless client — which never contacts the network in
				// createOrder and so hardcodes OUR_END — this call does reach CCAvenue, so
				// an HTTP-level rejection is genuinely the acquirer's.
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: error.response ? String(error.response.status) : 'CREATE_ORDER_EXCEPTION',
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
			});

			return {
				...this._renderError(message, 'Payment processing error'),
				acquirer_down: acquirerDown,
			};
		}
	}

	/**
	 * Resolves the payment status from CCAvenue's **Order Lookup API**
	 * (`command=orderLookup`, per the integration kit's Order Lookup API calls
	 * doc).
	 *
	 * Unlike the hosted flow there is no browser-POSTed `encResp` to fall back on:
	 * seamless hands the shopper straight to the ACS and back to our own callback,
	 * so the DoWebTrans API is the only source of truth. That makes this simpler
	 * than the non-seamless client — and means a lookup failure has nothing to
	 * degrade to, which is exactly why it reports 'ERROR' and never 'FAILED'.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document.
	 * @param {object} credential - Contains { WORKING_KEY, ACCESS_CODE, STATUS_URL }.
	 * @returns {Promise<object>} { success, data: { status, status_code, payment_ref, payment_id, raw_response, failure_* } }
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const apiStatus = await this._fetchOrderStatus(reqId, order, credential);

			if (!apiStatus.success) {
				return {
					success: false,
					data: {
						// Never 'FAILED': FAIL outranks CAPTURED in STATUS_PRIORITY and cannot
						// be walked back, so a CCAvenue outage during a poll would permanently
						// fail an order that was in fact paid.
						status_code: 'ERROR',
						message: apiStatus.error || 'No response data received',
						payment_ref: order.trans_id,
						acquirer_transaction_id: '',
						...toStatusFailureFields({
							source: apiStatus.source || FAILURE_SOURCES.OUR_END,
							code: apiStatus.code || 'NO_RESPONSE_DATA',
							message: apiStatus.error || 'No response data received from CCAvenue',
							step: FAILURE_STEPS.PAYMENT_RESPONSE,
						}),
					},
				};
			}

			// FLAT by design — the Order_Status_Result envelope is unwrapped, so
			// raw_response carries CCAvenue's own fields directly. Do not re-wrap it.
			const statusResp = apiStatus.result;
			// The orderLookup reply normally carries `tracking_id` (per the integration
			// kit's sample), but not every deployment sends it, and CCAvenue's own
			// reference then arrives as `reference_no` — a NUMBER. Reading only
			// `tracking_id` meant the API path never persisted acquirer_transaction_id,
			// which in turn made refunds impossible (refundOrder is keyed on
			// reference_no). Both are read through resolveTrackingId, always a String.
			const trackingId = resolveTrackingId(statusResp);
			if (trackingId) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: trackingId });
			}

			// Acquirer-wise failure classification: only for terminal failure
			// order_status values (Failure/Aborted/Invalid/Timeout). Success and pending
			// states never produce failure_* fields, so the generic clear-on-success in
			// the persistence layer keeps working — hence the explicit guards rather than
			// relying on the failure list happening not to overlap them.
			const failureDetails =
				!isCcavenuePaymentSuccess(statusResp) &&
					!isCcavenuePaymentPending(statusResp) &&
					CCAVENUE_FAILURE_STATUSES.includes(statusResp.order_status)
					? toStatusFailureFields(classifyCcavenueFailure(statusResp))
					: {};

			// Reconcile outstanding refunds. The returned in-memory array (not a DB
			// re-read) drives final_status, so an idempotent poll that already flipped a
			// record still reports correctly.
			//
			// final_status must be CCAvenue's OWN status code, because the service layer
			// resolves it via `status_mapping.find(e => e.aqcode === status_code)` before
			// updating order.status. PARTIAL_REFUNDED / REFUND_FAILED are the exceptions:
			// CCAvenue has no distinct code for a partial refund, and its refund failure
			// vocabulary overlaps the payment-side one, so the app-level value is used.
			const final_status = await this._resolveRefundFinalStatus(reqId, order, credential, statusResp);

			return {
				// The captured-payment word differs per source: callback 'Success',
				// orderStatusTracker 'Successful', orderLookup 'Shipped'. Comparing to the
				// literal 'Success' reported every genuinely paid order as unpaid here.
				success: isCcavenuePaymentSuccess(statusResp),
				data: {
					status: true,
					status_code: final_status || statusResp.order_status,
					// Same family of bug as tracking_id: the browser callback carries
					// `order_id`, but the orderLookup API carries `order_no` instead, so
					// reading only `order_id` left payment_ref undefined on the API path.
					payment_ref: this._resolpayflowmentRef(statusResp, order),
					payment_id: trackingId,
					...(trackingId ? { acquirer_transaction_id: trackingId } : {}),
					// Always the authoritative orderLookup payload: seamless has no
					// browser-redirect blob to fall back to, unlike the non-seamless client
					// (which reports 'BROWSER_CALLBACK' when CCAvenue is unreachable). Kept
					// on both so consumers can rely on the field existing.
					status_source: 'DOWEBTRANS_API',
					raw_response: statusResp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('CCAvenue seamless statusCheck error:', error.message);
			return {
				success: false,
				data: {
					status_code: 'ERROR',
					message: error.message,
					payment_ref: order.trans_id,
					acquirer_transaction_id: '',
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: 'STATUS_CHECK_EXCEPTION',
						message: error.message || 'CCAvenue status check failed',
						step: FAILURE_STEPS.PAYMENT_RESPONSE,
					}),
				},
			};
		}
	}

	/**
	 * Refunds a captured CCAvenue transaction (full or partial) via `refundOrder`.
	 *
	 * CCAvenue keys refunds on its own `reference_no` (the `tracking_id` from the
	 * payment response, stored on the order as `acquirer_transaction_id`), not on
	 * the merchant order id, so a refund is impossible before the payment response
	 * has been recorded — that case is reported rather than sent.
	 *
	 * `refundAmount` arrives in MINOR units (the merchant API's contract), but
	 * CCAvenue's `refund_amount` is MAJOR, so `convertRefundAmount` divides by 100
	 * via the `decimalFormatCombinations` entry. Passing the minor value straight
	 * through refunded 100x — observed live on the non-seamless flow 2026-08-07.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document.
	 * @param {object} credential - Contains { WORKING_KEY, ACCESS_CODE, STATUS_URL }.
	 * @param {number} refundAmount - Amount to refund, in MINOR units.
	 * @returns {Promise<object>} Refund result consumed by refundOrderService.
	 */
	async refund(reqId, order, credential, refundAmount) {
		const referenceNo = resolveReferenceNo(order);
		if (!referenceNo) {
			return {
				success: false,
				message: 'CCAvenue reference_no (tracking id) not available for this order',
				status_code: 'REFUND_FAILED',
				error_code: 'MISSING_REFERENCE',
			};
		}

		// Unique per attempt: CCAvenue rejects a repeated refund_ref_no, which is
		// what stops a retried request being booked twice. Strictly alphanumeric —
		// see REFUND_REF_MAX_LENGTH and _buildRefundRefNo.
		const refundRefNo = this._buildRefundRefNo(order);
		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.ccavenue, Type.seamless);
			const apiResult = await callDoWebTrans(reqId, order, credential, {
				command: COMMAND_REFUND_ORDER,
				envelopeKey: REFUND_ORDER_ENVELOPE,
				step: Steps.refundOrder,
				mode: Type.seamless,
				payload: {
					reference_no: referenceNo,
					refund_amount: String(convertedAmount),
					refund_ref_no: refundRefNo,
				},
				evaluateResponse: (result) => ({
					customStatusCode: this._isRefundRejected(result) ? StepStatus.REFUND_FAIL : StepStatus.REFUND_SUCCESS,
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
			// CCAvenue accepted the refund. It settles asynchronously, so the record is
			// written pending unless CCAvenue already reports it done; statusCheck's
			// reconciliation moves it to its terminal state later.
			//
			// Rejection needs POSITIVE evidence — see _isRefundRejected. `refund_ref_no`
			// validation failures arrive as `reason`, which is the field CCAvenue actually
			// populates, so it is read before error_desc.
			if (this._isRefundRejected(result)) {
				return {
					success: false,
					message: result.reason || result.error_desc || 'CCAvenue refund declined',
					error_code: String(result.status ?? result.refund_status ?? 'REFUND_FAILED'),
					raw_response: result,
				};
			}

			return {
				success: true,
				status_code: this._mapRefundStatus(result.refund_status),
				refundid: refundRefNo,
				payment_ref: order.trans_id,
				payment_id: referenceNo,
				raw_response: result,
				payment_gateway_response: {
					supplier_id: referenceNo,
					sub_supplier_id: refundRefNo,
					created: result.refund_date || '',
				},
			};
		} catch (error) {
			const message = error.response?.data?.message || error.message || 'CCAvenue refund failed';
			console.error('Error in CCAvenue seamless refund:', message);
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
	 * CCAvenue exposes no per-refund read endpoint, so this reports the
	 * order-level refund state from the orderLookup API. Every lookup failure and
	 * every unknown status maps to pending, never failed — a poll must not be able
	 * to declare a live refund dead.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document.
	 * @param {object} credential - Merchant CCAvenue credential.
	 * @param {string} refundId - Local refund reference (informational only).
	 * @returns {Promise<object>} { success, pending, data: { status, status_code, refundid, raw_response } }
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
			const status = this._mapRefundStatus(rawStatus);
			return {
				success: true,
				pending: status === 'REFUND_PENDING',
				data: { status, status_code: rawStatus, refundid: refundId, raw_response: apiStatus.result },
			};
		} catch (error) {
			console.error('Error in CCAvenue seamless refundStatus:', error.message);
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
	 * asynchronously, so this reads the orderLookup API and writes the resolved
	 * status back to each pending refund record and to the order.
	 *
	 * Three constraints make this safe, all of them consequences of CCAvenue
	 * reporting refunds only at ORDER level:
	 *  - only REFUND_PENDING records are reconciled. A REFUND_FAILED record is
	 *    left alone: a second refund on the same order flips the order status to
	 *    'Refunded', which would otherwise resurrect the declined record and
	 *    double-count `refunded_amount`.
	 *  - PARTIAL_REFUNDED stays pending — there is no way to tell which record a
	 *    partial amount belongs to, so nothing is guessed.
	 *  - 'Shipped' never means refunded (see _mapRefundStatus).
	 *
	 * Amounts are never inferred from the order status: `refunded_amount` is
	 * incremented from the refund record's own amount, and only by the poll that
	 * actually transitions the record, so a racing status check cannot double-count.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order the refunds belong to.
	 * @param {object} credential - Merchant CCAvenue credential.
	 * @param {object} [statusResp] - Already-fetched orderLookup result, if any.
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

			// CCAvenue's word EXACTLY as it sent it — see the identical note in the
			// non-seamless client. This becomes the record's `acquirer_status` and then
			// the order's `status_code`, which order/service.js resolves with an EXACT
			// compare against `status_mapping.aqcode`. Upper-casing it made a captured
			// order report 'SUCCESSFUL', matching no mapping row, so a live API success
			// left the order stuck. Normalise for comparison, never for the reported value.
			const rawStatus = String(result?.order_status || '').trim();
			// _mapRefundStatus upper-cases internally, so the original casing is safe here.
			const resolvedStatus = this._mapRefundStatus(rawStatus);
			const refundObjects = await Refund.find({ trans_id: order.trans_id });

			const updatedRefunds = [];
			for (const obj of refundObjects) {
				const current = typeof obj.toObject === 'function' ? obj.toObject() : { ...obj };

				// Anything that is not pending is left exactly as it is — including
				// REFUND_FAILED, which an order-level 'Refunded' from a *different*
				// refund would otherwise wrongly revive.
				if (current.status !== 'REFUND_PENDING') {
					updatedRefunds.push({ ...current, acquirer_status: rawStatus });
					continue;
				}

				// PARTIAL_REFUNDED and every unknown status resolve to REFUND_PENDING and
				// land here, so the record simply stays pending for the next poll.
				if (resolvedStatus === 'REFUND_PENDING' || resolvedStatus === 'PARTIAL_REFUNDED') {
					updatedRefunds.push({ ...current, acquirer_status: rawStatus });
					continue;
				}

				if (resolvedStatus === 'REFUNDED') {
					// Flip the record first — the status-guarded update is the idempotency
					// lock, so only the poll that actually transitions it increments the
					// order's refunded_amount.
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
				// sit pending forever.
				await Refund.updateOne({ _id: current._id, status: 'REFUND_PENDING' }, { status: 'REFUND_FAILED' });
				if (String(order.status || '').toUpperCase() !== 'REFUND_FAILED') {
					await Order.updateOne({ _id: order._id }, { status: 'REFUND_FAILED' });
				}
				updatedRefunds.push({ ...current, status: 'REFUND_FAILED', acquirer_status: rawStatus });
			}

			return { success: true, refunds: updatedRefunds };
		} catch (error) {
			console.error('Error in fetchAndUpdateRefunds (CCAvenue SL):', error.message);
			return { success: false, refunds: [], error: error.message || 'Error processing refund update' };
		}
	}

	/**
	 * Verifies and normalises a CCAvenue server-to-server notification.
	 *
	 * CCAvenue posts the same AES-encrypted payload it uses for the browser
	 * redirect (`encResp`), so key selection is all that stands in for a
	 * signature. Note that the scheme has no MAC and a fixed IV: a successful
	 * decrypt proves which working key fits, NOT that the payload is authentic.
	 * Treat webhook data as a trigger to re-read statusCheck, never as truth. A
	 * payload that fails to decrypt is rejected and never updates an order.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} webhookData - Envelope: { body, headers, rawBody, credential }.
	 * @param {object} credential - Contains { WORKING_KEY } and/or { WORKING_KEYS }.
	 * @returns {Promise<object>} { success, verified, transaction_id, data } | { success: false, verified: false, message }
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const body = webhookData?.body || webhookData || {};
			const encResp = ENC_RESPONSE_KEYS.map((key) => body[key]).find(Boolean);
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

			const statusResp = decryptWithCandidateKeys(encResp, candidateKeys);
			if (!statusResp) {
				// Undecryptable under every candidate working key — treat as unverified
				// rather than surfacing a partially-parsed payload.
				return { success: false, verified: false, message: 'CCAvenue webhook payload failed verification' };
			}

			const trackingId = resolveTrackingId(statusResp);
			return {
				// The callback vocabulary says 'Success', but a webhook body is not the only
				// thing that lands here, and the tracker/lookup words are 'Successful' /
				// 'Shipped' — the shared helper is the single authority on all three.
				success: isCcavenuePaymentSuccess(statusResp),
				verified: true,
				// The reference is stored on the order as acquirer_transaction_id, which is
				// how the shared dispatcher resolves the order; order_id (our
				// merchant_order_token) is carried as payment_ref for the fallback. It is
				// `tracking_id` on a callback body and `reference_no` on an API one.
				transaction_id: trackingId,
				data: {
					status_code: statusResp.order_status,
					// `order_id` is the callback field and is the expected one here, but a
					// webhook that speaks the API vocabulary would send `order_no` instead.
					payment_ref: this._resolpayflowmentRef(statusResp, {}),
					payment_id: trackingId,
					raw_response: statusResp,
					...(!isCcavenuePaymentSuccess(statusResp) &&
						!isCcavenuePaymentPending(statusResp) &&
						CCAVENUE_FAILURE_STATUSES.includes(statusResp.order_status)
						? toStatusFailureFields(classifyCcavenueFailure(statusResp))
						: {}),
				},
			};
		} catch (error) {
			console.error('CCAvenue seamless webhook error:', error.message);
			return { success: false, verified: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Resolves the seamless transaction endpoint and pins the seamless command on
	 * it. `command` is set (not appended) so a credential URL that already carries
	 * the hosted-page command cannot silently send card data down the hosted path.
	 * @param {object} credential - Contains { SEAMLESS_URL, TRANSACTION_URL, URL }.
	 * @returns {string} Absolute transaction URL, or '' when underivable.
	 */
	_resolveTransactionUrl(credential = {}) {
		const base = credential.SEAMLESS_URL || credential.TRANSACTION_URL || credential.URL;
		if (!base) {
			return '';
		}
		try {
			const url = new URL(base);
			url.searchParams.set('command', SEAMLESS_COMMAND);
			return url.toString();
		} catch (_urlErr) {
			// Returning '' makes createOrder fail loudly as a configuration error rather
			// than posting card data at a guessed host.
			return '';
		}
	}

	/**
	 * Builds the plaintext seamless payload: the same order fields the hosted
	 * hand-off sends, plus the card block and rail selector. Card field names
	 * follow CCAvenue's seamless/direct integration spec (see CARD_FIELDS);
	 * values are escaped on serialisation (serializeCheckoutPayload), so a
	 * shopper's '&' or '=' cannot split the payload into bogus fields.
	 * @param {object} order - Order document.
	 * @param {object} credential - Contains { MERCHANT_ID }.
	 * @param {object} cardDetails - order.payment_method_details.card_details.
	 * @param {string} cardNumber - Whitespace-stripped card number.
	 * @returns {object} Flat payload for serializeCheckoutPayload + encryptAES.
	 */
	_buildSeamlessPayload(order, credential, cardDetails, cardNumber) {
		const billingAddress = order.billing_details
			? `${order.billing_details.address.line1} ${order.billing_details.address.line2}`
			: '';
		const { expiryMonth, expiryYear } = parseExpiry(cardDetails.exp_date);
		const isDebit = String(cardDetails.card_type || '').toUpperCase() === 'DEBIT';
		const callbackUrl = `${appUrl}/core/payment/response/${order._id}`;

		return {
			merchant_id: credential.MERCHANT_ID,
			promo_code: order.coupon_code ? order.coupon_code : '',
			// Registered as CCAvenue's order_no — statusCheck queries it as trans_id, so
			// this is what pairs the two (see _buildStatusLookups).
			order_id: order.trans_id,
			currency: order.curr_code,
			amount: Number(order.amount),
			// The ACS returns the shopper to OUR callback, which then runs statusCheck.
			redirect_url: callbackUrl,
			cancel_url: callbackUrl,
			language: 'EN',
			merchant_param1: order.desc,
			merchant_param2: order.ord_title,
			billing_name: order.billing_details ? order.billing_details.name : '',
			billing_address: billingAddress,
			billing_city: order.billing_details ? order.billing_details.address.city : '',
			billing_state: '',
			billing_zip: '',
			billing_country: order.billing_details ? order.billing_details.address.country : '',
			billing_tel: order.billing_details ? order.billing_details.phone : '',
			billing_email: order.billing_details ? order.billing_details.email : '',
			// --- card block (field names per CCAvenue's seamless/direct spec) ---
			[CARD_FIELDS.paymentOption]: isDebit ? PAYMENT_OPTION_DEBIT_CARD : PAYMENT_OPTION_CREDIT_CARD,
			[CARD_FIELDS.cardName]: cardDetails.card_holder_name || '',
			[CARD_FIELDS.cardNumber]: cardNumber,
			[CARD_FIELDS.expiryMonth]: expiryMonth,
			[CARD_FIELDS.expiryYear]: expiryYear,
			[CARD_FIELDS.cvv]: cardDetails.card_cvv,
			// CCAvenue derives the issuer from the BIN when this is blank.
			[CARD_FIELDS.issuingBank]: '',
			data_accept: DATA_ACCEPT_VALUE,
		};
	}

	/**
	 * Classifies a seamless S2S reply body into one of the shapes CCAvenue can
	 * return, without assuming which one arrives.
	 *
	 * - `html`     an ACS/3DS document (or any HTML) to relay to the browser.
	 * - `redirect` a bare absolute URL to send the browser to.
	 * - `result`   a readable CCAvenue result payload (plain `key=value`, or an
	 *              `encResp` decrypted with the working key), i.e. a synchronous
	 *              approval or decline.
	 * - `unknown`  anything else; the caller declines rather than guessing.
	 * @param {string|object} responseData - Raw axios response body.
	 * @param {string} workingKey - Merchant working key, for an encrypted result.
	 * @returns {{ kind: string, html?: string, redirectUrl?: string, result?: object, message?: string, snippet?: string }}
	 */
	_interpretResponse(responseData, workingKey) {
		if (responseData == null || responseData === '') {
			return { kind: 'unknown', message: 'Empty response from CCAvenue' };
		}

		// Already-parsed JSON (an error path on some CCAvenue deployments).
		if (typeof responseData === 'object') {
			const encResp = ENC_RESPONSE_KEYS.map((key) => responseData[key]).find(Boolean);
			const decrypted = encResp ? this._decryptResult(encResp, workingKey) : null;
			if (decrypted) {
				return { kind: 'result', result: decrypted };
			}
			if (responseData.order_status || responseData.order_id) {
				return { kind: 'result', result: responseData };
			}
			return {
				kind: 'unknown',
				message: responseData.message || responseData.error_desc || 'Unrecognised CCAvenue JSON response',
				snippet: JSON.stringify(responseData).slice(0, 500),
			};
		}

		const body = String(responseData).trim();

		if (HTML_BODY_PATTERN.test(body)) {
			// The documented frictionless outcome of the S2S post is an HTML page that
			// hands the encrypted result back (hidden form field or script value) on its
			// way to our redirect_url — so a readable encResp is a synchronous result,
			// looked for before the 3DS sniffing runs.
			const encResp = this._extractEncRespFromHtml(body);
			const decrypted = encResp ? this._decryptResult(encResp, workingKey) : null;
			if (decrypted) {
				return { kind: 'result', result: decrypted };
			}
			if (this._looksLike3dsChallenge(body)) {
				return { kind: 'html', html: body };
			}
			// HTML with nowhere to go — an error/info page, not a step-up. Falls through
			// to 'unknown', which declines rather than reporting a payment in progress.
			// The visible error text is surfaced so CCAvenue's real rejection reason
			// (bad access code, failed field validation, unapproved direct feature, …)
			// reaches the merchant instead of a generic message.
			const errorText = this._extractErrorMessage(body);
			return {
				kind: 'unknown',
				message: errorText
					? `CCAvenue returned an error page: ${errorText}`
					: 'CCAvenue returned an HTML page with no 3DS challenge target',
				snippet: body.slice(0, 500),
			};
		}
		if (ABSOLUTE_URL_PATTERN.test(body)) {
			return { kind: 'redirect', redirectUrl: body };
		}

		const parsed = queryStringToObject(body);
		const encResp = ENC_RESPONSE_KEYS.map((key) => parsed[key]).find(Boolean);
		const decrypted = encResp ? this._decryptResult(encResp, workingKey) : null;
		if (decrypted) {
			return { kind: 'result', result: decrypted };
		}
		if (parsed.order_status || parsed.order_id) {
			return { kind: 'result', result: parsed };
		}
		// A `key=value` body that carries a redirect target rather than a result.
		const redirectCandidate = parsed.redirect_url || parsed.acs_url || parsed.url;
		if (redirectCandidate && ABSOLUTE_URL_PATTERN.test(redirectCandidate)) {
			return { kind: 'redirect', redirectUrl: redirectCandidate };
		}

		return {
			kind: 'unknown',
			message: parsed.error_desc || parsed.status_message || 'Unrecognised CCAvenue seamless response',
			// Bounded: the body may be an entire document, and it is stored on the order.
			snippet: body.slice(0, 500),
		};
	}

	/**
	 * Decides whether an HTML reply is a genuine 3DS step-up rather than an error
	 * or informational page.
	 *
	 * CCAvenue answers field-validation and access-code failures with HTML at HTTP
	 * 200, so "it is HTML" is not evidence of a challenge. A real step-up always
	 * has somewhere for the shopper to go, so positive evidence is required:
	 * a named 3DS protocol field, a form posting to an absolute URL, or a
	 * meta/script navigation to an absolute URL. Anything else is treated as
	 * unreadable and declined — an unverified integration must never strand a
	 * shopper on an acquirer error page while the order sits INPROGRESS.
	 * @param {string} html - The HTML body CCAvenue returned.
	 * @returns {boolean} True when the page can actually carry a challenge.
	 */
	_looksLike3dsChallenge(html) {
		return (
			THREE_DS_FIELD_PATTERN.test(html) ||
			THREE_DS_FORM_ACTION_PATTERN.test(html) ||
			THREE_DS_NAVIGATION_PATTERN.test(html) ||
			THREE_DS_IFRAME_PATTERN.test(html)
		);
	}

	/**
	 * Decrypts an `encResp` from the seamless reply into a CCAvenue result object.
	 * Returns null on a bad key or unreadable payload so the caller can fall
	 * through to the next shape instead of throwing mid-classification.
	 * @param {string} encResp - Hex ciphertext.
	 * @param {string} workingKey - Merchant working key.
	 * @returns {object|null} Parsed result, or null.
	 */
	_decryptResult(encResp, workingKey) {
		try {
			const parsed = queryStringToObject(decryptAES(encResp, workingKey));
			return parsed && (parsed.order_status || parsed.order_id) ? parsed : null;
		} catch (_decryptErr) {
			return null;
		}
	}

	/**
	 * Pulls CCAvenue's encrypted result out of an HTML reply, when the reply
	 * carries it as a form field or script value.
	 *
	 * The documented frictionless outcome of the seamless S2S post is an HTML
	 * page returning the shopper to `redirect_url` with the encrypted result — a
	 * hidden `<input name="encResp">`, a `<textarea>`, or a script assignment.
	 * Only `encResp` is ever read: `encRequest` (our own submitted payload) is
	 * deliberately ignored, so an error path that echoes the request back can
	 * never be decrypted into a plaintext PAN/CVV.
	 * @param {string} html - Raw HTML reply body.
	 * @returns {string} The encResp ciphertext, or '' when absent.
	 */
	_extractEncRespFromHtml(html) {
		const body = String(html || '');
		// Hidden input — `name` and `value` may appear in either order.
		const inputTag = body.match(/<input\b[^>]*\bname\s*=\s*["']encResp["'][^>]*>/i);
		const inputValue = inputTag && inputTag[0].match(/\bvalue\s*=\s*["']([^"']*)["']/i);
		if (inputValue) {
			return inputValue[1];
		}
		const textareaMatch = body.match(/<textarea\b[^>]*\bname\s*=\s*["']encResp["'][^>]*>([\s\S]*?)<\/textarea>/i);
		if (textareaMatch) {
			return textareaMatch[1].trim();
		}
		// Script/data assignment fallback: a long hex blob near `encResp`. The word
		// boundary keeps `encResponse` / `encRespField` identifiers from matching.
		const jsMatch = body.match(/encResp\b[\s\S]{0,120}?["']([0-9a-fA-F]{16,})["']/);
		return jsMatch ? jsMatch[1] : '';
	}

	/**
	 * Extracts the visible error text from an unrecognised HTML reply so the real
	 * CCAvenue rejection reason can be surfaced to the merchant.
	 *
	 * CCAvenue's error pages wrap the reason in furniture: a generic <title>
	 * ("Oops Transaction"), a bare numeric error code (10003), tracking-id chrome
	 * and a countdown note. Only the descriptive sentence — "Payment option is
	 * not allocated." — is the reason, so the shell is skipped and the first
	 * text that actually says something is kept.
	 * @param {string} html - Raw HTML reply body.
	 * @returns {string} Up to 160 chars of readable text, or '' when none found.
	 */
	_extractErrorMessage(html) {
		const body = String(html || '');
		const clean = (text) =>
			String(text || '')
				.replace(/<[^>]+>/g, '')
				.replace(/\s+/g, ' ')
				.trim();
		// CCAvenue's generic page shell — not a reason by itself.
		const genericTitle = /^(oops( transaction)?|error|transaction|payment|warning|failed)$/i;
		// Never a reason: bare error codes, tracking ids, countdown notes.
		const isReason = (text) => {
			if (/^\d+$/.test(text)) {
				return false;
			}
			if (/^(tracking id|you will be redirected|order id|ref(erence)? no|please wait)\b/i.test(text)) {
				return false;
			}
			return text.length > 2;
		};

		const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
		const headingTexts = [...body.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi)].map((match) => clean(match[1]));
		const candidates = [
			titleMatch ? clean(titleMatch[1]) : '',
			...headingTexts,
			titleMatch ? '' : clean(body.match(/<(?:strong|b)[^>]*>([\s\S]*?)<\/(?:strong|b)>/i)?.[1]),
			clean(body.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1]),
		].filter(Boolean);

		const reason = candidates.find((text) => !genericTitle.test(text) && isReason(text));
		return reason ? reason.slice(0, 160) : '';
	}

	/**
	 * Origin of the response actually served, used as the relayed document's
	 * <base href> so relative URLs inside an ACS page still resolve. Falls back to
	 * the request URL when axios exposes no final URL.
	 * @param {object} response - Axios response.
	 * @param {string} requestUrl - URL the request was sent to.
	 * @returns {string} Absolute origin, or '' when neither parses.
	 */
	_resolveResponseOrigin(response, requestUrl) {
		const finalUrl = response?.request?.res?.responseUrl || response?.config?.url || requestUrl;
		try {
			return new URL(finalUrl).origin;
		} catch (_urlErr) {
			return '';
		}
	}

	/**
	 * Pattern-A render response that relays CCAvenue's 3DS step-up to the shopper.
	 *
	 * `action_url` is OUR callback, not the ACS: the real target lives inside
	 * `form_fields`. That matters because the direct-card flow persists only
	 * `{ type, action_url, form, method }` to `seamless_orders`, so anything the
	 * view needs has to travel inside `form_fields`.
	 * @param {object} order - Order document.
	 * @param {object} interpreted - Result of _interpretResponse ('html' | 'redirect').
	 * @param {string} responseOrigin - Origin that served the relayed document.
	 * @returns {object} { success, render_type, render_data, acquirer_type, ... }
	 */
	_render3ds(order, interpreted, responseOrigin) {
		const html = interpreted.html || '';
		return {
			success: true,
			orderCreated: true,
			render_type: viewTypes.RENDER,
			acquirer_type: `${AcqName.ccavenue}_${Type.seamless}`,
			render_data: {
				view_name: 'ccavenue_3ds',
				action_url: `${appUrl}/core/payment/response/${order._id}`,
				method: 'POST',
				form_fields: {
					acquirerHtml: html,
					redirectUrl: interpreted.redirectUrl || '',
					redirectMethod: 'GET',
					baseHref: responseOrigin,
					// CCAvenue's ACS documents normally carry their own submit script;
					// only auto-submit when the relayed markup has none, so a form is
					// never posted twice.
					autoSubmit: !/<script[\s>]/i.test(html),
					returnUrl: `${appUrl}/core/payment/response/${order._id}`,
					orderId: String(order._id),
				},
			},
		};
	}

	/**
	 * Pattern-A response for a reply that needs no 3DS step-up — a frictionless
	 * approval, or a still-in-flight 'Initiated'/'Awaited'.
	 *
	 * No top-level `status` is set, so the order lands PENDING and the shopper is
	 * routed to our own callback, which resolves the payment through statusCheck —
	 * the authoritative source. That is deliberate for an unverified integration:
	 * the order is never marked CAPTURED off this reply alone, which is also why a
	 * pending result can safely share this path instead of being declined.
	 * @param {object} order - Order document.
	 * @param {object} result - Decrypted/parsed CCAvenue result.
	 * @returns {object} { success, data, acquirer_type, acquirer_transaction_id }
	 */
	_directSuccess(order, result) {
		// `tracking_id` on a callback-shaped reply, `reference_no` on an API-shaped one.
		const trackingId = resolveTrackingId(result);
		return {
			success: true,
			orderCreated: true,
			data: {
				status_code: result.order_status,
				acquirer_transaction_id: trackingId,
				payment_ref: result.order_id || order.merchant_order_token || order.trans_id,
				payment_id: trackingId,
				message: result.status_message || result.order_status || 'CCAvenue payment successful',
				raw_response: result,
			},
			acquirer_type: `${AcqName.ccavenue}_${Type.seamless}`,
			acquirer_transaction_id: trackingId,
		};
	}

	/**
	 * Pattern-A response for a synchronous CCAvenue decline, persisting the
	 * classified `failure_reason` first.
	 *
	 * No flat `failure_*` fields are returned: the generic layer only overwrites
	 * `failure_reason` when it sees them, and the richer object written here
	 * (code + action + raw) must not be clobbered.
	 * @param {object} order - Order document.
	 * @param {object} result - Decrypted/parsed CCAvenue result.
	 * @returns {Promise<object>} { success: false, message, data, render_type, render_data }
	 */
	async _syncDecline(order, result) {
		const failureInput = classifyCcavenueFailure(result);
		const message = failureInput.message || `CCAvenue payment ${result.order_status || 'declined'}`;
		await this._persistCreateOrderFailure(order, {
			...failureInput,
			// classifyCcavenueFailure returns AUTHORIZATION/3DS; both are truer than
			// CREATE_ORDER here, because CCAvenue did process the card.
			raw: {
				order_status: result.order_status || null,
				status_code: result.status_code || null,
				tracking_id: resolveTrackingId(result) || null,
			},
		});

		const trackingId = resolveTrackingId(result);
		return {
			success: false,
			message,
			data: {
				status_code: result.order_status,
				acquirer_transaction_id: trackingId,
				payment_ref: result.order_id || order.merchant_order_token || order.trans_id,
				payment_id: trackingId,
				message,
				raw_response: result,
			},
			acquirer_down: false,
			render_type: viewTypes.RENDER,
			render_data: {
				view_name: 'error',
				action_url: '',
				form_fields: {},
				method: 'GET',
				errormsg: message,
			},
		};
	}

	/**
	 * Pattern-A error response. `success` is false (never `status`) and
	 * `render_type` is `viewTypes.RENDER`, which is what the consumer in
	 * `order/service.js` actually gates and branches on.
	 * @param {string} message - Internal message for logs / merchant response.
	 * @param {string} errormsg - Shopper-facing text rendered by the error view.
	 * @returns {object} { success: false, message, acquirer_down, render_type, render_data }
	 */
	_renderError(message, errormsg) {
		return {
			success: false,
			message,
			// Overridden by the caller only when axios proved the request never left.
			acquirer_down: false,
			render_type: viewTypes.RENDER,
			render_data: {
				view_name: 'error',
				action_url: '',
				form_fields: {},
				method: 'GET',
				errormsg,
			},
		};
	}

	/**
	 * Maps a CCAvenue order-level status to an app-level refund status, guarding
	 * the shared mapper's treatment of 'Shipped'.
	 *
	 * In CCAvenue's vocabulary 'Shipped' means the payment settled — not that it
	 * was refunded — so it is forced to pending here. Everything else defers to
	 * the shared mapper, which already resolves unknown values to REFUND_PENDING.
	 * @param {string} status - Raw CCAvenue order_status / refund_status.
	 * @returns {string} REFUNDED | PARTIAL_REFUNDED | REFUND_FAILED | REFUND_PENDING
	 */
	_mapRefundStatus(status) {
		const normalised = String(status || '')
			.toUpperCase()
			.trim();
		if (NON_REFUND_ORDER_STATUSES.includes(normalised)) {
			return 'REFUND_PENDING';
		}
		return mapCcavenueRefundStatus(normalised);
	}

	/**
	 * The merchant-side order reference to report. The browser callback carries
	 * `order_id`; the orderLookup/orderStatusTracker APIs carry `order_no` instead
	 * (orderLookup also echoes `order_id`), so all are read before falling back to
	 * what we sent.
	 * @param {object} statusResp - Decrypted CCAvenue response.
	 * @param {object} order - Order document (may be empty on the webhook path).
	 * @returns {string} Merchant order reference.
	 */
	_resolpayflowmentRef(statusResp = {}, order = {}) {
		return statusResp.order_id || statusResp.order_no || order.merchant_order_token || order.trans_id || '';
	}

	/**
	 * Builds a `refund_ref_no` CCAvenue will accept: strictly alphanumeric, unique
	 * per attempt, and still traceable back to the order.
	 *
	 * Verified 2026-08-06: a reference containing `-` or `_` is rejected outright
	 * with `"Refund reference number should be alphanumeric."`, so a reference built
	 * by concatenating a hyphenated `trans_id` failed EVERY refund for a reason that
	 * pointed at the format rather than at the money. The unique suffix is allocated
	 * first and never truncated — it is what keeps a retry a distinct refund instead
	 * of a duplicate — and the order prefix absorbs whatever length is left.
	 * @param {object} order - Order document (uses `trans_id` for traceability).
	 * @returns {string} Alphanumeric reference, at most REFUND_REF_MAX_LENGTH long.
	 */
	_buildRefundRefNo(order) {
		const unique = sanitizeRefundRefNo(String(Date.now()), REFUND_REF_MAX_LENGTH);
		const prefix = sanitizeRefundRefNo(order?.trans_id, Math.max(0, REFUND_REF_MAX_LENGTH - unique.length));
		return `${prefix}${unique}`;
	}

	/**
	 * Whether CCAvenue actually rejected a `refundOrder` request.
	 *
	 * The observed reply carries only `{reason, refund_status}` — there is NO
	 * `status` field — so the old `String(result.status) !== '0'` test declined even
	 * an accepted refund. `refund_status: 1` is CCAvenue's rejection marker;
	 * `status` is honoured only when present.
	 *
	 * Rejection requires POSITIVE evidence, and the asymmetry is deliberate: a false
	 * failure invites the merchant to retry and refund real money twice, whereas a
	 * false accept only leaves the record REFUND_PENDING for reconciliation to
	 * resolve. So an envelope this cannot read is NOT reported as a failure.
	 * TODO(go-live): `refund_status: 0` was never observable in the sandbox (no paid
	 * order was refundable) — confirm it really is the accepted marker.
	 * @param {object} result - Decrypted Refund_Order_Result payload.
	 * @returns {boolean} True only when CCAvenue positively rejected the refund.
	 */
	_isRefundRejected(result) {
		const outerStatus = result?.status;
		if (outerStatus != null && outerStatus !== '') {
			return String(outerStatus) !== API_STATUS_OK;
		}
		const refundStatus = result?.refund_status;
		if (refundStatus != null && refundStatus !== '') {
			return Number(refundStatus) === REFUND_STATUS_REJECTED;
		}
		return false;
	}

	/**
	 * Step code the axios logger should record for an orderLookup reply.
	 * Pending is its own outcome so an in-flight order is never logged as a failed
	 * status check.
	 * @param {object} result - Decrypted Order_Status_Result payload.
	 * @returns {string} StepStatus value.
	 */
	_statusStepCode(result) {
		if (isCcavenuePaymentSuccess(result)) {
			return StepStatus.STATUS_SUCCESS;
		}
		if (isCcavenuePaymentPending(result)) {
			return StepStatus.PAYMENT_PENDING;
		}
		return StepStatus.STATUS_FAIL;
	}

	/**
	 * Queries orderLookup (the documented Order Lookup API) for this order,
	 * trying each known key in turn.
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
	 *
	 * NOTE(go-live): the integration kit documents orderLookup's payload as
	 * `{order_no}` only; accepting `reference_no` was verified on the sandbox
	 * (cross-checked 5/5 against orderStatusTracker) but should be re-confirmed on
	 * the live account. If a live account ever rejects a reference_no lookup with a
	 * hard error rather than "No Record Found", the fallback to order_no below is
	 * skipped — so re-verify before relying on reference_no-first for orderLookup.
	 * @param {object} order - Order document.
	 * @returns {Array<object>} DoWebTrans payloads to try in order.
	 */
	_buildStatusLookups(order = {}) {
		const lookups = [];
		const referenceNo = resolveReferenceNo(order);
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
	 * Runs one orderLookup query and validates the result envelope.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Order document.
	 * @param {object} credential - Merchant CCAvenue credential.
	 * @param {object} payload - The single lookup key, e.g. `{ reference_no }` or
	 *   `{ order_no }` (order_no is the key the Order Lookup API documents).
	 * @returns {Promise<object>} { success, result, error, code, source }
	 */
	async _lookupOrderStatus(reqId, order, credential, payload) {
		try {
			const apiResult = await callDoWebTrans(reqId, order, credential, {
				command: COMMAND_ORDER_LOOKUP,
				envelopeKey: ORDER_STATUS_ENVELOPE,
				step: Steps.statusCheck,
				mode: Type.seamless,
				payload,
				// `order_bank_response` is deliberately not consulted: it is prose
				// ('Transaction is Successful' on a paid order), never CCAvenue's status
				// vocabulary, so an equality test against 'Success' could never fire.
				// `order_status` through the shared helpers is the only authority.
				evaluateResponse: (result) => ({ customStatusCode: this._statusStepCode(result) }),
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
			console.error('Error in CCAvenue seamless _lookupOrderStatus:', message);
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
	 * @param {object} statusResp - orderLookup result already in hand.
	 * @returns {Promise<string>} Status code to report, or ''.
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

		// Seamless has no callback payload to distinguish from an API result — the
		// API is the only source — so the fetched result is always reusable as-is.
		const updatedRefund = await this.fetchAndUpdateRefunds(reqId, order, credential, statusResp);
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
	 * Persists a `failure_reason`-only update for a createOrder failure.
	 *
	 * Unlike the non-seamless client, which hardcodes OUR_END/CREATE_ORDER because
	 * its createOrder never touches the network, this flow does post to CCAvenue —
	 * so the caller passes the classified source and step. Additive: no status
	 * write, and a DB error never breaks the payment flow.
	 * @param {object} order - Order document (needs `_id`).
	 * @param {{ source: string, code: string|number, message: string, step: string, raw?: object }} failure - Classified failure.
	 * @returns {Promise<void>}
	 */
	async _persistCreateOrderFailure(order, failure) {
		try {
			await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
		} catch (_dbErr) {
			console.error('Failed to persist CCAvenue seamless createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { CcavenueSeamlessClient };
