/**
 * @typedef {object} SimulateHint
 * Per-request instruction understood ONLY by the test suite's simulated gateways
 * (tests/fixtures/simulatedGateway; stored only when config.simulator.allowHints is true).
 * Real acquirers ignore it.
 * @property {'SUCCESS'|'FAILED'|'PENDING'|'TIMEOUT'} [outcome] forced outcome on every gateway
 * @property {Record<string, 'SUCCESS'|'FAILED'|'PENDING'|'TIMEOUT'>} [gateways] forced outcome per
 *           gateway code; wins over `outcome` (e.g. { sim_bravo: 'TIMEOUT', sim_alpha: 'SUCCESS' })
 * @property {string} [errorCode] GatewayErrorCode of a forced FAILED (default CARD_DECLINED)
 * @property {'SUCCESS'|'FAILED'} [pendingResolution] how a forced PENDING resolves later (default SUCCESS)
 * @property {number} [pendingResolveMs] delay before a PENDING resolves (default: gateway setting)
 * @property {boolean} [timeoutCompletes] a forced TIMEOUT was actually processed by the gateway
 *           ("late success" that must be found and voided; default false)
 */

/**
 * @typedef {object} GatewayError
 * @property {string} code     GatewayErrorCode
 * @property {string} message  human readable
 */

/**
 * @typedef {object} GatewayResult
 * The normalized result of EVERY gateway call. Clients never throw for gateway-level failures:
 * they return outcome FAILED or TIMEOUT.
 * @property {'SUCCESS'|'FAILED'|'PENDING'|'TIMEOUT'} outcome GatewayOutcome
 * @property {'AUTHORIZE'|'CAPTURE'|'VOID'|'REFUND'|'FETCH_STATUS'|'FETCH_REFUND_STATUS'} operation
 * @property {string} gatewayCode
 * @property {boolean} retryable        true when another gateway may succeed (drives fallback);
 *                                      always false for SUCCESS and PENDING, always true for TIMEOUT
 * @property {string|null} gatewayRef   the gateway's payment id; null when the gateway never
 *                                      registered the payment (retryable failures, timeouts)
 * @property {string|null} gatewayRefundRef the gateway's refund id (refund operations)
 * @property {string|null} gatewayStatus    GatewayTxnStatus on the gateway's side after the call
 * @property {number|null} amount       minor units the call was about
 * @property {number|null} fee          gateway fee in minor units; set whenever gatewayStatus is CAPTURED
 * @property {GatewayError|null} error  set for FAILED and TIMEOUT
 * @property {number} latencyMs         time the gateway took
 * @property {NextAction|null} nextAction what the customer must do to finish a PENDING payment
 *                                      (e.g. pay on the hosted checkout page); null otherwise
 * @property {object} raw               gateway-native response body (opaque outside the client)
 */

/**
 * @typedef {object} NextAction
 * @property {'hosted_checkout'|'redirect'} type hosted_checkout = the customer pays on PayFlow's
 *           hosted checkout page (GET /checkout/:paymentId); the payment service turns it into
 *           `{ type: 'redirect', url, expiresAt }` with a short-lived signed link
 * @property {string} [url]   redirect only: where to send the customer
 */

/**
 * @typedef {object} GatewayConfigurationStatus
 * @property {boolean} configured  false = the client cannot make calls (no / refused credentials)
 * @property {string} status       'configured' | 'not configured' | 'refused: ...'
 * @property {string|null} [mode]  e.g. 'test'
 * @property {string|null} [reason] why it is not configured (never contains a secret)
 */

/**
 * @typedef {object} CredentialField
 * One credential a merchant's account needs for this acquirer. The staff panel builds its form from
 * these; public values are stored and shown in plain text, secret ones are encrypted and only
 * their last 4 characters are ever shown.
 * @property {string} key        field name, e.g. 'keyId'
 * @property {string} label      shown in the panel, e.g. 'Key ID'
 * @property {boolean} secret    true = encrypted at rest, never returned by any API
 * @property {boolean} required
 * @property {string} [pattern]  regular expression source the value must match
 * @property {string} [help]     one line of guidance shown under the input
 */

/**
 * @typedef {object} CredentialIssue
 * A value of a merchant's credentials the acquirer refuses before any call (answered
 * 400 VALIDATION_ERROR by the gateway credentials API). The message never contains a secret.
 * @property {string} path     the field key, e.g. 'keyId'
 * @property {string} message
 */

