const { WebhookDeliveryStatus } = require('../../types/webhookTypes.js');
const { baseOptions, SUB, idField, defineModel, Schema } = require('../modelHelpers.js');

// Log of one HTTP attempt.
const attemptSchema = new Schema(
	{
		attempt: { type: Number, required: true }, // 1-based
		startedAt: { type: Date, required: true },
		durationMs: { type: Number, default: 0 },
		statusCode: { type: Number, default: null }, // null = no HTTP response (timeout, connection error)
		success: { type: Boolean, default: false },
		error: { type: String, default: null },
		responseBody: { type: String, default: null }, // first 1000 characters
	},
	SUB
);

/** One event to one endpoint, with the log of every attempt. */
const webhookDeliverySchema = new Schema(
	{
		_id: idField('webhookDelivery'),
		merchantId: { type: String, required: true },
		endpointId: { type: String, required: true },
		url: { type: String, required: true }, // snapshot of the endpoint URL
		eventId: { type: String, required: true }, // evt_...; identical for retries and replays
		eventType: { type: String, required: true }, // WebhookEventTypes
		payload: { type: Schema.Types.Mixed, required: true }, // the exact envelope that is sent
		paymentId: { type: String, default: null },
		refundId: { type: String, default: null },
		status: { type: String, default: WebhookDeliveryStatus.PENDING }, // WebhookDeliveryStatus
		attemptCount: { type: Number, default: 0 },
		maxAttempts: { type: Number, required: true },
		nextAttemptAt: { type: Date, default: null },
		lastAttemptAt: { type: Date, default: null },
		deliveredAt: { type: Date, default: null },
		lastStatusCode: { type: Number, default: null },
		lastError: { type: String, default: null },
		attempts: { type: [attemptSchema], default: [] },
		isReplay: { type: Boolean, default: false },
		replayOf: { type: String, default: null }, // delivery id this one replays
		jobId: { type: String, default: null },
	},
	baseOptions('webhook_deliveries')
);

// Dispatching the same event twice is a no-op: one (non replay) delivery per endpoint and event.
webhookDeliverySchema.index(
	{ endpointId: 1, eventId: 1 },
	{ unique: true, partialFilterExpression: { isReplay: false } }
);
// Delivery log of a merchant, newest first, optionally by status.
webhookDeliverySchema.index({ merchantId: 1, createdAt: -1 });
webhookDeliverySchema.index({ merchantId: 1, status: 1, createdAt: -1 });
// Delivery log of one endpoint.
webhookDeliverySchema.index({ endpointId: 1, createdAt: -1 });
// "Webhooks sent for this payment" on the payment detail page.
webhookDeliverySchema.index({ paymentId: 1, createdAt: -1 });
// Platform-wide list for admins.
webhookDeliverySchema.index({ createdAt: -1 });

module.exports = defineModel('WebhookDelivery', webhookDeliverySchema, 'webhook_deliveries');
