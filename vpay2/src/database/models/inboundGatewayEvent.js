const { InboundEventStatus } = require('../../types/webhookTypes.js');
const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/** A callback received from a gateway. The unique (gatewayCode, eventId) pair de-duplicates redeliveries. */
const inboundGatewayEventSchema = new Schema(
	{
		_id: idField('inboundGatewayEvent'),
		gatewayCode: { type: String, required: true },
		eventId: { type: String, required: true }, // the gateway's own event id
		type: { type: String, required: true }, // GatewayCallbackTypes
		gatewayRef: { type: String, default: null },
		gatewayRefundRef: { type: String, default: null },
		paymentId: { type: String, default: null },
		refundId: { type: String, default: null },
		merchantId: { type: String, default: null },
		status: { type: String, default: InboundEventStatus.RECEIVED }, // InboundEventStatus
		error: { type: String, default: null }, // why it was IGNORED / FAILED
		payload: { type: Schema.Types.Mixed, default: () => ({}) }, // parsed native body
		receivedCount: { type: Number, default: 1 }, // 1 + number of duplicates seen
		receivedAt: { type: Date, default: () => new Date() },
		processedAt: { type: Date, default: null },
	},
	baseOptions('inbound_gateway_events')
);

// THE dedupe guard: the same gateway event is stored (and therefore processed) once.
inboundGatewayEventSchema.index({ gatewayCode: 1, eventId: 1 }, { unique: true });
// Inbound event log, newest first, optionally per gateway.
inboundGatewayEventSchema.index({ createdAt: -1 });
inboundGatewayEventSchema.index({ gatewayCode: 1, createdAt: -1 });
// "Gateway callbacks of this payment".
inboundGatewayEventSchema.index({ paymentId: 1, createdAt: -1 });

module.exports = defineModel('InboundGatewayEvent', inboundGatewayEventSchema, 'inbound_gateway_events');