/**
 * @typedef {{ ok: true } | { ok: false, reason: 'REJECTED'|'UNREACHABLE', message: string }} CredentialVerification
 * The answer of verifyCredentials(). REJECTED = the acquirer refused the keys (Razorpay: 401 / 403);
 * UNREACHABLE = no usable answer (network error, timeout, 5xx, 429). `message` never contains a secret.
 */

/**
 * @typedef {object} CallbackMeta
 * Values of the inbound callback's HTTP headers the client declared in `callbackHeaders`.
 * @property {string|null} [eventId] the acquirer's event id header (Razorpay: X-Razorpay-Event-Id)
 */

/**
 * @typedef {object} TransactionSyncSummary
 * @property {number} payments  payment records refreshed in gateway_transactions
 * @property {number} refunds   refund records refreshed
 * @property {number} requests  API calls made
 */

/**
 * @typedef {object} AuthorizeRequest
 * @property {string} paymentId
 * @property {string} attemptId   idempotency handle: the same attemptId never charges twice
 * @property {string} merchantId
 * @property {number} amount      minor units
 * @property {string} currency
 * @property {string} method      PaymentMethod
 * @property {object} [methodDetails] { cardNetwork, cardLast4, upiVpa, bankCode, walletProvider }
 * @property {boolean} capture    true = authorize and capture in one call (captureMode auto)
 * @property {SimulateHint|null} [simulate]
 */

/**
 * @typedef {object} CaptureRequest
 * @property {string} paymentId
 * @property {string} merchantId
 * @property {string} gatewayRef
 * @property {number} amount      minor units, <= authorized amount
 * @property {string} currency
 * @property {SimulateHint|null} [simulate]
 */

/**
 * @typedef {object} VoidRequest
 * @property {string} paymentId
 * @property {string} merchantId
 * @property {string} gatewayRef
 * @property {string} currency
 * @property {SimulateHint|null} [simulate]
 */

/**
 * @typedef {object} RefundRequest
 * @property {string} paymentId
 * @property {string} refundId    idempotency handle: the same refundId never refunds twice
 * @property {string} merchantId
 * @property {string} gatewayRef  the payment being refunded
 * @property {number} amount      minor units
 * @property {string} currency
 * @property {string|null} [reason]
 * @property {SimulateHint|null} [simulate]
 */

/**
 * @typedef {object} FetchStatusRequest  the first identifier that is present is used
 * @property {string} [gatewayRef]
 * @property {string} [attemptId]
 * @property {string} [paymentId]
 */

/**
 * @typedef {object} FetchRefundStatusRequest  the first identifier that is present is used
 * @property {string} [gatewayRefundRef]
 * @property {string} [refundId]
 * @property {string} [gatewayRef]  the refunded payment (lets a client look the refund up by refundId)
 * @property {string} [paymentId]
 */

/**
 * @typedef {object} GatewayHealth
 * @property {boolean} healthy
 * @property {number} latencyMs
 * @property {string|null} error
 */

/**
 * @typedef {object} NormalizedGatewayEvent
 * A gateway callback after the client parsed its native body.
 * @property {string} gatewayCode
 * @property {string} eventId        the gateway's event id; stable across redeliveries (dedupe key)
 * @property {string} type           GatewayCallbackTypes value
 * @property {string} gatewayRef
 * @property {string|null} gatewayRefundRef
 * @property {string|null} paymentId PayFlow payment id echoed by the gateway
 * @property {string|null} refundId  PayFlow refund id echoed by the gateway
 * @property {number} amount         minor units
 * @property {number|null} fee       gateway fee, for payment.captured
 * @property {GatewayError|null} error for *.failed
 * @property {string} occurredAt     ISO-8601
 * @property {object} raw            parsed native body
 */

