const config = require('../../config.js');
const { isDuplicateKeyError } = require('../../database/index.js');
const GatewayMetric = require('../../database/models/gatewayMetric.js');
const { newId } = require('../../shared/utils/ids.js');
const { GatewayOutcome } = require('../../types/gatewayOutcome.js');

const { metricBucketStart } = GatewayMetric;

/** Average latency assumed for a gateway that has no latency sample at all. */
const DEFAULT_LATENCY_MS = 300;

/**
 * @typedef {object} WindowStats
 * Sum of the metric buckets of one gateway over a time window.
 * @property {number} attempts
 * @property {number} success
 * @property {number} declined
 * @property {number} gatewayErrors
 * @property {number} timeouts
 * @property {number} pending
 * @property {number} latencySumMs
 * @property {number} latencyCount
 * @property {number} latencyMaxMs
 * @property {number} amountSuccess minor units
 */

/** @returns {WindowStats} */
function emptyStats() {
	return {
		attempts: 0,
		success: 0,
		declined: 0,
		gatewayErrors: 0,
		timeouts: 0,
		pending: 0,
		latencySumMs: 0,
		latencyCount: 0,
		latencyMaxMs: 0,
		amountSuccess: 0,
	};
}

/**
 * Attempts with a known result (pending attempts are not counted until they resolve).
 * @param {WindowStats} stats
 * @returns {number}
 */
function resolvedCount(stats) {
	return stats.success + stats.declined + stats.gatewayErrors + stats.timeouts;
}

/**
 * Success rate with minimum-sample smoothing (docs/CONTRACT.md 12.2): a gateway without traffic
 * starts at the prior, and real data takes over as samples arrive.
 * `(success + prior * K) / (n + K)`.
 * @param {WindowStats} stats
 * @returns {number} 0..1, unrounded
 */
function smoothedSuccessRate(stats) {
	const prior = config.routing.priorSuccessRate;
	const k = config.routing.minSamples;
	const n = resolvedCount(stats);
	if (n + k === 0) return prior;
	return (stats.success + prior * k) / (n + k);
}

/**
 * Raw success rate of resolved attempts, `success / n`.
 * @param {WindowStats} stats
 * @returns {number|null} null when there is no resolved attempt
 */
function rawSuccessRate(stats) {
	const n = resolvedCount(stats);
	return n === 0 ? null : stats.success / n;
}

/**
 * @param {WindowStats} stats
 * @param {number|null} [fallback]
 * @returns {number} average latency in whole ms
 */
function averageLatency(stats, fallback = null) {
	if (stats.latencyCount > 0) return Math.round(stats.latencySumMs / stats.latencyCount);
	return fallback ?? DEFAULT_LATENCY_MS;
}

/** @returns {number} value rounded to 4 decimals */
function round4(value) {
	return Math.round(value * 10000) / 10000;
}

/** @private the counter one outcome increments */
function counterFor(outcome, retryable) {
	switch (outcome) {
		case GatewayOutcome.SUCCESS:
			return 'success';
		case GatewayOutcome.PENDING:
			return 'pending';
		case GatewayOutcome.TIMEOUT:
			return 'timeouts';
		default:
			return retryable ? 'gatewayErrors' : 'declined';
	}
}

/**
 * Adds one authorize attempt to its metric bucket with a single upsert. Two writers creating
 * the same bucket at once race on the unique index: the loser retries as a plain update.
 * @param {{ gatewayCode: string, method: string, outcome: string, retryable?: boolean,
 *           latencyMs?: number, amount?: number }} report
 * @param {Date} [now]
 * @returns {Promise<void>}
 */
async function recordAttempt(report, now = new Date()) {
	const bucketStart = metricBucketStart(now);
	const latency = Number.isFinite(report.latencyMs) && report.latencyMs >= 0 ? Math.round(report.latencyMs) : null;
	const inc = { attempts: 1, [counterFor(report.outcome, report.retryable === true)]: 1 };
	if (latency !== null) {
		inc.latencySumMs = latency;
		inc.latencyCount = 1;
	}
	if (report.outcome === GatewayOutcome.SUCCESS && Number.isSafeInteger(report.amount) && report.amount > 0) {
		inc.amountSuccess = report.amount;
	}
	const update = {
		$inc: inc,
		$setOnInsert: {
			_id: newId('gatewayMetric'),
			expiresAt: new Date(bucketStart.getTime() + config.gateways.metricRetentionMs),
		},
	};
	if (latency !== null) update.$max = { latencyMaxMs: latency };
	const filter = { gatewayCode: report.gatewayCode, method: report.method, bucketStart };

	try {
		await GatewayMetric.updateOne(filter, update, { upsert: true }).exec();
	} catch (error) {
		if (!isDuplicateKeyError(error)) throw error;
		await GatewayMetric.updateOne(filter, { $inc: update.$inc, ...(update.$max ? { $max: update.$max } : {}) }).exec();
	}
}

