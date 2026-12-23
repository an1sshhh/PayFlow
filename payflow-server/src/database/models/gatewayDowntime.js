const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/** One downtime window of a gateway: opened when it goes DOWN / its circuit opens, closed on recovery. */
const gatewayDowntimeSchema = new Schema(
	{
		_id: idField('gatewayDowntime'),
		gatewayCode: { type: String, required: true },
		isOpen: { type: Boolean, default: true }, // true while the gateway is still down
		startedAt: { type: Date, required: true },
		endedAt: { type: Date, default: null },
		durationMs: { type: Number, default: null }, // set when the window closes
		detectedBy: { type: String, required: true }, // DowntimeSource
		reason: { type: String, default: '' },
		lastError: { type: String, default: null },
		failureCount: { type: Number, default: 0 }, // failures observed during the window
	},
	baseOptions('gateway_downtimes')
);

// At most one open window per gateway (opening is an insert that loses on this index when one exists).
gatewayDowntimeSchema.index({ gatewayCode: 1 }, { unique: true, partialFilterExpression: { isOpen: true } });
// Downtime history of a gateway, newest first.
gatewayDowntimeSchema.index({ gatewayCode: 1, startedAt: -1 });
// Platform-wide downtime history for the dashboard.
gatewayDowntimeSchema.index({ startedAt: -1 });

module.exports = defineModel('GatewayDowntime', gatewayDowntimeSchema, 'gateway_downtimes');
