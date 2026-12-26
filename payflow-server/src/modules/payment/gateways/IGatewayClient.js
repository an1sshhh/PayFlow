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
 * @property {string|null} acquirerCode     the acquirer's own raw status / error code behind this
 *                                      answer (one of the client's `acquirerStatusCodes`, or a code
 *                                      the client does not know yet); null when the acquirer gave
 *                                      no answer (timeout, unreachable, PayFlow-side result). The
 *                                      payment flow looks it up in the gateway's status mapping.
 * @property {string|null} acquirerMessage  the acquirer's own text about the answer (e.g. a
 *                                      decline description); kept as the supplier message
 * @property {number|null} amount       minor units the call was about
 * @property {number|null} fee          gateway fee in minor units; set whenever gatewayStatus is CAPTURED
 * @property {GatewayError|null} error  set for FAILED and TIMEOUT
 * @property {number} latencyMs         time the gateway took
 * @property {NextAction|null} nextAction what the customer must do to finish a PENDING payment
 *                                      (e.g. pay on the hosted checkout page); null otherwise
 * @property {ReportedPaidMethod|null} paidMethod the method the customer paid with, when the
 *                                      acquirer's answer names it (null otherwise)
 * @property {object} raw               gateway-native response body (opaque outside the client)
 */

/**
 * @typedef {object} ReportedPaidMethod
 * The method a customer actually paid with, as the acquirer reported it, in PayFlow's keys but the
 * ACQUIRER'S codes (the payment flow maps bank / wallet codes back to master codes through the
 * gateway's services; docs/CONTRACT.md 8.8). Unknown parts are null.
 * @property {string|null} method          PaymentMethod (card | upi | netbanking | wallet); null when
 *                                         PayFlow has no name for the acquirer's method
 * @property {string|null} acquirerMethod  the acquirer's own method name (e.g. 'emi', 'paylater')
 * @property {string|null} bankCode        the acquirer's bank code (netbanking)
 * @property {string|null} walletCode      the acquirer's wallet code
 * @property {string|null} cardNetwork     upper-case network: VISA | MASTERCARD | RUPAY | AMEX | DINERS
 *                                         | MAESTRO | JCB | other upper-cased names
 * @property {string|null} cardType        CREDIT | DEBIT | PREPAID
 */

/**
 * @typedef {object} AllowedCheckoutRow
 * @property {string} code         payment-method master code (e.g. 'ICICI')
 * @property {string} name         master name
 * @property {string} acquirerCode the gateway's code for it: the services row's acquirerCode, else
 *                                 the client's defaultAcquirerCode(), else the master code
 */

/**
 * @typedef {object} AllowedCheckoutMethods
 * What the hosted checkout may offer for one payment (docs/CONTRACT.md 8.8): the merchant's payment
 * methods x the gateway's services (enabled, selected and active rows) x the payment's declared
 * method. Never empty when passed to checkoutMethodConfig (an empty result is not restricted).
 * @property {string[]} methods    PaymentMethod values, in the order card, upi, netbanking, wallet
 * @property {AllowedCheckoutRow[]} banks    netbanking banks (empty unless methods has netbanking)
 * @property {AllowedCheckoutRow[]} wallets  wallets (empty unless methods has wallet)
 */

/**
 * @typedef {object} NextAction
 * @property {'hosted_checkout'|'redirect'} type hosted_checkout = the customer pays on PayFlow's
 *           hosted checkout page (GET /checkout/:paymentId); the payment service turns it into
 *           `{ type: 'redirect', url, expiresAt }` with a short-lived signed link. redirect = the
 *           customer pays on the acquirer's own page and comes back to AuthorizeRequest.returnUrl.
 *           Any other type (or a redirect without a url) is refused: the attempt is reversed and
 *           the payment fails
 * @property {string} [url]   redirect only: where to send the customer
 */

/**
 * @typedef {object} CheckoutPageRequest
 * @property {object} payment      lean payment (PENDING)
 * @property {string|null} merchantName shown to the customer
 * @property {object} restriction  answer of checkoutMethodConfig() ({} = not restricted)
 */