/** @private $group stage summing every counter */
function sumStage(groupId) {
	return {
		$group: {
			_id: groupId,
			attempts: { $sum: '$attempts' },
			success: { $sum: '$success' },
			declined: { $sum: '$declined' },
			gatewayErrors: { $sum: '$gatewayErrors' },
			timeouts: { $sum: '$timeouts' },
			pending: { $sum: '$pending' },
			latencySumMs: { $sum: '$latencySumMs' },
			latencyCount: { $sum: '$latencyCount' },
			latencyMaxMs: { $max: '$latencyMaxMs' },
			amountSuccess: { $sum: '$amountSuccess' },
		},
	};
}

/** @private picks the counters out of an aggregation row */
function toStats(row) {
	const stats = emptyStats();
	if (!row) return stats;
	for (const key of Object.keys(stats)) stats[key] = Number(row[key] ?? 0);
	return stats;
}

/**
 * Sums the buckets of several gateways over the last `windowMinutes`.
 * @param {string[]} gatewayCodes
 * @param {{ method?: string|null, windowMinutes?: number, now?: Date }} [options]
 * @returns {Promise<Map<string, WindowStats>>} one entry per requested code (zeros when no data)
 */
async function windowStats(gatewayCodes, options = {}) {
	const now = options.now ?? new Date();
	const windowMinutes = options.windowMinutes ?? config.routing.windowMinutes;
	const since = new Date(now.getTime() - windowMinutes * 60 * 1000);
	const result = new Map(gatewayCodes.map((code) => [code, emptyStats()]));
	if (gatewayCodes.length === 0) return result;

	const match = { gatewayCode: { $in: gatewayCodes }, bucketStart: { $gte: metricBucketStart(since) } };
	if (options.method) match.method = options.method;
	const rows = await GatewayMetric.aggregate([{ $match: match }, sumStage('$gatewayCode')]).exec();
	for (const row of rows) result.set(row._id, toStats(row));
	return result;
}

/**
 * The GatewayMetrics resource of `GET /core/gateways/:gatewayCode/metrics` (docs/CONTRACT.md 13.6).
 * @param {object} gateway lean gateway document
 * @param {{ windowMinutes: number, method?: string|null, now?: Date }} options
 * @returns {Promise<object>}
 */
async function buildGatewayMetrics(gateway, options) {
	const now = options.now ?? new Date();
	const since = metricBucketStart(new Date(now.getTime() - options.windowMinutes * 60 * 1000));
	const match = { gatewayCode: gateway.code, bucketStart: { $gte: since } };
	if (options.method) match.method = options.method;

	const [totalRows, methodRows, seriesRows] = await Promise.all([
		GatewayMetric.aggregate([{ $match: match }, sumStage(null)]).exec(),
		GatewayMetric.aggregate([{ $match: match }, sumStage('$method'), { $sort: { _id: 1 } }]).exec(),
		GatewayMetric.aggregate([{ $match: match }, sumStage('$bucketStart'), { $sort: { _id: 1 } }]).exec(),
	]);

	const successRateOf = (stats) => {
		const decided = stats.attempts - stats.pending;
		return decided > 0 ? round4(stats.success / decided) : 0;
	};
	const totals = toStats(totalRows[0]);

	return {
		gatewayCode: gateway.code,
		windowMinutes: options.windowMinutes,
		method: options.method ?? null,
		totals: {
			attempts: totals.attempts,
			success: totals.success,
			declined: totals.declined,
			gatewayErrors: totals.gatewayErrors,
			timeouts: totals.timeouts,
			pending: totals.pending,
			successRate: successRateOf(totals),
			smoothedSuccessRate: round4(smoothedSuccessRate(totals)),
			avgLatencyMs: totals.latencyCount > 0 ? averageLatency(totals) : 0,
			maxLatencyMs: totals.latencyMaxMs,
			amountSuccess: totals.amountSuccess,
		},
		byMethod: methodRows.map((row) => {
			const stats = toStats(row);
			return {
				method: row._id,
				attempts: stats.attempts,
				success: stats.success,
				successRate: successRateOf(stats),
				avgLatencyMs: stats.latencyCount > 0 ? averageLatency(stats) : 0,
			};
		}),
		series: seriesRows.map((row) => {
			const stats = toStats(row);
			return {
				bucketStart: row._id,
				attempts: stats.attempts,
				success: stats.success,
				declined: stats.declined,
				gatewayErrors: stats.gatewayErrors,
				timeouts: stats.timeouts,
				avgLatencyMs: stats.latencyCount > 0 ? averageLatency(stats) : 0,
			};
		}),
	};
}

module.exports = {
	DEFAULT_LATENCY_MS,
	emptyStats,
	resolvedCount,
	smoothedSuccessRate,
	rawSuccessRate,
	averageLatency,
	round4,
	recordAttempt,
	windowStats,
	buildGatewayMetrics,
};
