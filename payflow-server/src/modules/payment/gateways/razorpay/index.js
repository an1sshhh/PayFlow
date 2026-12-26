const checkout = require('./checkout.js');
const mapper = require('./mapper.js');
const methods = require('./methods.js');
const { resolveRazorpaySettings, describe, LIVE_KEY_PREFIX, TEST_KEY_PREFIX } = require('./settings.js');
const signature = require('./signature.js');
const { RazorpayTransport } = require('./transport.js');
const config = require('../../../../config.js');
const gatewayTransactionDBO = require('../../../../database/dbo/gatewayTransactionDBO.js');
const { logType } = require('../../../../shared/loggers/types.js');
const { extraLogger } = require('../../../../shared/utils/logger.js');
const {
	GatewayCode,
	GatewayErrorCode,
	GatewayOperation,
	GatewayOutcome,
	GatewayTxnStatus,
} = require('../../../../types/gatewayOutcome.js');
const { StepStatus } = require('../../../../types/stepStatus.js');
const { buildGatewayResult } = require('../gatewayResult.js');
const IGatewayClient = require('../IGatewayClient.js');

/**
 * Razorpay, in TEST mode - the one real acquirer PayFlow ships (docs/ACQUIRERS.md walks through
 * it as the worked example of onboarding an acquirer).
 *
 * How a payment flows (Razorpay card / UPI entry needs Razorpay Checkout in a browser):
 *
 *   authorize   POST /orders (amount in paise, receipt = attempt id, notes = PayFlow ids)
 *               -> PENDING + nextAction hosted_checkout; gatewayRef = the order id
 *   customer    pays on PayFlow's hosted page (src/modules/checkout) with Razorpay Checkout
 *   complete    the page posts razorpay_payment_id / order_id / signature; PayFlow verifies the
 *               signature, re-reads the payment (GET /payments/:id) and applies payment.authorized
 *   capture     POST /payments/:id/capture (captureMode auto: right away, by PayFlow)
 *   polling     status jobs confirm payments and refunds using the merchant API keys
 *
 * Safety rules:
 *  - creating an order and capturing are never retried blindly; an unknown outcome (timeout) is
 *    TIMEOUT and the payment jobs settle it by reading GET /orders/:id/payments - never a double
 *    charge (capture of an already captured payment is answered from the payment's state)
 *  - refunds carry X-Refund-Idempotency = the PayFlow refund id, and a refund is looked up by its
 *    notes before it is ever sent again
 *  - Razorpay has no "void": an authorization PayFlow never captures is released by Razorpay
 *    itself. voidPayment is a PayFlow-side cancellation (nothing is captured afterwards); a payment
 *    Razorpay captured on its own (auto-capture accounts) is reversed with a full refund
 *  - everything Razorpay reports is written to gateway_transactions (the source of settlements)
 *  - keys are never logged; without keys the client reports "not configured" and refuses calls
 *  - an operation has a deadline a little before callGateway()'s limit: a request (or a retry)
 *    that could not finish before it is never sent, so nothing - a refund in particular - reaches
 *    Razorpay after the caller was told TIMEOUT
 */

// The client stops sending this long before callGateway() gives up on the operation.
const OPERATION_DEADLINE_MARGIN_MS = 1000;
// Looking a refund up by its PayFlow id: page size asked for, and pages read before giving up.
const REFUND_LOOKUP_PAGE = 100;
const REFUND_LOOKUP_MAX_PAGES = 10;

class RazorpayClient extends IGatewayClient {
	/**
	 * @param {object} [options] overrides of config.razorpay (tests, seed) plus:
	 * @param {Function} [options.fetchImpl] HTTP implementation (default: global fetch)
	 * @param {boolean} [options.demo] seed mode: receipts prefixed demo_, notes.demo = 'true'
	 */
	constructor(options = {}) {
		super();
		const { fetchImpl, demo, account, ...overrides } = options;
		this.settings = resolveRazorpaySettings(overrides);
		this.demo = demo === true;
		// Set on a client built for one merchant's account (withCredentials): { merchantId,
		// credentialId, fingerprint } - non-secret. null on the registered (platform) instance.
		this.account = account ? Object.freeze({ ...account }) : null;
		// The non-secret options (timeouts, retries, base URL, mode ...), handed to merchant clients.
		const { keyId: _keyId, keySecret: _keySecret, ...transportOptions } = overrides;
		Object.defineProperty(this, 'transportOptions', { value: Object.freeze(transportOptions), enumerable: false });
		this.transport = this.settings.configured
			? new RazorpayTransport({
					baseUrl: this.settings.apiBaseUrl,
					keyId: this.settings.keyId,
					keySecret: this.settings.keySecret,
					timeoutMs: this.settings.requestTimeoutMs,
					maxRetries: this.settings.maxRetries,
					retryBaseMs: this.settings.retryBaseMs,
					fetchImpl,
				})
			: null;
		// The secrets stay inside the settings object, which is not enumerable on the client.
		Object.defineProperty(this, 'settings', { enumerable: false });
		// Kept for verifyCredentials(), which talks to Razorpay with a merchant's keys.
		Object.defineProperty(this, 'fetchImpl', { value: fetchImpl, enumerable: false });
		// Deadline of the operation each request belongs to, keyed by the operation's log context.
		this.deadlines = new WeakMap();
	}