/**
 * @typedef {object} CheckoutPage
 * What the hosted checkout page needs to show the acquirer's own payment form. Public values only.
 * @property {boolean} testMode    shows the "no real money moves" badge
 * @property {object} data         passed to the acquirer's partial as `acquirer`
 * @property {{ script?: string[], style?: string[], img?: string[], font?: string[], frame?: string[],
 *             connect?: string[], form?: string[] }} csp origins the page may use, per directive;
 *             everything else stays blocked
 */

/**
 * @typedef {object} CheckoutCompletion
 * The answer of verifyCheckoutCompletion():
 *   { ok: true, event }                    proven: a payment.authorized / payment.captured event with
 *                                          `amount` AND `currency` as the acquirer reports them
 *   { ok: false, rejected: { code, message, details } }  not proven (400 page, nothing changes); code
 *                                          CHECKOUT_SIGNATURE_INVALID or CHECKOUT_MISMATCH, message
 *                                          is shown to the customer, details are only logged
 *   { ok: false, unreadable: { code, message } }  genuine, but the acquirer cannot be read right now:
 *                                          the page says so and the status poll finishes the payment
 * @property {boolean} ok
 * @property {NormalizedGatewayEvent} [event]
 * @property {{ code: string, message: string, details?: object }} [rejected]
 * @property {{ code: string, message: string }} [unreadable]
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
 * 400 VALIDATION_ERROR by the merchant acquirers API). The message never contains a secret.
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
 * @property {Record<string, string|null>} [headers] the headers declared in `callbackHeaders.extra`,
 *           by lowercase name (null = not sent)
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
 * @property {string} [returnUrl] where the acquirer's own page sends the customer back: PayFlow's
 *           signed return route (GET or POST /checkout/:paymentId/return), never the merchant's URL
 * @property {{ name?: string, email?: string, phone?: string }} [customer] personal data: never log it
 * @property {string|null} [description]
 * @property {string|null} [orderId] the merchant's own order reference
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
 * @typedef {object} AcquirerStatusCode
 * One raw code an acquirer reports (a payment / refund status or an error code).
 * @property {string} code         exactly as the acquirer sends it
 * @property {string} description  what it means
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
 * @property {string} [currency]     required on the event of a checkout completion
 * @property {number|null} fee       gateway fee, for payment.captured
 * @property {GatewayError|null} error for *.failed
 * @property {string|null} [acquirerCode]    the acquirer's raw status / error code (see GatewayResult)
 * @property {string|null} [acquirerMessage] the acquirer's own text about it
 * @property {ReportedPaidMethod|null} [paidMethod] the method the customer paid with (payment.* events)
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
 *  - an unknown outcome (timeout or crash after the request was sent) is TIMEOUT, never FAILED: the
 *    payment jobs then ask `fetchStatus` and never charge twice
 *  - authorize is idempotent on attemptId, refund on refundId
 *  - write what the acquirer reports into `gateway_transactions` (gatewayTransactionDBO) - the
 *    external side settlements are generated from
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
	 * made with THOSE credentials (not the client's own). Called by the merchant acquirers API
	 * before anything is saved. Never throws for acquirer-level problems.
	 * @param {string} reqId request id for logging
	 * @param {Record<string, string>} credentials the configured values (public and secret)
	 * @returns {Promise<CredentialVerification>}
	 */
	// eslint-disable-next-line no-unused-vars
	async verifyCredentials(reqId, credentials) {
		throw new Error('Method "verifyCredentials()" must be implemented.');
	}

	/**
	 * Verifies the signature of an inbound callback.
	 * @param {string} rawBody exact bytes received
	 * @param {string|undefined|null} signatureHeader value of the `callbackHeaders.signature` header
	 * @param {CallbackMeta} [meta] the other header values declared in `callbackHeaders`
	 * @returns {boolean}
	 */
	// eslint-disable-next-line no-unused-vars
	verifyCallback(rawBody, signatureHeader, meta) {
		throw new Error('Method "verifyCallback()" must be implemented.');
	}

	/**
	 * Parses the gateway-native callback body into the normalized event. An event the client does
	 * not support keeps a `type` outside GatewayCallbackTypes (e.g. 'payment.dispute.created'):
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

	/** Validate the storage policy of manually configured fields before they are saved. */
	// eslint-disable-next-line no-unused-vars
	static checkCredentialFields(fields) {
		return null;
	}

	/**
	 * Base URLs a merchant may pick in a configured `apiBaseUrl` field: only these may receive its
	 * credentials. Default: none, so the field cannot be configured.
	 * @returns {string[]}
	 */
	static get approvedBaseUrls() {
		return [];
	}

	/**
	 * Keys of credential fields that are always secret, whatever their stored definition says.
	 * @returns {string[]}
	 */
	static get secretCredentialFields() {
		return [];
	}

	/**
	 * The public credential values that say WHICH account this is (gateways/accountFingerprint.js).
	 * A change of any of them is a change of account. Never return a secret. Default: every public
	 * value. The fingerprint is stored on payments: changing the answer orphans the stored ones.
	 * @param {Record<string, string>} publicValues
	 * @returns {Record<string, string>}
	 */
	static accountIdentity(publicValues) {
		return publicValues;
	}

	/**
	 * The raw status / error codes this acquirer reports, for the panel's gateway status mapping
	 * (GET /core/gateways/integrations): each acquirer code can be mapped onto a platform status
	 * code. Default: none.
	 * @returns {AcquirerStatusCode[]}
	 */
	static get acquirerStatusCodes() {
		return [];
	}

	/**
	 * The status mapping seeded for this acquirer at boot when its gateway has none yet
	 * (`ensureDefaultStatusMappings`): one `{ acquirerCode, statusCode }` per acquirer code, where
	 * statusCode is one of the default status codes (named after the payment / refund status they
	 * stand for). It must reproduce what the client's own outcomes already mean, so that nothing
	 * changes until an admin edits the mapping. Default: none.
	 * @returns {{ acquirerCode: string, statusCode: string }[]}
	 */
	static get defaultStatusMapping() {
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
	 * true when every merchant brings its own account:
	 * merchant-scoped calls then go through a client built for that merchant (`withCredentials`),
	 * and the registered instance itself is only the platform-level one (optional platform keys:
	 * health probe). Routing treats such a gateway as configured; whether a
	 * merchant can use it is decided by its acquirer entry (NO_MERCHANT_ACQUIRER).
	 * @returns {boolean}
	 */
	get usesMerchantCredentials() {
		return false;
	}

	/**
	 * true for the generic client of an acquirer created at runtime (`POST /core/gateways`,
	 * gateways/credentialsOnly): it only carries credential field definitions and merchants' values,
	 * and has no integration. Such a client is never configured (`GatewayFactory.isConfigured`), so
	 * it is never routed, probed or synced, and its merchant entries are stored unverified.
	 * A client with a real integration keeps the default.
	 * @returns {boolean}
	 */
	get credentialsOnly() {
		return false;
	}

	/**
	 * A client that talks to the acquirer with ONE merchant's account. Called by the merchant client
	 * resolver (`gateways/merchantClients.js`, which caches the result per merchant and gateway and
	 * drops it when the merchant's acquirer entry changes) with the decrypted values of the
	 * merchant's acquirer entry. The returned instance must keep the secrets out of every
	 * enumerable property, log line and result. Default: the registered (shared) instance - right
	 * for a client without merchant credentials (nothing merchant specific to hold).
	 * Razorpay: a new RazorpayClient on the merchant's key id / key secret, with the
	 * registered instance's transport options.
	 * @param {Record<string, string>} credentials the configured values (public and secret)
	 * @param {{ merchantId: string, credentialId: string, fingerprint: string }} account which
	 *        account this is (non-secret; e.g. to tag gateway_transactions with the merchant)
	 * @returns {IGatewayClient}
	 */
	// eslint-disable-next-line no-unused-vars
	withCredentials(credentials, account) {
		return this;
	}

	/**
	 * Whether the client has what it needs to make calls (credentials). A client that is not
	 * configured is rejected by routing (GATEWAY_NOT_CONFIGURED) and reported by /health - unless
	 * it `usesMerchantCredentials`: then this is about the platform keys of the registered instance
	 * (or the merchant's keys of an instance built by `withCredentials`).
	 * @returns {boolean}
	 */
	isConfigured() {
		return true;
	}

	/** @returns {GatewayConfigurationStatus} shown by GET /health (never contains a secret) */
	configurationStatus() {
		return { configured: this.isConfigured(), status: this.isConfigured() ? 'configured' : 'not configured' };
	}

	/** Clients that rely on polling can opt out of inbound callbacks. */
	get supportsCallbacks() {
		return true;
	}

	/**
	 * HTTP headers of an inbound callback (lowercase names): `signature` is passed to
	 * verifyCallback, `eventId` (optional) as `meta.eventId`, and `extra` (optional; e.g. a signed
	 * timestamp or nonce) as `meta.headers`. verifyCallback and parseCallback both get `meta`.
	 * @returns {{ signature: string, eventId: string|null, extra?: string[] }}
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
	 * true when the acquirer can still charge a payment PayFlow closed (FAILED / CANCELLED), e.g. an
	 * order that stays payable or a callback that got lost: PayFlow then asks fetchStatus every
	 * 5 minutes for 24 hours and reverses a charge it finds. false only when the acquirer guarantees
	 * that nothing is charged after voidPayment.
	 * @returns {boolean}
	 */
	get canChargeAfterClose() {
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
	 * The acquirer's own code of a bank / wallet master whose services row has no acquirerCode
	 * (docs/CONTRACT.md 8.8): lets an acquirer ship its code table for the seeded masters instead of
	 * every admin typing it in. An explicit acquirerCode on the gateway's services always wins.
	 * Default: none (the master code is used as is). STATIC (class-level data): read for a payment
	 * through `GatewayFactory.clientClass(code)`, never through a client instance. A subclass
	 * overrides the static; the instance method only forwards to it.
	 * @param {'banks'|'wallets'} kind PaymentMethodKind
	 * @param {string} code master code, e.g. 'ICICI'
	 * @returns {string|null}
	 */
	// eslint-disable-next-line no-unused-vars
	static defaultAcquirerCode(kind, code) {
		return null;
	}

	/** Forwards to the class's static defaultAcquirerCode. */
	defaultAcquirerCode(kind, code) {
		return this.constructor.defaultAcquirerCode(kind, code);
	}

	/**
	 * Translates the methods the hosted checkout may offer for a payment into the acquirer's own
	 * checkout options (merged into what the checkout page passes to the acquirer's script). Called
	 * only with a non-empty AllowedCheckoutMethods. Default: null = the acquirer's page is opened
	 * without a restriction.
	 * Razorpay: Checkout `config.display` with one block of the allowed instruments and
	 * `preferences.show_default_blocks: false`.
	 * @param {AllowedCheckoutMethods} allowed
	 * @returns {object|null}
	 */
	// eslint-disable-next-line no-unused-vars
	checkoutMethodConfig(allowed) {
		return null;
	}

	/**
	 * Name of the acquirer's partial in views/checkout/acquirers/ when its customers pay on
	 * PayFlow's hosted page (`nextAction: hosted_checkout`). Such a client also implements
	 * hostedCheckoutPage() and verifyCheckoutCompletion(). Default: null = no hosted page. STATIC:
	 * read through `GatewayFactory.clientClass(code)`.
	 * @returns {string|null}
	 */
	static get checkoutView() {
		return null;
	}

	/**
	 * What the hosted page needs to show the acquirer's payment form for a PENDING payment.
	 * @param {CheckoutPageRequest} request
	 * @returns {CheckoutPage}
	 */
	// eslint-disable-next-line no-unused-vars
	hostedCheckoutPage(request) {
		throw new Error('Method "hostedCheckoutPage()" must be implemented.');
	}

	/**
	 * Decides whether what the browser posted after paying is true. The browser proves nothing by
	 * itself: check the acquirer's signature (or equivalent) FIRST, then read the payment back from
	 * the acquirer. Also called for an expired link, so never answer `ok` or `unreadable` without
	 * that proof. The checkout service compares amount and currency with the payment again.
	 * @param {string} reqId
	 * @param {{ payment: object, fields: Record<string, unknown> }} request lean payment and the
	 *        posted form fields
	 * @returns {Promise<CheckoutCompletion>}
	 */
	// eslint-disable-next-line no-unused-vars
	async verifyCheckoutCompletion(reqId, request) {
		throw new Error('Method "verifyCheckoutCompletion()" must be implemented.');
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
	 * source of settlements). Default: not supported (null) - the records are then only what the
	 * client wrote from responses and callbacks.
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
