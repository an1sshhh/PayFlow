const { buildGatewayResult } = require('./gateways/gatewayResult.js');
const { resolveMerchantClient, UnavailableReason } = require('./gateways/merchantClients.js');
const config = require('../../config.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { GatewayErrorCode, GatewayOperation, GatewayOutcome } = require('../../types/gatewayOutcome.js');
const { StepStatus } = require('../../types/stepStatus.js');

// A client that neither answers nor fails is cut off a little after the gateway's own timeout.
const HARD_TIMEOUT_GRACE_MS = 2000;
// raw.merchantCredentials of a call that was not made for want of the merchant's credentials.
const CREDENTIALS_UNAVAILABLE = 'UNAVAILABLE';

/**
 * The result of a merchant-scoped call that could not be made because the merchant has no usable
 * credentials for the gateway (no entry, entry DISABLED or unverified, unreadable, refused): FAILED,
 * GATEWAY_UNAVAILABLE, retryable, `gatewayStatus` null - it says nothing about the transaction, so
 * no caller fails a payment or a refund on it (a status read stays unknown, like a timeout) - and
 * `raw.merchantCredentials: 'UNAVAILABLE'` (see isCredentialsUnavailable).
 */
function credentialsUnavailable(gatewayCode, operation, resolution, latencyMs) {
	return buildGatewayResult({
		outcome: GatewayOutcome.FAILED,
		operation,
		gatewayCode,
		retryable: true,
		error: { code: GatewayErrorCode.GATEWAY_UNAVAILABLE, message: resolution.message },
		latencyMs,
		raw: { merchantCredentials: CREDENTIALS_UNAVAILABLE, reason: resolution.reason },
	});
}

/**
 * @param {import('./gateways/IGatewayClient').GatewayResult|null|undefined} result
 * @returns {boolean} true when the call was not made for want of the merchant's credentials (not
 *          the gateway's fault: routing metrics and the circuit breaker must not count it)
 */
function isCredentialsUnavailable(result) {
	return result?.raw?.merchantCredentials === CREDENTIALS_UNAVAILABLE;
}

/**
 * Calls one operation of a gateway client and ALWAYS comes back with a normalized GatewayResult.
 * The payment and refund flows therefore have a single shape to decide on:
 *
 *   - the client answered                      -> its result
 *   - the merchant has no usable credentials   -> FAILED, GATEWAY_UNAVAILABLE, retryable,
 *     (or no client is registered for the code)   raw.merchantCredentials UNAVAILABLE
 *   - the client threw or returned something   -> AUTHORIZE: TIMEOUT, the acquirer may have taken the
 *     unusable                                    payment (raw.clientError says what happened); any
 *                                                 other operation: FAILED, GATEWAY_ERROR, retryable
 *   - the client did not answer in time        -> TIMEOUT (the outcome is unknown: the caller
 *                                                 must find out later, never assume a failure)
 *
 * Every call is made with the client of the MERCHANT's own account (gateways/merchantClients.js):
 * pass `merchantId`, or a `resolved` resolution the caller already made. There is no fallback to
 * another merchant's credentials or to platform keys.
 *
 *   const result = await callGateway(code, GatewayOperation.AUTHORIZE, ctx.requestId, (client) =>
 *     client.authorize(ctx.requestId, request), { merchantId: payment.merchantId });
 *
 * @param {string} gatewayCode
 * @param {string} operation GatewayOperation
 * @param {string} reqId request id for logging
 * @param {(client: import('./gateways/IGatewayClient')) => Promise<import('./gateways/IGatewayClient').GatewayResult>} invoke
 * @param {{ merchantId?: string, paymentId?: string, refundId?: string|null, resolved?: object,
 *          timeoutMs?: number }} options merchantId: whose account to use; paymentId, refundId: what
 *        the call is about (log lines only); resolved: a resolveMerchantClient() answer to use
 *        instead; timeoutMs: hard limit (default the client's operationTimeoutMs, else
 *        config.gateways.timeoutMs + grace)
 * @returns {Promise<import('./gateways/IGatewayClient').GatewayResult>}
 */
async function callGateway(gatewayCode, operation, reqId, invoke, options = {}) {
	const startedAt = Date.now();
	const elapsed = () => Date.now() - startedAt;
	const { merchantId, paymentId, refundId } = options;
	const about = { gatewayCode, merchantId, paymentId, refundId };

	let resolution = options.resolved;
	if (!resolution) {
		try {
			resolution = await resolveMerchantClient(gatewayCode, options.merchantId);
		} catch (error) {
			// The credential store could not be read: no call is made (nothing is known about the
			// transaction), exactly like missing credentials.
			resolution = {
				ok: false,
				reason: 'STORE_ERROR',
				message: `Merchant credentials could not be read: ${error.message}`,
			};
		}
	}
	if (!resolution?.ok) {
		const unavailable = resolution ?? { reason: UnavailableReason.NO_CLIENT, message: 'No client' };
		extraLogger(
			reqId,
			about,
			{ operation, ...about, reason: unavailable.reason, message: unavailable.message },
			StepStatus.GATEWAY_RESPONSE,
			'warn'
		);
		return credentialsUnavailable(gatewayCode, operation, unavailable, elapsed());
	}
	const client = resolution.client;

	const timeoutMs = options.timeoutMs ?? client.operationTimeoutMs ?? config.gateways.timeoutMs + HARD_TIMEOUT_GRACE_MS;
	let timer = null;
	const deadline = new Promise((resolve) => {
		timer = setTimeout(() => resolve(null), timeoutMs);
		timer.unref();
	});

	try {
		const result = await Promise.race([Promise.resolve().then(() => invoke(client)), deadline]);
		if (result === null) {
			extraLogger(reqId, about, { operation, ...about, timeoutMs }, StepStatus.GATEWAY_RESPONSE, 'warn');
			return buildGatewayResult({
				outcome: GatewayOutcome.TIMEOUT,
				operation,
				gatewayCode,
				error: { code: GatewayErrorCode.GATEWAY_TIMEOUT, message: `No answer from ${gatewayCode} in ${timeoutMs} ms` },
				latencyMs: elapsed(),
			});
		}
		if (!result || !Object.values(GatewayOutcome).includes(result.outcome)) {
			throw new Error(`${gatewayCode} returned a result without a known outcome`);
		}
		return result;
	} catch (error) {
		extraLogger(reqId, about, { operation, ...about, error: error.message }, StepStatus.GATEWAY_RESPONSE, 'error');
		if (operation === GatewayOperation.AUTHORIZE) {
			return buildGatewayResult({
				outcome: GatewayOutcome.TIMEOUT,
				operation,
				gatewayCode,
				error: { code: GatewayErrorCode.GATEWAY_TIMEOUT, message: `${gatewayCode} gave no usable answer` },
				latencyMs: elapsed(),
				raw: { clientError: String(error?.message ?? error).slice(0, 300) },
			});
		}
		return buildGatewayResult({
			outcome: GatewayOutcome.FAILED,
			operation,
			gatewayCode,
			retryable: true,
			error: { code: GatewayErrorCode.GATEWAY_ERROR, message: error.message || 'Gateway call failed' },
			latencyMs: elapsed(),
		});
	} finally {
		clearTimeout(timer);
	}
}

Object.assign(module.exports, { callGateway, isCredentialsUnavailable, CREDENTIALS_UNAVAILABLE });
