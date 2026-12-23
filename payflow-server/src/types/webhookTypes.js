/** Event types PayFlow sends to merchant webhook endpoints (envelope `type`). */
const WebhookEventTypes = Object.freeze({
	PAYMENT_PENDING: 'payment.pending',
	PAYMENT_AUTHORIZED: 'payment.authorized',
	PAYMENT_CAPTURED: 'payment.captured',
	PAYMENT_FAILED: 'payment.failed',
	PAYMENT_CANCELLED: 'payment.cancelled',
	REFUND_PENDING: 'refund.pending',
	REFUND_PROCESSED: 'refund.processed',
	REFUND_FAILED: 'refund.failed',
	WEBHOOK_TEST: 'webhook.test',
});

/** Types a merchant may subscribe an endpoint to (`webhook.test` is sent on demand only). */
const SubscribableWebhookEventTypes = Object.freeze(
	Object.values(WebhookEventTypes).filter((type) => type !== WebhookEventTypes.WEBHOOK_TEST)
);

/** Wildcard accepted in WebhookEndpoint.events: subscribe to everything. */
const WEBHOOK_ALL_EVENTS = '*';

/** Normalized types of inbound gateway callbacks (NormalizedGatewayEvent.type). */
const GatewayCallbackTypes = Object.freeze({
	PAYMENT_AUTHORIZED: 'payment.authorized',
	PAYMENT_CAPTURED: 'payment.captured',
	PAYMENT_FAILED: 'payment.failed',
	REFUND_PROCESSED: 'refund.processed',
	REFUND_FAILED: 'refund.failed',
});

const WebhookEndpointStatus = Object.freeze({
	ENABLED: 'ENABLED',
	DISABLED: 'DISABLED',
});

/** One event to one endpoint. PENDING -> DELIVERING -> SUCCEEDED | RETRYING -> ... -> FAILED. */
const WebhookDeliveryStatus = Object.freeze({
	PENDING: 'PENDING',
	DELIVERING: 'DELIVERING',
	SUCCEEDED: 'SUCCEEDED',
	RETRYING: 'RETRYING',
	FAILED: 'FAILED',
});

/** Processing state of an inbound gateway callback. */
const InboundEventStatus = Object.freeze({
	RECEIVED: 'RECEIVED',
	PROCESSED: 'PROCESSED',
	IGNORED: 'IGNORED',
	FAILED: 'FAILED',
});

/** Result of webhook/service.receiveGatewayCallback(). */
const InboundCallbackResult = Object.freeze({
	PROCESSED: 'PROCESSED',
	DUPLICATE: 'DUPLICATE',
	IGNORED: 'IGNORED',
});

/** Version stamped on every outbound webhook envelope (`apiVersion`). */
const WEBHOOK_API_VERSION = '2026-01';

module.exports = {
	WebhookEventTypes,
	SubscribableWebhookEventTypes,
	WEBHOOK_ALL_EVENTS,
	GatewayCallbackTypes,
	WebhookEndpointStatus,
	WebhookDeliveryStatus,
	InboundEventStatus,
	InboundCallbackResult,
	WEBHOOK_API_VERSION,
};
