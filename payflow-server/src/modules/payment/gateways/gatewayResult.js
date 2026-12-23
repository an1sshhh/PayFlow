const {
	GatewayOutcome,
	GatewayOperation,
	GatewayErrorCode,
	isRetryableGatewayError,
} = require('../../../types/gatewayOutcome.js');

/**
 * Builds a complete, normalized GatewayResult (see IGatewayClient.js) from the fields a client
 * knows. Every key is always present, so callers never have to guard against `undefined`.
 *
 * `retryable` is derived when not given: TIMEOUT -> true; FAILED -> isRetryableGatewayError(code);
 * SUCCESS / PENDING -> false.
 *
 * @param {Partial<import('./IGatewayClient').GatewayResult> & { outcome: string, operation: string, gatewayCode: string }} fields
 * @returns {import('./IGatewayClient').GatewayResult}
 */
function buildGatewayResult(fields) {
	if (!Object.values(GatewayOutcome).includes(fields.outcome)) {
		throw new Error(`buildGatewayResult: unknown outcome "${fields.outcome}"`);
	}
	if (!Object.values(GatewayOperation).includes(fields.operation)) {
		throw new Error(`buildGatewayResult: unknown operation "${fields.operation}"`);
	}

	let error = null;
	if (fields.outcome === GatewayOutcome.FAILED || fields.outcome === GatewayOutcome.TIMEOUT) {
		const fallbackCode =
			fields.outcome === GatewayOutcome.TIMEOUT ? GatewayErrorCode.GATEWAY_TIMEOUT : GatewayErrorCode.GATEWAY_ERROR;
		error = {
			code: fields.error?.code ?? fallbackCode,
			message:
				fields.error?.message ?? (fields.outcome === GatewayOutcome.TIMEOUT ? 'Gateway timed out' : 'Gateway error'),
		};
	}

	let retryable = false;
	if (fields.outcome === GatewayOutcome.TIMEOUT) retryable = true;
	else if (fields.outcome === GatewayOutcome.FAILED)
		retryable = fields.retryable ?? isRetryableGatewayError(error.code);

	return {
		outcome: fields.outcome,
		operation: fields.operation,
		gatewayCode: fields.gatewayCode,
		retryable,
		gatewayRef: fields.gatewayRef ?? null,
		gatewayRefundRef: fields.gatewayRefundRef ?? null,
		gatewayStatus: fields.gatewayStatus ?? null,
		acquirerCode: fields.acquirerCode ?? null,
		acquirerMessage: fields.acquirerMessage ?? null,
		amount: fields.amount ?? null,
		fee: fields.fee ?? null,
		error,
		latencyMs: fields.latencyMs ?? 0,
		nextAction: fields.outcome === GatewayOutcome.PENDING ? (fields.nextAction ?? null) : null,
		paidMethod: fields.paidMethod ?? null,
		raw: fields.raw ?? {},
	};
}

module.exports = { buildGatewayResult };
