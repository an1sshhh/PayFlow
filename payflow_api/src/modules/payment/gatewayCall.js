const { GatewayFactory } = require('./gateways/GatewayFactory.js');
const { buildGatewayResult } = require('./gateways/gatewayResult.js');
const config = require('../../config.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { GatewayErrorCode, GatewayOutcome } = require('../../types/gatewayOutcome.js');
const { StepStatus } = require('../../types/stepStatus.js');

// A client that neither answers nor fails is cut off a little after the gateway's own timeout.
const HARD_TIMEOUT_GRACE_MS = 2000;

/**
 * Calls one operation of a gateway client and ALWAYS comes back with a normalized GatewayResult.
 * The payment and refund flows therefore have a single shape to decide on:
 *
 *   - the client answered                      -> its result
 *   - no client is registered for the code     -> FAILED, GATEWAY_UNAVAILABLE, retryable
 *   - the client threw                         -> FAILED, GATEWAY_ERROR, retryable
 *   - the client returned something unusable   -> FAILED, GATEWAY_ERROR, retryable
 *   - the client did not answer in time        -> TIMEOUT (the outcome is unknown: the caller
 *                                                 must find out later, never assume a failure)
 *
 *   const result = await callGateway(code, GatewayOperation.AUTHORIZE, ctx.requestId, (client) =>
 *     client.authorize(ctx.requestId, request));
 *
 * @param {string} gatewayCode
 * @param {string} operation GatewayOperation
 * @param {string} reqId request id for logging
 * @param {(client: import('./gateways/IGatewayClient')) => Promise<import('./gateways/IGatewayClient').GatewayResult>} invoke
 * @param {{ timeoutMs?: number }} [options] hard limit; default the client's operationTimeoutMs, else
 *        config.gateways.timeoutMs + grace
 * @returns {Promise<import('./gateways/IGatewayClient').GatewayResult>}
 */
async function callGateway(gatewayCode, operation, reqId, invoke, options = {}) {
	const startedAt = Date.now();
	const elapsed = () => Date.now() - startedAt;

	let client;
	try {
		client = GatewayFactory.getClient(gatewayCode);
	} catch (error) {
		return buildGatewayResult({
			outcome: GatewayOutcome.FAILED,
			operation,
			gatewayCode,
			retryable: true,
			error: { code: GatewayErrorCode.GATEWAY_UNAVAILABLE, message: error.message },
			latencyMs: elapsed(),
		});
	}

	const timeoutMs = options.timeoutMs ?? client.operationTimeoutMs ?? config.gateways.timeoutMs + HARD_TIMEOUT_GRACE_MS;
	let timer = null;
	const deadline = new Promise((resolve) => {
		timer = setTimeout(() => resolve(null), timeoutMs);
		timer.unref();
	});

	try {
		const result = await Promise.race([Promise.resolve().then(() => invoke(client)), deadline]);
		if (result === null) {
			extraLogger(reqId, { gatewayCode }, { operation, timeoutMs }, StepStatus.GATEWAY_RESPONSE, 'warn');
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
		extraLogger(reqId, { gatewayCode }, { operation, error: error.message }, StepStatus.GATEWAY_RESPONSE, 'error');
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

Object.assign(module.exports, { callGateway });
