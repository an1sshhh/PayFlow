const http = require('http');
const https = require('https');
const { performance } = require('perf_hooks');

const { pinnedLookup } = require('./urlGuard.js');

/**
 * The HTTP side of a webhook delivery: one POST with a timeout, never following redirects, never
 * throwing. Whatever happens comes back as an attempt record for the delivery log.
 *
 * Node's http / https client is used (not fetch) because it takes a `lookup`: in strict mode
 * (production) every connection goes through urlGuard.pinnedLookup(), so the addresses that are
 * vetted are the addresses that are connected to (no DNS rebinding to an internal address).
 */

/** Characters of the receiver's answer kept in the delivery log. */
const RESPONSE_BODY_LOG_LIMIT = 2000;
// Bytes read from the receiver before the connection is dropped: enough for the log, and a
// receiver that streams forever cannot hold the worker.
const RESPONSE_BODY_READ_LIMIT = 16 * 1024;
const ERROR_LOG_LIMIT = 300;

/**
 * @typedef {object} AttemptResult
 * @property {Date} startedAt
 * @property {number} durationMs
 * @property {number|null} statusCode  null = no HTTP response (timeout, connection error)
 * @property {boolean} success         true for a 2xx answer
 * @property {string|null} error       'HTTP 500', 'timeout after 5000 ms', 'ECONNREFUSED: ...'
 * @property {string|null} responseBody first RESPONSE_BODY_LOG_LIMIT characters of the answer
 */

/** One readable line for the delivery log out of whatever the HTTP client threw. */
function describeFetchError(error, timeoutMs) {
	if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return `timeout after ${timeoutMs} ms`;
	const cause = error?.cause;
	const code = cause?.code ?? error?.code;
	const message = cause?.message || error?.message || 'request failed';
	const line = code && !String(message).includes(code) ? `${code}: ${message}` : String(message);
	return line.slice(0, ERROR_LOG_LIMIT);
}

/**
 * POSTs a webhook body. A 2xx answer is a success; a non-2xx answer (redirects included: they are
 * not followed), a timeout and a network error are failures.
 *
 * @param {object} request
 * @param {string} request.url
 * @param {string} request.body the exact bytes that were signed
 * @param {Record<string, string>} request.headers
 * @param {number} request.timeoutMs covers connecting, the response headers and the body prefix
 * @param {Function} [request.lookup] resolver for the connection (default: urlGuard.pinnedLookup(),
 *        which is undefined - the system resolver - in relaxed mode)
 * @returns {Promise<AttemptResult>}
 */
function sendWebhook(request) {
	const startedAt = new Date();
	const startedTick = performance.now();
	const elapsed = () => Math.max(0, Math.round(performance.now() - startedTick));

	return new Promise((resolve) => {
		let settled = false;
		let timer = null;
		let finishBody = null;
		const finish = (fields) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve({ startedAt, durationMs: elapsed(), ...fields });
		};
		const failed = (error) =>
			finish({
				statusCode: null,
				success: false,
				error: describeFetchError(error, request.timeoutMs),
				responseBody: null,
			});

		let url;
		try {
			url = new URL(request.url);
		} catch (error) {
			failed(error);
			return;
		}
		const client = url.protocol === 'https:' ? https : http;
		const body = Buffer.from(request.body ?? '', 'utf8');
		const lookup = request.lookup ?? pinnedLookup();

		let outgoing;
		try {
			outgoing = client.request(
				url,
				{
					method: 'POST',
					headers: { ...request.headers, 'Content-Length': String(body.length) },
					agent: false,
					...(lookup ? { lookup } : {}),
				},
				(response) => {
					const success = response.statusCode >= 200 && response.statusCode < 300;
					const chunks = [];
					let received = 0;
					const done = () => {
						// Headers arrived: a stalled body keeps what arrived (the timeout ends it, not fails it).
						finishBody = null;
						finish({
							statusCode: response.statusCode,
							success,
							error: success ? null : `HTTP ${response.statusCode}`,
							responseBody: Buffer.concat(chunks).toString('utf8').slice(0, RESPONSE_BODY_LOG_LIMIT),
						});
						response.destroy();
					};
					response.on('data', (chunk) => {
						chunks.push(chunk);
						received += chunk.length;
						if (received >= RESPONSE_BODY_READ_LIMIT) done();
					});
					response.on('end', done);
					// The receiver cut the connection while streaming: keep what arrived.
					response.on('error', done);
					response.on('aborted', done);
					finishBody = done;
				}
			);
		} catch (error) {
			failed(error);
			return;
		}

		timer = setTimeout(() => {
			const timeout = new Error(`timeout after ${request.timeoutMs} ms`);
			timeout.name = 'TimeoutError';
			if (finishBody) finishBody();
			else failed(timeout);
			outgoing.destroy(timeout);
		}, request.timeoutMs);
		timer.unref?.();

		outgoing.on('error', failed);
		outgoing.end(body);
	});
}

module.exports = { RESPONSE_BODY_LOG_LIMIT, sendWebhook, describeFetchError };
