const { closeIfProbeDue } = require('./circuitBreaker.js');
const { closeDowntimeIfRecovered, noteDowntimeFailure, openDowntime } = require('./downtime.js');
const { rawSuccessRate, resolvedCount, windowStats } = require('./metrics.js');
const config = require('../../config.js');
const Gateway = require('../../database/models/gateway.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { logType } = require('../../shared/loggers/types.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { DowntimeSource, HealthStatus } = require('../../types/gatewayOutcome.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');
const { listUsableMerchants, resolveMerchantClient } = require('../payment/gateways/merchantClients.js');

/** Probe error of a gateway that has no credentials to probe with (health left as it is). */
const NO_CREDENTIALS = 'no merchant credentials';

/**
 * Whether `gatewayCode` is a credentials-only acquirer (docs/CONTRACT.md 13.6). The registered
 * client decides when there is one (a code-backed client written since wins over the row's flag).
 * Without a client the ROW decides: the registry is per process, so a process that has not
 * registered the generic client yet (the acquirer was created by another process) must still not
 * count the missing client as a failed probe.
 * @param {string} gatewayCode
 * @returns {Promise<boolean>}
 */
async function isCredentialsOnly(gatewayCode) {
	if (GatewayFactory.has(gatewayCode)) return GatewayFactory.getClient(gatewayCode).credentialsOnly === true;
	const row = await Gateway.findOne({ code: gatewayCode }).select('credentialsOnly').lean().exec();
	return row?.credentialsOnly === true;
}

/**
 * The client a platform-level probe of `gatewayCode` uses:
 *  - a credentials-only acquirer (isCredentialsOnly): null, it is never probed
 *  - a client without merchant credentials, or one with platform keys: the registered instance
 *  - else the client of one merchant with ACTIVE, verified credentials (most recently verified
 *    first; one whose credentials cannot be used is skipped)
 *  - else null: nothing to probe with. That is not an outage - the gateway's health is left alone,
 *    so routing is not blocked for merchants who do add credentials
 * Which merchant's account was used is not reported (the result never names a merchant).
 * @param {string} gatewayCode
 * @returns {Promise<{ client: object, source: 'platform'|'merchant' }|null>}
 */
async function probeClientFor(gatewayCode, exclude = new Set()) {
	// A credentials-only acquirer has no integration: there is nothing to probe, with any account.
	if (await isCredentialsOnly(gatewayCode)) return null;
	const shared = GatewayFactory.getClient(gatewayCode);
	if (!shared.usesMerchantCredentials || shared.isConfigured()) return { client: shared, source: 'platform' };
	for (const merchantId of await listUsableMerchants(gatewayCode)) {
		if (exclude.has(merchantId)) continue;
		const resolved = await resolveMerchantClient(gatewayCode, merchantId);
		if (resolved.ok) return { client: resolved.client, source: 'merchant', merchantId };
	}
	return null;
}

/** Merchant accounts a probe tries when the gateway refuses one merchant's keys. */
const MAX_MERCHANT_PROBES = 3;

/** Consecutive failed probes that take a gateway DOWN, and successes that bring it back. */
const DOWN_AFTER_FAILURES = 2;
const UP_AFTER_SUCCESSES = 2;

/**
 * @typedef {object} ProbeOutcome
 * @property {string} gatewayCode
 * @property {{ healthy: boolean, latencyMs: number, error: string|null }} probe
 * @property {string} previousStatus HealthStatus before the probe
 * @property {string} status         HealthStatus after the probe
 * @property {boolean} [skipped]     true: no credentials to probe with, health unchanged
 */

/** @private */
function logHealthChange(reqId, gatewayCode, from, to, probe) {
	extraLogger(
		reqId,
		{ gatewayCode },
		{ gatewayCode, from, to, latencyMs: probe.latencyMs, error: probe.error },
		StepStatus.GATEWAY_HEALTH_CHANGED,
		to === HealthStatus.UP ? logType.info : logType.warn
	);
}

/**
 * Status of a gateway that answered its probe: DEGRADED when the routing window holds enough
 * resolved attempts and their raw success rate is below config.routing.degradedBelowSuccessRate.
 * @private
 */
async function statusFromTraffic(gatewayCode, now) {
	const stats = (await windowStats([gatewayCode], { now })).get(gatewayCode);
	const rate = rawSuccessRate(stats);
	if (
		resolvedCount(stats) >= config.routing.minSamples &&
		rate !== null &&
		rate < config.routing.degradedBelowSuccessRate
	) {
		return HealthStatus.DEGRADED;
	}
	return HealthStatus.UP;
}

/** @private applies a healthy probe */
async function applyHealthy(gatewayCode, probe, now, reqId) {
	const after = await Gateway.findOneAndUpdate(
		{ code: gatewayCode },
		{
			$inc: { 'health.consecutiveSuccesses': 1 },
			$set: {
				'health.consecutiveFailures': 0,
				'health.lastCheckedAt': now,
				'health.lastUpAt': now,
				'health.lastLatencyMs': probe.latencyMs,
				'health.lastError': null,
			},
		},
		{ returnDocument: 'after' }
	)
		.select('health')
		.lean()
		.exec();
	if (!after) return null;

	const previous = after.health.status ?? HealthStatus.UP;
	const next =
		previous === HealthStatus.DOWN && after.health.consecutiveSuccesses < UP_AFTER_SUCCESSES
			? HealthStatus.DOWN
			: await statusFromTraffic(gatewayCode, now);

	let status = previous;
	if (next !== previous) {
		const changed = await Gateway.updateOne(
			{ code: gatewayCode, 'health.status': previous },
			{ $set: { 'health.status': next } }
		).exec();
		if (changed.modifiedCount === 1) {
			status = next;
			logHealthChange(reqId, gatewayCode, previous, next, probe);
		}
	}
	// A healthy answer is also the probe an open circuit is waiting for.
	await closeIfProbeDue(gatewayCode, { now, reqId, reason: 'healthy health-check probe' });
	if (previous === HealthStatus.DOWN && status !== HealthStatus.DOWN) {
		await closeDowntimeIfRecovered(gatewayCode, { now, reqId });
	}
	return { previousStatus: previous, status };
}

/** @private applies a failed probe */
async function applyUnhealthy(gatewayCode, probe, now, reqId) {
	const error = probe.error ?? 'health check failed';
	const after = await Gateway.findOneAndUpdate(
		{ code: gatewayCode },
		{
			$inc: { 'health.consecutiveFailures': 1 },
			$set: {
				'health.consecutiveSuccesses': 0,
				'health.lastCheckedAt': now,
				'health.lastLatencyMs': probe.latencyMs ?? null,
				'health.lastError': error,
			},
		},
		{ returnDocument: 'after' }
	)
		.select('health')
		.lean()
		.exec();
	if (!after) return null;

	const previous = after.health.status ?? HealthStatus.UP;
	if (previous === HealthStatus.DOWN) {
		await noteDowntimeFailure(gatewayCode, error);
		return { previousStatus: previous, status: previous };
	}
	if (after.health.consecutiveFailures < DOWN_AFTER_FAILURES) return { previousStatus: previous, status: previous };

	const changed = await Gateway.updateOne(
		{ code: gatewayCode, 'health.status': previous },
		{ $set: { 'health.status': HealthStatus.DOWN, 'health.lastDownAt': now } }
	).exec();
	if (changed.modifiedCount !== 1) return { previousStatus: previous, status: previous };
	logHealthChange(reqId, gatewayCode, previous, HealthStatus.DOWN, probe);
	await openDowntime(gatewayCode, {
		detectedBy: DowntimeSource.HEALTH_CHECK,
		reason: `${after.health.consecutiveFailures} consecutive failed health checks`,
		lastError: error,
		now,
		reqId,
	});
	return { previousStatus: previous, status: HealthStatus.DOWN };
}

/**
 * Probes one gateway with its client's healthCheck() and updates `health` (docs/CONTRACT.md
 * 12.2). The client is the platform one, or one merchant's for a gateway whose merchants bring
 * their own accounts and that has no platform keys (probeClientFor). With nothing to probe with
 * the outcome is `skipped: true`, probe error 'no merchant credentials', health unchanged.
 * One probe per gateway at a time (`lockKey.gatewayProbe`); a busy lock throws 409 RESOURCE_LOCKED.
 * @param {string} gatewayCode
 * @param {{ reqId?: string, now?: () => Date }} [options]
 * @returns {Promise<ProbeOutcome|null>} null when the gateway does not exist
 */
async function probeGateway(gatewayCode, options = {}) {
	const reqId = options.reqId ?? '';
	const clock = options.now ?? (() => new Date());
	return lockManager.withLock(
		lockKey.gatewayProbe(gatewayCode),
		async () => {
			let probe = null;
			// A merchant's keys refused by the gateway (revoked, rotated) are that merchant's problem,
			// not an outage: the probe moves on to another merchant's account and, if none is left,
			// leaves the health as it is. Only the platform keys' refusal counts as a failed probe.
			const refused = new Set();
			for (let tries = 0; probe === null && tries < MAX_MERCHANT_PROBES; tries++) {
				let prober;
				try {
					prober = await probeClientFor(gatewayCode, refused);
				} catch (error) {
					prober = { error };
				}
				if (prober === null) break;
				try {
					if (prober.error) throw prober.error;
					const answer = await prober.client.healthCheck(reqId);
					if (prober.source === 'merchant' && answer?.credentialsRejected === true) {
						refused.add(prober.merchantId);
						continue;
					}
					probe = {
						healthy: answer?.healthy === true,
						latencyMs: Number.isFinite(answer?.latencyMs) ? answer.latencyMs : 0,
						error: answer?.healthy === true ? null : (answer?.error ?? 'health check failed'),
					};
				} catch (error) {
					probe = { healthy: false, latencyMs: 0, error: error?.message ?? 'health check failed' };
				}
			}
			if (probe === null) {
				const row = await Gateway.findOne({ code: gatewayCode }).select('health').lean().exec();
				if (!row) return null;
				const status = row.health?.status ?? HealthStatus.UP;
				return {
					gatewayCode,
					probe: { healthy: false, latencyMs: 0, error: NO_CREDENTIALS },
					skipped: true,
					previousStatus: status,
					status,
				};
			}
			const now = clock();
			const applied = probe.healthy
				? await applyHealthy(gatewayCode, probe, now, reqId)
				: await applyUnhealthy(gatewayCode, probe, now, reqId);
			if (!applied) return null;
			return { gatewayCode, probe, ...applied };
		},
		{ ttlMs: config.gateways.timeoutMs + 5000, waitMs: 0 }
	);
}

module.exports = { DOWN_AFTER_FAILURES, UP_AFTER_SUCCESSES, NO_CREDENTIALS, probeGateway, probeClientFor };