/**
 * Contract every acquirer client implements (how to onboard one: docs/ACQUIRERS.md). One class
 * per acquirer in `gateways/<code>/index.js`, registered in RegisterGateways.js and resolved at
 * runtime with `GatewayFactory.getClient(gatewayCode)`. The worked example is the Razorpay client
 * (`gateways/razorpay/`).
 *
 * Rules for implementations:
 *  - never throw for gateway-level failures: return a GatewayResult with outcome FAILED / TIMEOUT
 *    built with buildGatewayResult(); `retryable` true only when ANOTHER gateway may succeed
 *    (outage, rate limit, technical error) - a decline is never retryable
 *  - an unknown outcome (timeout after the request was sent) is TIMEOUT, never FAILED: the
 *    payment jobs then ask `fetchStatus` and never charge twice
 *  - authorize is idempotent on attemptId, refund on refundId
 *  - write what the acquirer reports into `gateway_transactions` (gatewayTransactionDBO) - the
 *    external side for settlements and reconciliation
 *  - log every call with extraLogger(reqId, ...) (GATEWAY_REQUEST / GATEWAY_RESPONSE); never log
 *    credentials
 *
 * The methods below the abstract ones have working defaults; override what the acquirer needs.
 */
class IGatewayClient {
	constructor() {
		if (this.constructor === IGatewayClient) {
			throw new Error("Abstract classes can't be instantiated.");
		}
	}

	/** @returns {string} gateway code this client serves, e.g. 'razorpay' */
	get code() {
		throw new Error('Getter "code" must be implemented.');
	}

	/**
	 * Authorizes (and, with `request.capture`, captures) a payment.
	 * @param {string} reqId request id for logging
	 * @param {AuthorizeRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	// eslint-disable-next-line no-unused-vars
	async authorize(reqId, request) {
		throw new Error('Method "authorize()" must be implemented.');
	}

	/**
	 * Captures a previously authorized payment.
	 * @param {string} reqId
	 * @param {CaptureRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	// eslint-disable-next-line no-unused-vars
	async capture(reqId, request) {
		throw new Error('Method "capture()" must be implemented.');
	}

	/**
	 * Voids an authorization (or abandons a pending payment). Nothing is captured afterwards.
	 * @param {string} reqId
	 * @param {VoidRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	// eslint-disable-next-line no-unused-vars
	async voidPayment(reqId, request) {
		throw new Error('Method "voidPayment()" must be implemented.');
	}

	/**
	 * Refunds (part of) a captured payment.
	 * @param {string} reqId
	 * @param {RefundRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	// eslint-disable-next-line no-unused-vars
	async refund(reqId, request) {
		throw new Error('Method "refund()" must be implemented.');
	}

	/**
	 * Asks the gateway for the current state of a payment (pending resolution, timeout resolution).
	 * @param {string} reqId
	 * @param {FetchStatusRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	// eslint-disable-next-line no-unused-vars
	async fetchStatus(reqId, request) {
		throw new Error('Method "fetchStatus()" must be implemented.');
	}

	/**
	 * Asks the gateway for the current state of a refund.
	 * @param {string} reqId
	 * @param {FetchRefundStatusRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	// eslint-disable-next-line no-unused-vars
	async fetchRefundStatus(reqId, request) {
		throw new Error('Method "fetchRefundStatus()" must be implemented.');
	}

	/**
	 * Cheap liveness probe used by the health-check job.
	 * @param {string} reqId
	 * @returns {Promise<GatewayHealth>}
	 */
	// eslint-disable-next-line no-unused-vars
	async healthCheck(reqId) {
		throw new Error('Method "healthCheck()" must be implemented.');
	}

	/**
	 * Proves that a merchant's credentials authenticate, with one cheap authenticated READ call
	 * made with THOSE credentials (not the client's own). Called by the gateway credentials API
	 * before anything is saved. Never throws for acquirer-level problems.
	 * @param {string} reqId request id for logging
	 * @param {Record<string, string>} credentials every field of `credentialFields` (public and secret)
	 * @returns {Promise<CredentialVerification>}
	 */
	// eslint-disable-next-line no-unused-vars
	async verifyCredentials(reqId, credentials) {
		throw new Error('Method "verifyCredentials()" must be implemented.');
	}

	/**
	 * Verifies the signature of an inbound callback.
	 * @param {string} rawBody exact bytes received
	 * @param {string|undefined|null} signatureHeader value of the X-Gateway-Signature header
	 * @returns {boolean}
	 */
	// eslint-disable-next-line no-unused-vars
	verifyCallback(rawBody, signatureHeader) {
		throw new Error('Method "verifyCallback()" must be implemented.');
	}

