const { closeDowntimeIfRecovered, noteDowntimeFailure, openDowntime } = require('./downtime.js');
const config = require('../../config.js');
const Gateway = require('../../database/models/gateway.js');
const { logType } = require('../../shared/loggers/types.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { CircuitState, DowntimeSource } = require('../../types/gatewayOutcome.js');
const { StepStatus } = require('../../types/stepStatus.js');

/**
 * Circuit breaker of one gateway (docs/CONTRACT.md 12.2), kept on the gateway document and
 * changed only with guarded atomic updates, so that concurrent payments reporting outcomes can
 * never skip or double a transition:
 *
 *   CLOSED --(failureThreshold consecutive failures)--> OPEN --(openMs elapsed)--> probe allowed
 *   probe allowed = OPEN past nextProbeAt, or HALF_OPEN (marked when routing sends a probe)
 *   probe success -> CLOSED (counters reset, downtime closed); probe failure -> OPEN, new nextProbeAt
 *
 * A failure is a TIMEOUT or a retryable FAILED. A decline is a healthy answer (the gateway worked,
 * the customer's payment was refused) and counts as a success, like SUCCESS and PENDING.
 */

/** @returns {object} Mongo filter: the circuit lets a probe through at `now` */
function probeDueFilter(now) {
	return {
		$or: [
			{ 'circuit.state': CircuitState.HALF_OPEN },
			{ 'circuit.state': CircuitState.OPEN, 'circuit.nextProbeAt': { $lte: now } },
		],
	};
}

/**
 * @param {object|null|undefined} circuit gateway.circuit
 * @param {Date} [now]
 * @returns {boolean} true when the circuit lets a probe through
 */
function isProbeDue(circuit, now = new Date()) {
	if (!circuit) return false;
	if (circuit.state === CircuitState.HALF_OPEN) return true;
	if (circuit.state !== CircuitState.OPEN) return false;
	return !circuit.nextProbeAt || new Date(circuit.nextProbeAt).getTime() <= now.getTime();
}

/**
 * @param {object|null|undefined} circuit gateway.circuit
 * @param {Date} [now]
 * @returns {boolean} true when the circuit is OPEN and its probe time has not come yet
 */
function isBlocking(circuit, now = new Date()) {
	return circuit?.state === CircuitState.OPEN && !isProbeDue(circuit, now);
}

/** @private the $set of a closed, reset circuit */
function closedCircuit(now) {
	return {
		'circuit.state': CircuitState.CLOSED,
		'circuit.consecutiveFailures': 0,
		'circuit.openedAt': null,
		'circuit.nextProbeAt': null,
		'circuit.lastTransitionAt': now,
		'circuit.reason': null,
	};
}

/** @private */
function logTransition(reqId, gatewayCode, from, to, reason) {
	extraLogger(
		reqId,
		{ gatewayCode },
		{ gatewayCode, from, to, reason },
		StepStatus.GATEWAY_CIRCUIT_CHANGED,
		to === CircuitState.CLOSED ? logType.info : logType.warn
	);
}

/**
 * Closes the circuit when a probe is due (OPEN past nextProbeAt, or HALF_OPEN): a healthy answer
 * from the gateway is the proof it is back. Closes the downtime when nothing else keeps it open.
 * @param {string} gatewayCode
 * @param {{ now?: Date, reqId?: string, reason?: string }} [options]
 * @returns {Promise<boolean>} true when the circuit was closed by this call
 */
async function closeIfProbeDue(gatewayCode, options = {}) {
	const now = options.now ?? new Date();
	const before = await Gateway.findOneAndUpdate(
		{ code: gatewayCode, ...probeDueFilter(now) },
		{ $set: closedCircuit(now) },
		{ returnDocument: 'before' }
	)
		.select('circuit')
		.lean()
		.exec();
	if (!before) return false;
	logTransition(
		options.reqId,
		gatewayCode,
		before.circuit.state,
		CircuitState.CLOSED,
		options.reason ?? 'probe succeeded'
	);
	await closeDowntimeIfRecovered(gatewayCode, { now, reqId: options.reqId });
	return true;
}

/**
 * Records a healthy answer of the gateway (SUCCESS, PENDING or a decline).
 * @param {string} gatewayCode
 * @param {{ now?: Date, reqId?: string }} [options]
 */
async function recordSuccess(gatewayCode, options = {}) {
	const now = options.now ?? new Date();
	if (await closeIfProbeDue(gatewayCode, { now, reqId: options.reqId, reason: 'probe attempt succeeded' })) return;
	await Gateway.updateOne(
		{ code: gatewayCode, 'circuit.state': CircuitState.CLOSED, 'circuit.consecutiveFailures': { $gt: 0 } },
		{ $set: { 'circuit.consecutiveFailures': 0 } }
	).exec();
}

/**
 * Records a failure of the gateway (TIMEOUT or retryable FAILED).
 * @param {string} gatewayCode
 * @param {{ errorCode?: string|null, now?: Date, reqId?: string }} [options]
 */
async function recordFailure(gatewayCode, options = {}) {
	const now = options.now ?? new Date();
	const errorCode = options.errorCode ?? null;
	const nextProbeAt = new Date(now.getTime() + config.gateways.circuit.openMs);

	// A probe failed: open again and wait another openMs.
	const probe = await Gateway.findOneAndUpdate(
		{ code: gatewayCode, ...probeDueFilter(now) },
		{
			$set: {
				'circuit.state': CircuitState.OPEN,
				'circuit.nextProbeAt': nextProbeAt,
				'circuit.lastTransitionAt': now,
				'circuit.reason': `Probe failed${errorCode ? ` (${errorCode})` : ''}`,
			},
			$inc: { 'circuit.consecutiveFailures': 1 },
		},
		{ returnDocument: 'before' }
	)
		.select('circuit')
		.lean()
		.exec();
	if (probe) {
		logTransition(options.reqId, gatewayCode, probe.circuit.state, CircuitState.OPEN, 'probe failed');
		await openDowntime(gatewayCode, {
			detectedBy: DowntimeSource.CIRCUIT_BREAKER,
			reason: 'Circuit re-opened after a failed probe',
			lastError: errorCode,
			now,
			reqId: options.reqId,
		});
		return;
	}

	// Closed: count the failure; the one that reaches the threshold opens the circuit.
	const counted = await Gateway.findOneAndUpdate(
		{ code: gatewayCode, 'circuit.state': CircuitState.CLOSED },
		{ $inc: { 'circuit.consecutiveFailures': 1 } },
		{ returnDocument: 'after' }
	)
		.select('circuit')
		.lean()
		.exec();
	if (!counted) {
		// Already OPEN and waiting: the failure only adds to the downtime record.
		await noteDowntimeFailure(gatewayCode, errorCode);
		return;
	}

	const threshold = config.gateways.circuit.failureThreshold;
	if (counted.circuit.consecutiveFailures < threshold) return;
	const reason = `${counted.circuit.consecutiveFailures} consecutive failures${errorCode ? ` (last: ${errorCode})` : ''}`;
	const opened = await Gateway.findOneAndUpdate(
		{
			code: gatewayCode,
			'circuit.state': CircuitState.CLOSED,
			'circuit.consecutiveFailures': { $gte: threshold },
		},
		{
			$set: {
				'circuit.state': CircuitState.OPEN,
				'circuit.openedAt': now,
				'circuit.nextProbeAt': nextProbeAt,
				'circuit.lastTransitionAt': now,
				'circuit.reason': reason,
			},
		},
		{ returnDocument: 'after' }
	)
		.select('circuit')
		.lean()
		.exec();
	if (!opened) {
		// A concurrent failure opened it first: this one counts against that downtime.
		await noteDowntimeFailure(gatewayCode, errorCode);
		return;
	}
	logTransition(options.reqId, gatewayCode, CircuitState.CLOSED, CircuitState.OPEN, reason);
	await openDowntime(gatewayCode, {
		detectedBy: DowntimeSource.CIRCUIT_BREAKER,
		reason,
		lastError: errorCode,
		now,
		reqId: options.reqId,
	});
}

/**
 * Marks an OPEN circuit whose probe time has come as HALF_OPEN: routing is sending a probe.
 * @param {string} gatewayCode
 * @param {{ now?: Date, reqId?: string }} [options]
 * @returns {Promise<boolean>} true when this call made the transition
 */
async function markHalfOpen(gatewayCode, options = {}) {
	const now = options.now ?? new Date();
	const result = await Gateway.updateOne(
		{ code: gatewayCode, 'circuit.state': CircuitState.OPEN, 'circuit.nextProbeAt': { $lte: now } },
		{
			$set: {
				'circuit.state': CircuitState.HALF_OPEN,
				'circuit.lastTransitionAt': now,
				'circuit.reason': 'Probe in progress',
			},
		}
	).exec();
	if (result.modifiedCount !== 1) return false;
	logTransition(options.reqId, gatewayCode, CircuitState.OPEN, CircuitState.HALF_OPEN, 'probe allowed');
	return true;
}

/**
 * Manual reset from the panel: CLOSED, counters zeroed, downtime closed (unless health is DOWN).
 * @param {string} gatewayCode
 * @param {{ now?: Date, reqId?: string }} [options]
 * @returns {Promise<string|null>} the state before the reset, null when the gateway does not exist
 */
async function resetCircuit(gatewayCode, options = {}) {
	const now = options.now ?? new Date();
	const before = await Gateway.findOneAndUpdate(
		{ code: gatewayCode },
		{ $set: closedCircuit(now) },
		{ returnDocument: 'before' }
	)
		.select('circuit')
		.lean()
		.exec();
	if (!before) return null;
	const previous = before.circuit?.state ?? CircuitState.CLOSED;
	if (previous !== CircuitState.CLOSED) {
		logTransition(options.reqId, gatewayCode, previous, CircuitState.CLOSED, 'manual reset');
	}
	await closeDowntimeIfRecovered(gatewayCode, { now, reqId: options.reqId });
	return previous;
}

module.exports = {
	isProbeDue,
	isBlocking,
	closeIfProbeDue,
	recordSuccess,
	recordFailure,
	markHalfOpen,
	resetCircuit,
};