	/** Only server-approved origins may receive merchant credentials. */
	static get approvedBaseUrls() {
		const urls = new Set([config.razorpay.apiBaseUrl]);
		for (const raw of config.razorpay.allowedBaseUrls) {
			if (!URL.canParse(raw)) continue;
			const url = new URL(raw);
			if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash)
				urls.add(url.href.replace(/\/+$/, ''));
		}
		return [...urls];
	}

	/** Older field definitions may have marked Password as public. */
	static get secretCredentialFields() {
		return ['password'];
	}

	/** The key id alone (stored as `mid` or `keyId`): other public fields may change freely. */
	static accountIdentity(publicValues) {
		return { keyId: publicValues?.mid ?? publicValues?.keyId };
	}

	get usesMerchantCredentials() {
		return true;
	}

	static checkCredentialFields(fields) {
		const keys = new Set(fields.map((field) => field.key.toLowerCase()));
		if (keys.has('mid') && keys.has('keyid')) return 'Use either MID or keyId for the Razorpay key ID.';
		if (keys.has('password') && keys.has('keysecret'))
			return 'Use either Password or keySecret for the Razorpay key secret.';
		for (const field of fields) {
			const key = field.key.toLowerCase();
			if (key === 'mid' && (field.key !== 'mid' || field.secret))
				return 'Use mid as a public field for the Razorpay key ID.';
			if (key === 'password' && (field.key !== 'password' || !field.secret))
				return 'Use password as a secret field for the Razorpay key secret.';
			if (key === 'webhooksecret') return 'Razorpay uses status polling. Remove the retired credential.';
			if (key === 'keyid' && (field.key !== 'keyId' || field.secret))
				return 'Use keyId as a public field for the Razorpay key ID.';
			if (key === 'keysecret' && (field.key !== 'keySecret' || !field.secret))
				return 'Use keySecret as a secret field.';
		}
		return null;
	}

	/**
	 * The raw codes the mapper handles (payment and refund statuses, API error codes, failure
	 * reasons), for the gateway status mapping.
	 * @returns {import('../IGatewayClient.js').AcquirerStatusCode[]}
	 */
	static get acquirerStatusCodes() {
		return mapper.ACQUIRER_STATUS_CODES;
	}

	/**
	 * The status mapping seeded at boot (every acquirer code onto the default status code that
	 * reproduces this client's own outcome).
	 * @returns {{ acquirerCode: string, statusCode: string }[]}
	 */
	static get defaultStatusMapping() {
		return mapper.DEFAULT_STATUS_MAPPING;
	}

	/**
	 * A live key id (rzp_live_...) is refused unless RAZORPAY_ALLOW_LIVE=true: PayFlow runs
	 * Razorpay in test mode.
	 * @param {Record<string, string>} values
	 * @returns {import('../IGatewayClient.js').CredentialIssue[]}
	 */
	static checkCredentials(values) {
		const idPath = values?.mid !== undefined ? 'mid' : 'keyId';
		const secretPath = values?.password !== undefined ? 'password' : 'keySecret';
		if (values?.apiBaseUrl && !this.approvedBaseUrls.includes(values.apiBaseUrl))
			return [{ path: 'apiBaseUrl', message: 'Choose a server-approved Razorpay API base URL' }];
		const keyId = String(values?.[idPath] ?? '');
		if (!/^rzp_(test|live)_[A-Za-z0-9]+$/.test(keyId))
			return [{ path: idPath, message: 'A valid Razorpay key ID is required' }];
		if (!values[secretPath]) return [{ path: secretPath, message: 'A key secret is required' }];
		if (keyId.startsWith(LIVE_KEY_PREFIX) && !config.razorpay.allowLive) {
			return [
				{
					path: idPath,
					message: `keyId must be a test key (${TEST_KEY_PREFIX}...): PayFlow runs Razorpay in test mode only`,
				},
			];
		}
		return [];
	}

	get code() {
		return GatewayCode.RAZORPAY;
	}

	/**
	 * A client on ONE merchant's Razorpay account (its key id, key secret), with
	 * this instance's transport options and HTTP implementation. Live keys are refused here too
	 * (resolveRazorpaySettings) unless RAZORPAY_ALLOW_LIVE=true: the client is then not configured.
	 * @param {{ keyId?: string, keySecret?: string, mid?: string, password?: string, apiBaseUrl?: string }} credentials
	 * @param {{ merchantId: string, credentialId: string, fingerprint: string }} account
	 * @returns {RazorpayClient}
	 */
	withCredentials(credentials, account) {
		if (credentials?.apiBaseUrl && !RazorpayClient.approvedBaseUrls.includes(credentials.apiBaseUrl)) return null;
		return new RazorpayClient({
			...this.transportOptions,
			...(credentials?.apiBaseUrl ? { apiBaseUrl: credentials.apiBaseUrl } : {}),
			keyId: credentials?.mid ?? credentials?.keyId ?? '',
			keySecret: credentials?.password ?? credentials?.keySecret ?? '',
			fetchImpl: this.fetchImpl,
			demo: this.demo,
			account,
		});
	}

	/** Whether THIS instance holds usable keys (platform keys, or the merchant's on a merchant client). */
	isConfigured() {
		return this.settings.configured;
	}

	/**
	 * A merchant client describes its keys. The registered instance describes the gateway: usable
	 * with each merchant's own credentials, plus the state of the optional platform keys (.env;
	 * used only for the health probe). Never a secret or a key id.
	 */
	configurationStatus() {
		if (this.account) return describe(this.settings);
		const platform = describe(this.settings);
		return {
			configured: true,
			status: 'merchant credentials',
			mode: platform.mode,
			reason: null,
			platformKeys: platform.status,
		};
	}

	get supportsCallbacks() {
		return false;
	}

	/** @private the merchant a record written by this client belongs to (merchant clients only) */
	recordExtras() {
		return this.account?.merchantId ? { merchantId: this.account.merchantId } : {};
	}

	/** Checkout ends in an authorized payment: PayFlow captures it (captureMode auto). */
	get autoCaptureAfterAuthorization() {
		return true;
	}

	/** Razorpay captures the full authorized amount only (a smaller amount is refused). */
	get supportsPartialCapture() {
		return false;
	}

	/**
	 * Hard limit callGateway() puts on one operation. An operation makes up to three sequential
	 * requests (lookup, call, read-back); the client itself stops sending requests
	 * OPERATION_DEADLINE_MARGIN_MS before this limit (see execute()), so nothing reaches Razorpay
	 * after the caller has been told TIMEOUT.
	 */
	get operationTimeoutMs() {
		return this.settings.requestTimeoutMs * 3 + 2000;
	}

	/** What the hosted checkout page needs (public values only). */
	get checkoutOptions() {
		return {
			keyId: this.settings.keyId,
			scriptUrl: this.settings.checkoutScriptUrl,
			displayName: this.settings.displayName,
			mode: this.settings.mode,
		};
	}

	/** Razorpay's code of a seeded bank / wallet master (IGatewayClient; razorpay/methods.js). */
	static defaultAcquirerCode(kind, code) {
		return methods.defaultAcquirerCode(kind, code);
	}

	/**
	 * Razorpay Checkout `config.display` showing only the allowed methods (IGatewayClient;
	 * razorpay/methods.js): one block of instruments, no default blocks.
	 */
	checkoutMethodConfig(allowed) {
		return methods.checkoutMethodConfig(allowed);
	}

	/* --------------------------------------------------------------- plumbing */

	/** @private notes every order / refund carries (Razorpay: max 15 keys, string values) */
	notes(fields) {
		const notes = {};
		for (const [key, value] of Object.entries(fields)) {
			if (value !== undefined && value !== null && value !== '') notes[key] = String(value).slice(0, 256);
		}
		if (this.demo) notes.demo = 'true';
		return notes;
	}

	/** @private Razorpay receipts: max 40 characters */
	receipt(value) {
		return `${this.demo ? 'demo_' : ''}${value}`.slice(0, 40);
	}

	/** @private every request of an operation carries the operation's deadline (set by execute()) */
	request(reqId, logContext, options) {
		return this.transport.request({ ...options, reqId, logContext, deadline: this.deadlines.get(logContext) });
	}

	/** @private the result of a call on a client without keys */
	notConfigured(operation) {
		return buildGatewayResult({
			outcome: GatewayOutcome.FAILED,
			operation,
			gatewayCode: this.code,
			retryable: true,
			error: { code: GatewayErrorCode.GATEWAY_UNAVAILABLE, message: `Razorpay is ${this.settings.status}` },
		});
	}

	/**
	 * @private One client operation: logs it, refuses it without keys, and turns an unexpected
	 * exception into a result (never throws): a retryable GATEWAY_ERROR, or TIMEOUT for authorize,
	 * where the order may have been created.
	 */
	async execute(operation, reqId, request, run) {
		const logContext = {
			merchantId: request?.merchantId,
			paymentId: request?.paymentId,
			refundId: request?.refundId,
			amount: request?.amount,
			currency: request?.currency,
			gatewayCode: this.code,
		};
		extraLogger(
			reqId,
			logContext,
			{ operation, gatewayCode: this.code, gatewayRef: request?.gatewayRef, attemptId: request?.attemptId },
			StepStatus.GATEWAY_REQUEST
		);
		let result;
		if (!this.isConfigured()) {
			result = this.notConfigured(operation);
		} else {
			// No request of this operation may start once it could outlive callGateway()'s limit.
			this.deadlines.set(logContext, Date.now() + this.operationTimeoutMs - OPERATION_DEADLINE_MARGIN_MS);
			try {
				result = await run(logContext);
			} catch (error) {
				const unknown = operation === GatewayOperation.AUTHORIZE;
				result = buildGatewayResult({
					outcome: unknown ? GatewayOutcome.TIMEOUT : GatewayOutcome.FAILED,
					operation,
					gatewayCode: this.code,
					retryable: true,
					amount: request?.amount ?? null,
					error: {
						code: unknown ? GatewayErrorCode.GATEWAY_TIMEOUT : GatewayErrorCode.GATEWAY_ERROR,
						message: 'Razorpay call failed unexpectedly',
					},
					raw: { clientError: String(error?.message ?? error).slice(0, 300) },
				});
			}
		}
		extraLogger(
			reqId,
			{ ...logContext, status: result.gatewayStatus ?? undefined },
			{
				operation,
				gatewayCode: this.code,
				outcome: result.outcome,
				retryable: result.retryable,
				gatewayRef: result.gatewayRef,
				gatewayRefundRef: result.gatewayRefundRef,
				gatewayStatus: result.gatewayStatus,
				errorCode: result.error?.code ?? null,
				latencyMs: result.latencyMs,
			},
			StepStatus.GATEWAY_RESPONSE,
			result.outcome === GatewayOutcome.SUCCESS || result.outcome === GatewayOutcome.PENDING
				? logType.info
				: logType.warn
		);
		return result;
	}

	/** @private records what Razorpay said about a payment; a storage problem never fails the call */
	async remember(reqId, logContext, work) {
		try {
			return await work();
		} catch (error) {
			extraLogger(
				reqId,
				logContext,
				{ message: 'razorpay record could not be stored in gateway_transactions', error: error?.message },
				StepStatus.UNHANDLED_ERROR,
				logType.error
			);
			return null;
		}
	}

	/** @private records payment entities */
	async rememberPayments(reqId, logContext, entities, source, extras = {}) {
		for (const entity of entities) {
			await this.remember(reqId, logContext, () =>
				gatewayTransactionDBO.recordPayment(
					mapper.paymentRecord(entity, { source, demo: this.demo, ...this.recordExtras(), ...extras })
				)
			);
		}
	}

	/**
	 * @private GET /orders/:id/payments, recorded.
	 * @returns {Promise<{ reply: object, items: object[] }>}
	 */
	async orderPayments(reqId, logContext, orderId, source = 'API') {
		const reply = await this.request(reqId, logContext, {
			method: 'GET',
			path: `/orders/${encodeURIComponent(orderId)}/payments`,
		});
		const items = reply.ok && Array.isArray(reply.body?.items) ? reply.body.items : [];
		if (reply.ok) await this.rememberPayments(reqId, logContext, items, source);
		return { reply, items };
	}

	/** @private the order id an attempt / payment was given */
	async resolveOrderId(reqId, logContext, request) {
		if (request.gatewayRef) return { orderId: request.gatewayRef };
		if (request.attemptId) {
			const row = await gatewayTransactionDBO.findAttemptRow(this.code, request.attemptId);
			if (row) return { orderId: row.gatewayRef };
			// Not recorded locally (the order call timed out): ask Razorpay by receipt.
			const reply = await this.request(reqId, logContext, {
				method: 'GET',
				path: '/orders',
				query: { receipt: this.receipt(request.attemptId), count: 1 },
			});
			if (!reply.ok) return { reply };
			const order = reply.body?.items?.[0];
			return { orderId: order?.id ?? null };
		}
		if (request.paymentId) {
			const row = await gatewayTransactionDBO.findLatestPaymentRow(this.code, request.paymentId);
			return { orderId: row?.gatewayRef ?? null };
		}
		return { orderId: null };
	}

	/** @private FAILED TRANSACTION_NOT_FOUND */
	notFound(operation, extra = {}) {
		return buildGatewayResult({
			outcome: GatewayOutcome.FAILED,
			operation,
			gatewayCode: this.code,
			retryable: false,
			error: { code: GatewayErrorCode.TRANSACTION_NOT_FOUND, message: 'Razorpay does not know this transaction' },
			...extra,
		});
	}

	/** @private the state of an order as a result of `operation` */
	async orderResult(operation, reqId, logContext, orderId, extra = {}) {
		const { reply, items } = await this.orderPayments(reqId, logContext, orderId);
		if (!reply.ok) return mapper.resultFromFailure(operation, reply, { gatewayRef: orderId });
		const primary = mapper.pickPrimaryPayment(items);
		return mapper.resultFromPayment(operation, primary, {
			orderId,
			latencyMs: reply.latencyMs,
			nextAction: extra.nextAction ?? null,
			raw: {
				orderId,
				payments: items.map((item) => ({ id: item.id, status: item.status, amount: item.amount })),
				// A payment Razorpay created but the customer has not finished (OTP, UPI approval).
				inProgress: items.some((item) => item.status === mapper.RazorpayPaymentStatus.CREATED),
			},
		});
	}

	/* --------------------------------------------------------- IGatewayClient */

	/**
	 * Creates the Razorpay order the customer will pay on the hosted checkout page. Idempotent on
	 * attemptId: a repeated call answers from the order already created for the attempt.
	 */
	async authorize(reqId, request) {
		const operation = GatewayOperation.AUTHORIZE;
		return this.execute(operation, reqId, request, async (logContext) => {
			const nextAction = { type: 'hosted_checkout' };
			const existing = await gatewayTransactionDBO.findAttemptRow(this.code, request.attemptId);
			if (existing) return this.orderResult(operation, reqId, logContext, existing.gatewayRef, { nextAction });

			const reply = await this.request(reqId, logContext, {
				method: 'POST',
				path: '/orders',
				body: {
					amount: request.amount,
					currency: request.currency,
					receipt: this.receipt(request.attemptId),
					notes: this.notes({
						payflow_payment_id: request.paymentId,
						payflow_attempt_id: request.attemptId,
						payflow_merchant_id: request.merchantId,
					}),
				},
				retry: false,
			});
			if (!reply.ok) return mapper.resultFromFailure(operation, reply, { amount: request.amount });

			const order = reply.body;
			if (order.amount !== request.amount || String(order.currency).toUpperCase() !== request.currency) {
				return buildGatewayResult({
					outcome: GatewayOutcome.FAILED,
					operation,
					gatewayCode: this.code,
					retryable: true,
					gatewayRef: order.id ?? null,
					error: { code: GatewayErrorCode.GATEWAY_ERROR, message: 'Razorpay created an order for a different amount' },
					raw: { order: { id: order.id, amount: order.amount, currency: order.currency } },
				});
			}
			await this.remember(reqId, logContext, () =>
				gatewayTransactionDBO.recordOrder({
					gatewayCode: this.code,
					gatewayRef: order.id,
					paymentId: request.paymentId,
					attemptId: request.attemptId,
					merchantId: request.merchantId,
					method: request.method,
					currency: request.currency,
					amount: request.amount,
					gatewayStatus: order.status ?? 'created',
					source: 'API',
					demo: this.demo,
				})
			);
			return buildGatewayResult({
				outcome: GatewayOutcome.PENDING,
				operation,
				gatewayCode: this.code,
				gatewayRef: order.id,
				gatewayStatus: GatewayTxnStatus.PENDING,
				// Nobody has paid the new order yet: the payment status Razorpay reports for that.
				acquirerCode: mapper.RazorpayPaymentStatus.CREATED,
				amount: request.amount,
				latencyMs: reply.latencyMs,
				nextAction,
				raw: { order: { id: order.id, status: order.status, amount: order.amount, currency: order.currency } },
			});
		});
	}

	/**
	 * Captures the authorized payment of the order (`gatewayRef`). Razorpay captures the full
	 * authorized amount only (supportsPartialCapture is false, so the payment service never asks
	 * for less); a different amount sent anyway is refused by Razorpay (INVALID_REQUEST).
	 */
	async capture(reqId, request) {
		const operation = GatewayOperation.CAPTURE;
		return this.execute(operation, reqId, request, async (logContext) => {
			const { reply: lookup, items } = await this.orderPayments(reqId, logContext, request.gatewayRef);
			if (!lookup.ok) return mapper.resultFromFailure(operation, lookup, { gatewayRef: request.gatewayRef });
			const captured = items.find((item) => mapper.paymentTxnStatus(item) === GatewayTxnStatus.CAPTURED);
			// Already captured (a retry, or an account that auto-captures): the state is the answer.
			if (captured) return mapper.resultFromPayment(operation, captured, { latencyMs: lookup.latencyMs });
			const authorized = items.find((item) => mapper.paymentTxnStatus(item) === GatewayTxnStatus.AUTHORIZED);
			if (!authorized) {
				const primary = mapper.pickPrimaryPayment(items);
				return buildGatewayResult({
					outcome: GatewayOutcome.FAILED,
					operation,
					gatewayCode: this.code,
					retryable: false,
					gatewayRef: request.gatewayRef,
					gatewayStatus: primary ? mapper.paymentTxnStatus(primary) : GatewayTxnStatus.PENDING,
					error: { code: GatewayErrorCode.INVALID_STATE, message: 'The order has no authorized Razorpay payment' },
				});
			}

			const reply = await this.request(reqId, logContext, {
				method: 'POST',
				path: `/payments/${encodeURIComponent(authorized.id)}/capture`,
				body: { amount: request.amount, currency: request.currency },
				retry: false,
			});
			if (reply.ok) {
				await this.rememberPayments(reqId, logContext, [reply.body], 'API');
				return mapper.resultFromPayment(operation, reply.body, { latencyMs: reply.latencyMs });
			}
			if (reply.timedOut) return mapper.resultFromFailure(operation, reply, { gatewayRef: request.gatewayRef });
			const error = mapper.errorFromResponse(reply);
			if (error.code === GatewayErrorCode.INVALID_STATE) {
				// Captured by somebody else meanwhile (a concurrent capture, Razorpay itself): read it back.
				const current = await this.request(reqId, logContext, {
					method: 'GET',
					path: `/payments/${encodeURIComponent(authorized.id)}`,
				});
				if (current.ok) {
					await this.rememberPayments(reqId, logContext, [current.body], 'API');
					return mapper.resultFromPayment(operation, current.body, { latencyMs: reply.latencyMs + current.latencyMs });
				}
			}
			return mapper.resultFromFailure(operation, reply, { gatewayRef: request.gatewayRef, amount: request.amount });
		});
	}

	/**
	 * PayFlow-side cancellation: Razorpay has no void. An authorized payment is left alone (PayFlow
	 * never captures it; Razorpay refunds an uncaptured authorization automatically); a payment
	 * Razorpay captured on its own is reversed with a full refund. SUCCESS = nothing will be kept.
	 */
	async voidPayment(reqId, request) {
		const operation = GatewayOperation.VOID;
		return this.execute(operation, reqId, request, async (logContext) => {
			const voided = (raw) =>
				buildGatewayResult({
					outcome: GatewayOutcome.SUCCESS,
					operation,
					gatewayCode: this.code,
					gatewayRef: request.gatewayRef ?? null,
					gatewayStatus: GatewayTxnStatus.VOIDED,
					raw: {
						payflowSideCancellation: true,
						note: 'Razorpay has no void: uncaptured authorizations are released by Razorpay automatically',
						...raw,
					},
				});
			if (!request.gatewayRef) return voided({ released: [], reversed: [] });

			const { reply, items } = await this.orderPayments(reqId, logContext, request.gatewayRef);
			if (!reply.ok) {
				const failure = mapper.resultFromFailure(operation, reply, { gatewayRef: request.gatewayRef });
				// No such order at Razorpay: nothing can be charged on it. `orderUnknown` tells callers
				// that this rests on "not found", which proves nothing on another account.
				if (failure.error?.code === GatewayErrorCode.TRANSACTION_NOT_FOUND)
					return voided({ released: [], reversed: [], orderUnknown: true });
				return failure;
			}
			const released = items
				.filter((item) => mapper.paymentTxnStatus(item) === GatewayTxnStatus.AUTHORIZED)
				.map((item) => item.id);
			const reversed = [];
			for (const item of items) {
				if (mapper.paymentTxnStatus(item) !== GatewayTxnStatus.CAPTURED) continue;
				const remaining = (item.amount ?? 0) - (item.amount_refunded ?? 0);
				if (remaining <= 0) continue;
				const refund = await this.request(reqId, logContext, {
					method: 'POST',
					path: `/payments/${encodeURIComponent(item.id)}/refund`,
					headers: { 'X-Refund-Idempotency': `void_${item.id}` },
					body: {
						amount: remaining,
						speed: 'normal',
						receipt: this.receipt(`void_${item.id}`),
						notes: this.notes({ payflow_payment_id: request.paymentId, reason: 'payflow_cancellation' }),
					},
					retry: true,
				});
				if (!refund.ok) {
					return mapper.resultFromFailure(operation, refund, { gatewayRef: request.gatewayRef });
				}
				await this.remember(reqId, logContext, () =>
					gatewayTransactionDBO.recordRefund(
						mapper.refundRecord(refund.body, {
							...this.recordExtras(),
							source: 'API',
							gatewayRef: request.gatewayRef,
							demo: this.demo,
						})
					)
				);
				reversed.push(refund.body.id);
			}
			return voided({ released, reversed });
		});
	}

	/** Refunds (part of) the captured payment of the order. Idempotent on refundId. */
	async refund(reqId, request) {
		const operation = GatewayOperation.REFUND;
		return this.execute(operation, reqId, request, async (logContext) => {
			const { reply: lookup, items } = await this.orderPayments(reqId, logContext, request.gatewayRef);
			if (!lookup.ok) return mapper.resultFromFailure(operation, lookup, { gatewayRef: request.gatewayRef });
			const captured = items.find((item) => mapper.paymentTxnStatus(item) === GatewayTxnStatus.CAPTURED);
			if (!captured) {
				return buildGatewayResult({
					outcome: GatewayOutcome.FAILED,
					operation,
					gatewayCode: this.code,
					retryable: false,
					gatewayRef: request.gatewayRef,
					error: { code: GatewayErrorCode.INVALID_STATE, message: 'The order has no captured Razorpay payment' },
				});
			}

			const reply = await this.request(reqId, logContext, {
				method: 'POST',
				path: `/payments/${encodeURIComponent(captured.id)}/refund`,
				headers: { 'X-Refund-Idempotency': request.refundId },
				body: {
					amount: request.amount,
					speed: 'normal',
					receipt: this.receipt(request.refundId),
					notes: this.notes({
						payflow_refund_id: request.refundId,
						payflow_payment_id: request.paymentId,
						reason: request.reason ?? undefined,
					}),
				},
				// Safe: Razorpay de-duplicates on X-Refund-Idempotency (same key, same body).
				retry: true,
			});
			if (reply.status === 409) {
				// The same refund is being processed by a concurrent request: unknown for now.
				return mapper.resultFromFailure(
					operation,
					{ ...reply, timedOut: true, error: 'refund in progress' },
					{ gatewayRef: request.gatewayRef }
				);
			}
			if (!reply.ok && reply.uncertain) {
				// Razorpay may have processed the refund (a try timed out, broke off or answered 5xx):
				// the outcome is unknown, never FAILED - a FAILED refund releases its reservation and
				// the same money could then be refunded twice. The refund poll reads the truth back.
				return mapper.resultFromFailure(
					operation,
					{ ...reply, timedOut: true, error: reply.error ?? `HTTP ${reply.status}` },
					{ gatewayRef: request.gatewayRef, amount: request.amount }
				);
			}
			if (!reply.ok) {
				return mapper.resultFromFailure(operation, reply, { gatewayRef: request.gatewayRef, amount: request.amount });
			}
			await this.remember(reqId, logContext, () =>
				gatewayTransactionDBO.recordRefund(
					mapper.refundRecord(reply.body, {
						...this.recordExtras(),
						source: 'API',
						gatewayRef: request.gatewayRef,
						paymentId: request.paymentId,
						demo: this.demo,
					})
				)
			);
			return mapper.resultFromRefund(operation, reply.body, {
				gatewayRef: request.gatewayRef,
				latencyMs: reply.latencyMs,
			});
		});
	}

	/** Current state of an order: GET /orders/:id/payments (found by gatewayRef, attemptId or paymentId). */
	async fetchStatus(reqId, request) {
		const operation = GatewayOperation.FETCH_STATUS;
		return this.execute(operation, reqId, request, async (logContext) => {
			const { orderId, reply } = await this.resolveOrderId(reqId, logContext, request);
			if (reply) return mapper.resultFromFailure(operation, reply);
			if (!orderId) return this.notFound(operation);
			return this.orderResult(operation, reqId, logContext, orderId);
		});
	}

	/** Current state of a refund: GET /refunds/:id, or found through the payment's refunds by refundId. */
	async fetchRefundStatus(reqId, request) {
		const operation = GatewayOperation.FETCH_REFUND_STATUS;
		return this.execute(operation, reqId, request, async (logContext) => {
			const row = await gatewayTransactionDBO.findRefundRow(this.code, request);
			const refundRef = request.gatewayRefundRef ?? row?.gatewayRefundRef ?? null;
			const gatewayRef = request.gatewayRef ?? row?.gatewayRef ?? null;
			const answer = async (entity, latencyMs) => {
				await this.remember(reqId, logContext, () =>
					gatewayTransactionDBO.recordRefund(
						mapper.refundRecord(entity, {
							...this.recordExtras(),
							source: 'API',
							gatewayRef,
							paymentId: request.paymentId,
							demo: this.demo,
						})
					)
				);
				return mapper.resultFromRefund(operation, entity, { gatewayRef, latencyMs });
			};

			if (refundRef) {
				const reply = await this.request(reqId, logContext, {
					method: 'GET',
					path: `/refunds/${encodeURIComponent(refundRef)}`,
				});
				if (!reply.ok) return mapper.resultFromFailure(operation, reply, { gatewayRefundRef: refundRef, gatewayRef });
				return answer(reply.body, reply.latencyMs);
			}
			if (!gatewayRef || !request.refundId) return this.notFound(operation, { gatewayRef });

			const { reply: lookup, items } = await this.orderPayments(reqId, logContext, gatewayRef);
			if (!lookup.ok) return mapper.resultFromFailure(operation, lookup, { gatewayRef });
			for (const item of items.filter((payment) => payment.captured)) {
				for (let page = 0; ; page++) {
					if (page === REFUND_LOOKUP_MAX_PAGES) {
						// Not read to the end: unknown, never "not found" (the poll would send the refund again).
						return buildGatewayResult({
							outcome: GatewayOutcome.FAILED,
							operation,
							gatewayCode: this.code,
							retryable: true,
							gatewayRef,
							error: { code: GatewayErrorCode.GATEWAY_ERROR, message: 'The payment has too many refunds to search' },
						});
					}
					const reply = await this.request(reqId, logContext, {
						method: 'GET',
						path: `/payments/${encodeURIComponent(item.id)}/refunds`,
						query: { count: REFUND_LOOKUP_PAGE, skip: page * REFUND_LOOKUP_PAGE },
					});
					if (!reply.ok) return mapper.resultFromFailure(operation, reply, { gatewayRef });
					const refunds = Array.isArray(reply.body?.items) ? reply.body.items : [];
					const match = refunds.find(
						(refund) =>
							refund.notes?.payflow_refund_id === request.refundId || refund.receipt === this.receipt(request.refundId)
					);
					if (match) return answer(match, lookup.latencyMs + reply.latencyMs);
					if (refunds.length < REFUND_LOOKUP_PAGE) break;
				}
			}
			return this.notFound(operation, { gatewayRef });
		});
	}

	/** Cheap authenticated probe: GET /orders?count=1. */
	async healthCheck(reqId) {
		if (!this.isConfigured()) return { healthy: false, latencyMs: 0, error: `Razorpay is ${this.settings.status}` };
		try {
			const reply = await this.request(
				reqId,
				{ gatewayCode: this.code },
				{
					method: 'GET',
					path: '/orders',
					query: { count: 1 },
					retry: false,
				}
			);
			if (reply.ok) return { healthy: true, latencyMs: reply.latencyMs, error: null };
			const error = reply.timedOut ? `no answer: ${reply.error}` : mapper.errorFromResponse(reply).message;
			// 401 / 403: the keys were refused, which says nothing about the gateway being reachable.
			const credentialsRejected = reply.status === 401 || reply.status === 403;
			return { healthy: false, latencyMs: reply.latencyMs, error, credentialsRejected };
		} catch (error) {
			return { healthy: false, latencyMs: 0, error: error?.message ?? 'health check failed' };
		}
	}

	/**
	 * One authenticated read with the given keys - GET /payments?count=1, not retried - whatever
	 * keys this client itself holds. 401 / 403 -> REJECTED; a network error, a timeout, 429 or any
	 * other answer that is not a 2xx JSON body -> UNREACHABLE.
	 * @param {string} reqId
	 * @param {{ keyId?: string, keySecret?: string, mid?: string, password?: string, apiBaseUrl?: string }} credentials
	 * @returns {Promise<import('../IGatewayClient.js').CredentialVerification>}
	 */
	async verifyCredentials(reqId, credentials = {}) {
		if (credentials.apiBaseUrl && !RazorpayClient.approvedBaseUrls.includes(credentials.apiBaseUrl))
			return { ok: false, reason: 'REJECTED', message: 'Unapproved API base URL' };
		const keyId = String(credentials.mid ?? credentials.keyId ?? '').trim();
		const keySecret = String(credentials.password ?? credentials.keySecret ?? '').trim();
		if (!keyId || !keySecret)
			return { ok: false, reason: 'REJECTED', message: 'A key id and a key secret are required' };
		try {
			const transport = new RazorpayTransport({
				baseUrl: credentials.apiBaseUrl || this.settings.apiBaseUrl,
				keyId,
				keySecret,
				timeoutMs: this.settings.requestTimeoutMs,
				maxRetries: 0,
				retryBaseMs: 0,
				fetchImpl: this.fetchImpl,
			});
			const reply = await transport.request({
				method: 'GET',
				path: '/payments',
				query: { count: 1 },
				retry: false,
				reqId,
				logContext: { gatewayCode: this.code, operation: 'VERIFY_CREDENTIALS' },
			});
			if (reply.ok) return { ok: true };
			if (reply.status === 401 || reply.status === 403) {
				return { ok: false, reason: 'REJECTED', message: 'Razorpay rejected the key id and key secret' };
			}
			let message = `Razorpay answered HTTP ${reply.status}`;
			if (reply.timedOut) message = 'Razorpay did not answer in time';
			else if (reply.networkError) message = 'Razorpay could not be reached';
			return { ok: false, reason: 'UNREACHABLE', message };
		} catch {
			return { ok: false, reason: 'UNREACHABLE', message: 'Razorpay could not be reached' };
		}
	}

	/**
	 * Pulls Razorpay's payments and refunds created in a period (GET /payments and GET /refunds,
	 * 100 per page) into gateway_transactions. Throws when Razorpay cannot be read (the caller
	 * reports it); records that cannot be stored are skipped and logged.
	 */
	async syncTransactions(reqId, period) {
		if (!this.isConfigured()) throw new Error(`Razorpay is ${this.settings.status}`);
		const from = Math.floor(new Date(period.from).getTime() / 1000);
		const to = Math.floor(new Date(period.to).getTime() / 1000);
		const summary = { payments: 0, refunds: 0, requests: 0 };
		const logContext = { gatewayCode: this.code };
		const PAGE = 100;
		const MAX_PAGES = 200;

		const pages = async (path, handle) => {
			for (let page = 0; page < MAX_PAGES; page++) {
				const reply = await this.request(reqId, logContext, {
					method: 'GET',
					path,
					query: { from, to, count: PAGE, skip: page * PAGE },
				});
				summary.requests++;
				if (!reply.ok) {
					const error = reply.timedOut ? 'no answer' : mapper.errorFromResponse(reply).message;
					throw new Error(`Razorpay ${path} could not be read: ${error}`);
				}
				const items = Array.isArray(reply.body?.items) ? reply.body.items : [];
				for (const item of items) await handle(item);
				if (items.length < PAGE) return;
			}
		};

		await pages('/payments', async (entity) => {
			await this.rememberPayments(reqId, logContext, [entity], 'SYNC');
			summary.payments++;
		});
		await pages('/refunds', async (entity) => {
			await this.remember(reqId, logContext, () =>
				gatewayTransactionDBO.recordRefund(
					mapper.refundRecord(entity, {
						...this.recordExtras(),
						source: 'SYNC',
					})
				)
			);
			summary.refunds++;
		});
		return summary;
	}

	/* ------------------------------------------------- hosted checkout support */

	static get checkoutView() {
		return 'razorpay';
	}

	hostedCheckoutPage(request) {
		return checkout.checkoutPage(this.checkoutOptions, request);
	}

	async verifyCheckoutCompletion(reqId, request) {
		return checkout.verifyCompletion(this, reqId, request);
	}

	/** Checks the signature Razorpay Checkout handed the browser (constant-time). */
	verifyCheckoutSignature({ orderId, paymentId, signature: value }) {
		if (!this.isConfigured()) return false;
		return signature.verifyCheckoutSignature({ orderId, paymentId, signature: value }, this.settings.keySecret);
	}

	/**
	 * Reads one payment (GET /payments/:id) and records it - the checkout completion confirms
	 * amount, currency and order with Razorpay before PayFlow believes the browser.
	 * @returns {Promise<{ ok: boolean, entity: object|null, error: { code: string, message: string }|null, timedOut: boolean }>}
	 */
	async fetchPayment(reqId, razorpayPaymentId, logContext = {}) {
		if (!this.isConfigured()) {
			return {
				ok: false,
				entity: null,
				timedOut: false,
				error: { code: GatewayErrorCode.GATEWAY_UNAVAILABLE, message: 'Razorpay is not configured' },
			};
		}
		const context = { ...logContext, gatewayCode: this.code };
		const reply = await this.request(reqId, context, {
			method: 'GET',
			path: `/payments/${encodeURIComponent(razorpayPaymentId)}`,
			// The card's network and type (the paid method) come with the expanded card only.
			query: { 'expand[]': 'card' },
		});
		if (!reply.ok) {
			const error = mapper.errorFromResponse(reply);
			return { ok: false, entity: null, timedOut: reply.timedOut, error: { code: error.code, message: error.message } };
		}
		await this.rememberPayments(reqId, context, [reply.body], 'CHECKOUT');
		return { ok: true, entity: reply.body, error: null, timedOut: false };
	}
}

module.exports = RazorpayClient;
module.exports.RazorpayClient = RazorpayClient;
