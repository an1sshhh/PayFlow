const { logType } = require('../../../../shared/loggers/types.js');
const { extraLogger } = require('../../../../shared/utils/logger.js');
const { sleep } = require('../../../../shared/utils/sleep.js');
const { StepStatus } = require('../../../../types/stepStatus.js');

/**
 * The HTTP layer of the Razorpay client: Node's fetch, HTTP Basic auth (key_id:key_secret), a
 * timeout per request, retries where they are safe, and one log line per request and response
 * through the project logger. Credentials never reach a log line: the Authorization header is
 * built here and never logged, bodies are summarised (ids, amounts, statuses, error codes).
 *
 * It never throws for HTTP-level problems; the caller gets a TransportResponse:
 *
 *   { ok, status, body, latencyMs, attempts, timedOut, networkError, notSent, uncertain, error }
 *
 *   ok            2xx with a JSON body
 *   timedOut      no answer within requestTimeoutMs: the request MAY have been processed
 *   networkError  the request could not be sent / the connection broke
 *   uncertain     some try of this request MAY have been processed without PayFlow learning the
 *                 outcome (a timeout, a broken connection or a 5xx). Kept across retries: a retry
 *                 that answers 429 / 5xx after an earlier try timed out does not make it certain
 *
 * Retries (exponential backoff, Retry-After honoured up to 5 s) happen ONLY for requests marked
 * `retry: true` - GETs, and POSTs that carry an idempotency key Razorpay honours
 * (X-Refund-Idempotency) - after a network error, a timeout, 429 or 5xx. Creating an order and
 * capturing a payment are never retried here: their outcome is settled by reading the state back
 * (GET /orders/:id/payments), which is what prevents a double charge.
 *
 * A request may carry a `deadline` (epoch ms, the end of the client operation it belongs to): a
 * try is only started when a whole try (timeoutMs) still fits before it, and no retry or
 * Retry-After wait runs past it. A request that never went out answers `notSent: true`
 * (networkError: Razorpay never saw it); a retry that is not started keeps the last try's answer.
 *
 * Tests and the seed pass `fetchImpl` (the Razorpay mock in tests/fixtures/razorpayMock); nothing
 * else changes, so the whole client - auth, retries, timeouts, mapping - runs without network.
 */

const MAX_RETRY_AFTER_MS = 5000;

/** @private a short, secret-free view of a request or response body for the log */
function summarize(body) {
	if (!body || typeof body !== 'object') return undefined;
	if (body.error && typeof body.error === 'object') {
		const { code, description, reason, source, step, field } = body.error;
		return { error: { code, description, reason, source, step, field } };
	}
	if (Array.isArray(body.items)) {
		return { entity: body.entity, count: body.count, items: body.items.slice(0, 10).map((item) => summarize(item)) };
	}
	const picked = {};
	for (const key of [
		'id',
		'entity',
		'status',
		'amount',
		'amount_paid',
		'amount_refunded',
		'currency',
		'order_id',
		'payment_id',
		'receipt',
		'method',
		'captured',
		'fee',
		'tax',
		'error_code',
		'error_reason',
		'speed',
	]) {
		if (body[key] !== undefined) picked[key] = body[key];
	}
	if (body.notes && typeof body.notes === 'object') picked.notes = body.notes;
	return picked;
}

/** @private */
function parseRetryAfter(value) {
	const seconds = Number.parseInt(value ?? '', 10);
	return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS) : null;
}

class RazorpayTransport {
	/**
	 * @param {object} options
	 * @param {string} options.baseUrl       https://api.razorpay.com/v1
	 * @param {string} options.keyId
	 * @param {string} options.keySecret
	 * @param {number} options.timeoutMs     per request
	 * @param {number} [options.maxRetries]  extra tries of retryable requests
	 * @param {number} [options.retryBaseMs]
	 * @param {typeof fetch} [options.fetchImpl] default: global fetch
	 */
	constructor(options) {
		this.baseUrl = options.baseUrl;
		this.timeoutMs = options.timeoutMs;
		this.maxRetries = options.maxRetries ?? 0;
		this.retryBaseMs = options.retryBaseMs ?? 0;
		this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
		// Built once; never logged, never exposed.
		const authorization = `Basic ${Buffer.from(`${options.keyId}:${options.keySecret}`).toString('base64')}`;
		Object.defineProperty(this, 'authorization', { value: authorization, enumerable: false });
	}

	/** @private */
	buildUrl(path, query) {
		const url = new URL(`${this.baseUrl}${path}`);
		for (const [key, value] of Object.entries(query ?? {})) {
			if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
		}
		return url;
	}

