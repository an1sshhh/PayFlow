const { WebhookEndpointStatus } = require('../../types/webhookTypes.js');
const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/** A merchant URL that receives signed event notifications. */
const webhookEndpointSchema = new Schema(
	{
		_id: idField('webhookEndpoint'),
		merchantId: { type: String, required: true },
		url: { type: String, required: true, maxlength: 2048 },
		description: { type: String, default: '', maxlength: 300 },
		events: { type: [String], default: ['*'] }, // WebhookEventTypes or ['*']
		status: { type: String, default: WebhookEndpointStatus.ENABLED }, // WebhookEndpointStatus
		secret: { type: String, required: true, select: false }, // whsec_...; signing key
		secretLast4: { type: String, required: true },
		previousSecret: { type: String, default: null, select: false }, // still signed with during rotation
		previousSecretExpiresAt: { type: Date, default: null },
		lastDeliveryAt: { type: Date, default: null },
		lastSuccessAt: { type: Date, default: null },
		lastFailureAt: { type: Date, default: null },
		consecutiveFailures: { type: Number, default: 0 },
		createdBy: { type: String, default: null }, // user id
	},
	baseOptions('webhook_endpoints', { hidden: ['secret', 'previousSecret'] })
);

// Dispatch: the merchant's enabled endpoints; also the endpoint list of the panel.
webhookEndpointSchema.index({ merchantId: 1, status: 1, createdAt: -1 });

module.exports = defineModel('WebhookEndpoint', webhookEndpointSchema, 'webhook_endpoints');
