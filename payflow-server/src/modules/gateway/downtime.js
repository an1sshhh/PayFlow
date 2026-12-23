const { isDuplicateKeyError } = require('../../database/index.js');
const Gateway = require('../../database/models/gateway.js');
const GatewayDowntime = require('../../database/models/gatewayDowntime.js');
const { logType } = require('../../shared/loggers/types.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { CircuitState, HealthStatus } = require('../../types/gatewayOutcome.js');
const { StepStatus } = require('../../types/stepStatus.js');

/**
 * Downtime windows of a gateway (collection `gateway_downtimes`). At most one window per gateway
 * is open at a time - the unique partial index on `isOpen` enforces it - and both detectors (the
 * health check and the circuit breaker) share it: whoever sees the gateway fail first opens it,
 * and it closes only when neither detector considers the gateway down any more.
 */

/**
 * Opens a downtime window, or - when one is already open - counts the failure against it.
 * @param {string} gatewayCode
 * @param {{ detectedBy: string, reason: string, lastError?: string|null, now?: Date, reqId?: string }} input
 * @returns {Promise<{ opened: boolean, downtime: object|null }>}
 */
async function openDowntime(gatewayCode, input) {
	const now = input.now ?? new Date();
	try {
		const downtime = await GatewayDowntime.create({
			gatewayCode,
			isOpen: true,
			startedAt: now,
			detectedBy: input.detectedBy,
			reason: input.reason ?? '',
			lastError: input.lastError ?? null,
			failureCount: 1,
		});
		extraLogger(
			input.reqId,
			{ gatewayCode },
			{ gatewayCode, downtimeId: downtime._id, detectedBy: input.detectedBy, reason: input.reason },
			StepStatus.GATEWAY_DOWNTIME_STARTED,
			logType.warn
		);
		return { opened: true, downtime: downtime.toObject() };
	} catch (error) {
		if (!isDuplicateKeyError(error)) throw error;
		await noteDowntimeFailure(gatewayCode, input.lastError);
		return { opened: false, downtime: await GatewayDowntime.findOne({ gatewayCode, isOpen: true }).lean().exec() };
	}
}

/**
 * Counts one more failure against the open window (no-op when none is open).
 * @param {string} gatewayCode
 * @param {string|null} [lastError]
 */
async function noteDowntimeFailure(gatewayCode, lastError) {
	const update = { $inc: { failureCount: 1 } };
	if (lastError) update.$set = { lastError };
	await GatewayDowntime.updateOne({ gatewayCode, isOpen: true }, update).exec();
}

/**
 * Closes the open window of a gateway.
 * @param {string} gatewayCode
 * @param {{ now?: Date, reqId?: string }} [options]
 * @returns {Promise<object|null>} the closed window, null when none was open
 */
async function closeDowntime(gatewayCode, options = {}) {
	const now = options.now ?? new Date();
	const open = await GatewayDowntime.findOne({ gatewayCode, isOpen: true }).lean().exec();
	if (!open) return null;
	const durationMs = Math.max(0, now.getTime() - new Date(open.startedAt).getTime());
	const closed = await GatewayDowntime.findOneAndUpdate(
		{ _id: open._id, isOpen: true },
		{ $set: { isOpen: false, endedAt: now, durationMs } },
		{ returnDocument: 'after' }
	)
		.lean()
		.exec();
	if (closed) {
		extraLogger(
			options.reqId,
			{ gatewayCode },
			{ gatewayCode, downtimeId: closed._id, durationMs, failureCount: closed.failureCount },
			StepStatus.GATEWAY_DOWNTIME_ENDED
		);
	}
	return closed;
}

/**
 * Closes the open window when the gateway is down for neither detector any more: health is not
 * DOWN and the circuit is CLOSED (a half-open circuit has not recovered yet).
 * @param {string} gatewayCode
 * @param {{ now?: Date, reqId?: string }} [options]
 * @returns {Promise<object|null>} the closed window, or null
 */
async function closeDowntimeIfRecovered(gatewayCode, options = {}) {
	const gateway = await Gateway.findOne({ code: gatewayCode }).select('health circuit').lean().exec();
	if (!gateway) return null;
	const circuitState = gateway.circuit?.state ?? CircuitState.CLOSED;
	if (gateway.health?.status === HealthStatus.DOWN || circuitState !== CircuitState.CLOSED) return null;
	return closeDowntime(gatewayCode, options);
}

module.exports = { openDowntime, noteDowntimeFailure, closeDowntime, closeDowntimeIfRecovered };