	/**
	 * Parses the gateway-native callback body into the normalized event. An event the client does
	 * not support keeps a `type` outside GatewayCallbackTypes (e.g. 'razorpay.payment.dispute.created'):
	 * it is stored and answered IGNORED, so the acquirer does not redeliver it.
	 * @param {string} rawBody
	 * @param {CallbackMeta} [meta] header values declared in `callbackHeaders`
	 * @returns {NormalizedGatewayEvent}
	 * @throws {Error} when the body cannot be parsed
	 */
	// eslint-disable-next-line no-unused-vars
	parseCallback(rawBody, meta) {
		throw new Error('Method "parseCallback()" must be implemented.');
	}

	/* ------------------------------------------------- optional, with defaults */

	/**
	 * The credentials each merchant supplies for its own account with this acquirer (spec §8;
	 * stored per merchant in merchant_gateway_credentials). Default: none.
	 * @returns {CredentialField[]}
	 */
	static get credentialFields() {
		return [];
	}

	/**
	 * Acquirer rules on a merchant's credential values beyond each field's `required` / `pattern`
	 * (e.g. Razorpay refuses a live key id unless RAZORPAY_ALLOW_LIVE). Default: none.
	 * @param {Record<string, string>} values the values about to be saved
	 * @returns {CredentialIssue[]} empty when the values are acceptable
	 */
	// eslint-disable-next-line no-unused-vars
	static checkCredentials(values) {
		return [];
	}

	/**
	 * Whether the client has what it needs to make calls (credentials). A client that is not
	 * configured is rejected by routing (GATEWAY_NOT_CONFIGURED) and reported by /health.
	 * @returns {boolean}
	 */
	isConfigured() {
		return true;
	}

	/** @returns {GatewayConfigurationStatus} shown by GET /health (never contains a secret) */
	configurationStatus() {
		return { configured: this.isConfigured(), status: this.isConfigured() ? 'configured' : 'not configured' };
	}

	/**
	 * HTTP headers of an inbound callback (lowercase names): `signature` is passed to
	 * verifyCallback, `eventId` (optional) to parseCallback as `meta.eventId`.
	 * @returns {{ signature: string, eventId: string|null }}
	 */
	get callbackHeaders() {
		return { signature: 'x-gateway-signature', eventId: null };
	}

	/**
	 * true for acquirers whose redirect / hosted flows end in an AUTHORIZED payment that PayFlow
	 * must capture itself (Razorpay): when such a payment of a merchant in captureMode `auto`
	 * becomes AUTHORIZED through a callback or the checkout page, PayFlow captures it
	 * (job `payment.auto_capture`). false = the acquirer reports `payment.captured` on its own.
	 * @returns {boolean}
	 */
	get autoCaptureAfterAuthorization() {
		return false;
	}

	/**
	 * true when the acquirer can capture less than the authorized amount. false = it captures the
	 * full authorized amount only (Razorpay): the payment service refuses any other capture amount
	 * with 422 CAPTURE_AMOUNT_INVALID before the acquirer is called.
	 * @returns {boolean}
	 */
	get supportsPartialCapture() {
		return true;
	}

	/**
	 * Upper bound (ms) of one client operation, used by callGateway as its hard deadline. null =
	 * config.gateways.timeoutMs + grace. A client that makes several HTTP calls per operation
	 * declares its own.
	 * @returns {number|null}
	 */
	get operationTimeoutMs() {
		return null;
	}

	/**
	 * Called by the webhook module after a callback was verified and parsed, before it is applied:
	 * the place to write the acquirer's record into gateway_transactions. Must not throw for data
	 * it does not understand.
	 * @param {NormalizedGatewayEvent} event
	 * @returns {Promise<void>}
	 */
	// eslint-disable-next-line no-unused-vars
	async recordCallback(event) {
		return undefined;
	}

	/**
	 * Pulls the acquirer's payments and refunds of a period into gateway_transactions (the
	 * reconciliation source). Default: not supported (null) - reconciliation then compares
	 * against what the client wrote from responses and callbacks only.
	 * @param {string} reqId
	 * @param {{ from: Date, to: Date }} period
	 * @returns {Promise<TransactionSyncSummary|null>}
	 */
	// eslint-disable-next-line no-unused-vars
	async syncTransactions(reqId, period) {
		return null;
	}
}

module.exports = IGatewayClient;