	/** @private one HTTP exchange */
	async send(method, url, body, headers) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.timeoutMs);
		timer.unref?.();
		const startedAt = Date.now();
		try {
			const response = await this.fetchImpl(url.toString(), {
				method,
				headers: {
					Authorization: this.authorization,
					Accept: 'application/json',
					...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
					...headers,
				},
				body: body !== undefined ? JSON.stringify(body) : undefined,
				signal: controller.signal,
				redirect: 'error',
			});
			const text = await response.text();
			let parsed = null;
			try {
				parsed = text ? JSON.parse(text) : null;
			} catch {
				parsed = null;
			}
			return {
				status: response.status,
				body: parsed,
				retryAfter: response.headers?.get?.('retry-after') ?? null,
				latencyMs: Date.now() - startedAt,
				timedOut: false,
				networkError: false,
				error: parsed === null && text ? 'response is not JSON' : null,
			};
		} catch (error) {
			const timedOut = controller.signal.aborted;
			return {
				status: 0,
				body: null,
				retryAfter: null,
				latencyMs: Date.now() - startedAt,
				timedOut,
				networkError: !timedOut,
				error: timedOut ? `no answer within ${this.timeoutMs} ms` : String(error?.message ?? error),
			};
		} finally {
			clearTimeout(timer);
		}
	}

	/**
	 * @param {object} request
	 * @param {'GET'|'POST'|'PATCH'} request.method
	 * @param {string} request.path               e.g. /orders/order_123/payments
	 * @param {object} [request.query]
	 * @param {object} [request.body]
	 * @param {object} [request.headers]          extra headers (e.g. X-Refund-Idempotency)
	 * @param {boolean} [request.retry]           safe to repeat (default: GET only)
	 * @param {string} [request.reqId]            request / job id for the log
	 * @param {object} [request.logContext]       { paymentId, refundId, merchantId, amount, currency }
	 * @param {number} [request.deadline]         epoch ms after which no try may still be running
	 * @returns {Promise<{ ok: boolean, status: number, body: object|null, latencyMs: number,
	 *           attempts: number, timedOut: boolean, networkError: boolean, notSent: boolean,
	 *           uncertain: boolean, error: string|null }>}
	 */
	async request(request) {
		const method = request.method;
		const retry = request.retry ?? method === 'GET';
		const url = this.buildUrl(request.path, request.query);
		const logContext = { ...(request.logContext ?? {}), gatewayCode: 'razorpay' };
		const startedAt = Date.now();
		// A whole try must fit before the deadline (it is never cut short by it).
		const fits = (waitMs = 0) => request.deadline == null || Date.now() + waitMs + this.timeoutMs <= request.deadline;
		let attempts = 0;
		let reply;
		let uncertain = false;

		if (!fits()) {
			extraLogger(
				request.reqId,
				logContext,
				{ razorpay: 'request not sent', method, path: request.path, reason: 'operation deadline too close' },
				StepStatus.GATEWAY_REQUEST,
				logType.warn
			);
			return {
				ok: false,
				status: 0,
				body: null,
				latencyMs: 0,
				attempts: 0,
				timedOut: false,
				networkError: true,
				notSent: true,
				uncertain: false,
				error: 'not sent: the operation deadline is too close',
			};
		}

		for (;;) {
			attempts++;
			extraLogger(
				request.reqId,
				logContext,
				{
					razorpay: 'request',
					method,
					path: request.path,
					query: request.query,
					attempt: attempts,
					body: summarize(request.body),
				},
				StepStatus.GATEWAY_REQUEST,
				logType.debug
			);
			reply = await this.send(method, url, request.body, request.headers ?? {});
			const failedTransiently =
				reply.timedOut || reply.networkError || reply.status === 429 || (reply.status >= 500 && reply.status <= 599);
			if (reply.timedOut || reply.networkError || reply.status >= 500) uncertain = true;
			extraLogger(
				request.reqId,
				logContext,
				{
					razorpay: 'response',
					method,
					path: request.path,
					attempt: attempts,
					status: reply.status,
					latencyMs: reply.latencyMs,
					timedOut: reply.timedOut,
					networkError: reply.networkError,
					error: reply.error ?? undefined,
					body: summarize(reply.body),
				},
				StepStatus.GATEWAY_RESPONSE,
				reply.status >= 200 && reply.status < 300 ? logType.debug : logType.warn
			);
			if (!retry || !failedTransiently || attempts > this.maxRetries) break;
			const backoff = parseRetryAfter(reply.retryAfter) ?? this.retryBaseMs * 2 ** (attempts - 1);
			// No retry that could outlive the operation: the last answer stands.
			if (!fits(backoff)) break;
			if (backoff > 0) await sleep(backoff);
		}

		return {
			ok: reply.status >= 200 && reply.status < 300 && reply.body !== null,
			status: reply.status,
			body: reply.body,
			latencyMs: Date.now() - startedAt,
			attempts,
			timedOut: reply.timedOut,
			networkError: reply.networkError,
			notSent: false,
			// A 2xx answer settles it; anything else after an uncertain try stays uncertain.
			uncertain: uncertain && !(reply.status >= 200 && reply.status < 300),
			error: reply.error,
		};
	}
}

module.exports = { RazorpayTransport, summarize };
