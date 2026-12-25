const { WebhookEndpointStatus } = require('../../types/webhookTypes.js');
const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/** A merchant URL that receives event notifications. */
const webhookEndpointSchema = new Schema(
	{
		_id: idField('webhookEndpoint'),
		merchantId: { type: String, required: true },
		url: { type: String, required: true, maxlength: 2048 },
		description: { type: String, default: '', maxlength: 300 },
		events: { type: [String], default: ['*'] }, // WebhookEventTypes or ['*']
		status: { type: String, default: WebhookEndpointStatus.ENABLED }, // WebhookEndpointStatus
		lastDeliveryAt: { type: Date, default: null },
		lastSuccessAt: { type: Date, default: null },
		lastFailureAt: { type: Date, default: null },
		consecutiveFailures: { type: Number, default: 0 },
		createdBy: { type: String, default: null }, // user id
	},
	baseOptions('webhook_endpoints')
);

// Dispatch: the merchant's enabled endpoints; also the endpoint list of the panel.
webhookEndpointSchema.index({ merchantId: 1, status: 1, createdAt: -1 });

module.exports = defineModel('WebhookEndpoint', webhookEndpointSchema, 'webhook_endpoints');
