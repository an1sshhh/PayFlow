const config = require('../../config.js');
const { baseOptions, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

/**
 * Rolling performance of AUTHORIZE attempts: one document per gateway + method + time bucket
 * (config.gateways.metricBucketMs, 1 minute). Written with a single upsert `$inc` per attempt.
 * Invariant: attempts = success + declined + gatewayErrors + timeouts + pending.
 */
const gatewayMetricSchema = new Schema(
	{
		_id: idField('gatewayMetric'),
		gatewayCode: { type: String, required: true },
		method: { type: String, required: true }, // PaymentMethod
		bucketStart: { type: Date, required: true },
		attempts: { type: Number, default: 0 },
		success: { type: Number, default: 0 },
		declined: { type: Number, default: 0 }, // failures that are not retryable (issuer said no)
		gatewayErrors: { type: Number, default: 0 }, // retryable failures (the gateway's fault)
		timeouts: { type: Number, default: 0 },
		pending: { type: Number, default: 0 },
		latencySumMs: { type: Number, default: 0 },
		latencyCount: { type: Number, default: 0 },
		latencyMaxMs: { type: Number, default: 0 },
		amountSuccess: moneyField({ default: 0 }),
		expiresAt: { type: Date, required: true },
	},
	baseOptions('gateway_metrics')
);

// The upsert key, and the range scan routing does per gateway + method over the last N minutes.
gatewayMetricSchema.index({ gatewayCode: 1, method: 1, bucketStart: 1 }, { unique: true });
// Dashboard time series across all gateways for a time range.
gatewayMetricSchema.index({ bucketStart: 1 });
// Buckets are dropped after config.gateways.metricRetentionMs (7 days).
gatewayMetricSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/** @param {Date} [date] @returns {Date} start of the metric bucket that contains `date` */
function metricBucketStart(date = new Date()) {
	const size = config.gateways.metricBucketMs;
	return new Date(Math.floor(date.getTime() / size) * size);
}

const GatewayMetric = defineModel('GatewayMetric', gatewayMetricSchema, 'gateway_metrics');

module.exports = GatewayMetric;
module.exports.metricBucketStart = metricBucketStart;
