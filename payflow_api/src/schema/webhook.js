const { Joi, runValidation, id, csvList, paginationQuery } = require('./common.js');
const {
	WebhookEventTypes,
	SubscribableWebhookEventTypes,
	WEBHOOK_ALL_EVENTS,
	WebhookEndpointStatus,
	WebhookDeliveryStatus,
	InboundEventStatus,
} = require('../types/webhookTypes.js');

/**
 * Joi validators of the webhook module (docs/CONTRACT.md sections 13.10 and 13.16).
 * Each one returns `{ success, message, data }` (+ `details.issues` on failure).
 */

const MAX_URL_LENGTH = 2048;

// Scheme and length only: whether the HOST is acceptable (https, no private addresses in
// production) is decided by modules/webhook/urlGuard.js in the service.
const url = Joi.string()
	.trim()
	.max(MAX_URL_LENGTH)
	.uri({ scheme: ['http', 'https'] })
	.messages({ 'string.uriCustomScheme': '{{#label}} must be a valid http or https URL' });

const events = Joi.array()
	.items(Joi.string().valid(WEBHOOK_ALL_EVENTS, ...SubscribableWebhookEventTypes))
	.min(1)
	.unique();

const description = Joi.string().trim().max(300).allow('', null);

/** A comma separated list of free-form values (`type=payment.captured,refund.processed`) as an array. */
const csvStrings = Joi.string()
	.max(400)
	.custom((value) =>
		String(value)
			.split(',')
			.map((item) => item.trim())
			.filter(Boolean)
	);

const createEndpointSchema = Joi.object({
	url: url.required(),
	events: events.required(),
	description,
});

const updateEndpointSchema = Joi.object({
	url,
	events,
	description,
	status: Joi.string().valid(...Object.values(WebhookEndpointStatus)),
})
	.min(1)
	.messages({ 'object.min': 'Provide at least one of url, events, description, status' });

const endpointParamsSchema = Joi.object({ endpointId: id('webhookEndpoint').required() });
const deliveryParamsSchema = Joi.object({ deliveryId: id('webhookDelivery').required() });

const listEndpointsSchema = Joi.object({
	...paginationQuery,
	status: csvList(Object.values(WebhookEndpointStatus)),
});

const listDeliveriesSchema = Joi.object({
	...paginationQuery,
	status: csvList(Object.values(WebhookDeliveryStatus)),
	endpointId: id('webhookEndpoint'),
	eventType: csvList(Object.values(WebhookEventTypes)),
	eventId: Joi.string().trim().max(100),
	paymentId: id('payment'),
	refundId: id('refund'),
	isReplay: Joi.boolean(),
});

const listInboundEventsSchema = Joi.object({
	...paginationQuery,
	gatewayCode: Joi.string().trim().lowercase().max(60),
	status: csvList(Object.values(InboundEventStatus)),
	type: csvStrings,
	paymentId: id('payment'),
});

const validateCreateEndpoint = (payload) => runValidation(createEndpointSchema, payload);
const validateUpdateEndpoint = (payload) => runValidation(updateEndpointSchema, payload);
const validateEndpointParams = (params) => runValidation(endpointParamsSchema, params);
const validateDeliveryParams = (params) => runValidation(deliveryParamsSchema, params);
const validateListEndpoints = (query) => runValidation(listEndpointsSchema, query, { query: true });
const validateListDeliveries = (query) => runValidation(listDeliveriesSchema, query, { query: true });
const validateListInboundEvents = (query) => runValidation(listInboundEventsSchema, query, { query: true });

module.exports = {
	validateCreateEndpoint,
	validateUpdateEndpoint,
	validateEndpointParams,
	validateDeliveryParams,
	validateListEndpoints,
	validateListDeliveries,
	validateListInboundEvents,
};
