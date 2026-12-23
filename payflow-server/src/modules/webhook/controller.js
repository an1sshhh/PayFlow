const service = require('./service.js');
const { WebhookHeaders } = require('./signature.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const {
	validateCreateEndpoint,
	validateUpdateEndpoint,
	validateEndpointParams,
	validateDeliveryParams,
	validateListEndpoints,
	validateListDeliveries,
	validateListInboundEvents,
} = require('../../schema/webhook.js');
const { buildContext } = require('../../shared/utils/context.js');
const { GATEWAY_SIGNATURE_HEADER } = require('../../shared/utils/crypto.js');
const { enrichLog } = require('../../shared/utils/logger.js');
const { GatewayCode } = require('../../types/gatewayOutcome.js');
const { ActorType } = require('../../types/roles.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');

/**
 * Controllers of the webhook module: HTTP glue only (validate with src/schema/webhook.js, call
 * the service, answer through ApiResponse, errors through next).
 *
 *   /core/webhooks/...   panel API (route.js)          docs/CONTRACT.md 13.10
 *   /webhooks/...        gateway callbacks + dev sink  docs/CONTRACT.md 13.16 (inboundRoute.js)
 */

/** GET /core/webhooks/event-types - the event types an endpoint can subscribe to. */
const listEventTypes = async (req, res, next) => {
	try {
		const result = await service.listEventTypes();
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/webhooks/endpoints - the merchant's webhook endpoints (paginated). */
const listEndpoints = async (req, res, next) => {
	try {
		const validation = validateListEndpoints(req.query);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.listEndpoints(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/webhooks/endpoints - registers an endpoint; the response carries the secret once. */
const createEndpoint = async (req, res, next) => {
	try {
		const validation = validateCreateEndpoint(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.createEndpoint(req.merchantId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: result.data.merchantId, status: result.data.status });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/webhooks/endpoints/:endpointId */
const getEndpoint = async (req, res, next) => {
	try {
		const params = validateEndpointParams(req.params);
		if (!params.success) throw ApiError.validation(params.message, params.details);

		const result = await service.getEndpoint(params.data.endpointId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/webhooks/endpoints/:endpointId - url, events, description and / or status. */
const updateEndpoint = async (req, res, next) => {
	try {
		const params = validateEndpointParams(req.params);
		if (!params.success) throw ApiError.validation(params.message, params.details);
		const validation = validateUpdateEndpoint(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.updateEndpoint(params.data.endpointId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: result.data.merchantId, status: result.data.status });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** DELETE /core/webhooks/endpoints/:endpointId - answers `{ id }`. */
const deleteEndpoint = async (req, res, next) => {
	try {
		const params = validateEndpointParams(req.params);
		if (!params.success) throw ApiError.validation(params.message, params.details);

		const result = await service.deleteEndpoint(params.data.endpointId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/webhooks/endpoints/:endpointId/rotate-secret - the response carries the new secret once. */
const rotateEndpointSecret = async (req, res, next) => {
	try {
		const params = validateEndpointParams(req.params);
		if (!params.success) throw ApiError.validation(params.message, params.details);

		const result = await service.rotateEndpointSecret(params.data.endpointId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: result.data.merchantId, status: result.data.status });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/webhooks/endpoints/:endpointId/test - queues a `webhook.test` event for the endpoint. */
const sendTestEvent = async (req, res, next) => {
	try {
		const params = validateEndpointParams(req.params);
		if (!params.success) throw ApiError.validation(params.message, params.details);

		const result = await service.sendTestEvent(params.data.endpointId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, result.data, StepStatus.WEBHOOK_DISPATCHED);
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/webhooks/deliveries - the delivery log (paginated, without attempts and payload). */
const listDeliveries = async (req, res, next) => {
	try {
		const validation = validateListDeliveries(req.query);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.listDeliveries(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/webhooks/deliveries/:deliveryId - one delivery with its attempt log and payload. */
const getDelivery = async (req, res, next) => {
	try {
		const params = validateDeliveryParams(req.params);
		if (!params.success) throw ApiError.validation(params.message, params.details);

		const result = await service.getDelivery(params.data.deliveryId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/webhooks/deliveries/:deliveryId/replay - sends a finished delivery again. */
const replayDelivery = async (req, res, next) => {
	try {
		const params = validateDeliveryParams(req.params);
		if (!params.success) throw ApiError.validation(params.message, params.details);

		const result = await service.replayDelivery(params.data.deliveryId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, result.data, StepStatus.WEBHOOK_DISPATCHED);
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/webhooks/inbound-events - gateway callbacks received (admins, paginated). */
const listInboundEvents = async (req, res, next) => {
	try {
		const validation = validateListInboundEvents(req.query);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.listInboundEvents(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** @private the callback headers a gateway's client reads (signature, optional event id) */
function callbackHeadersOf(gatewayCode) {
	if (typeof gatewayCode === 'string' && GatewayFactory.has(gatewayCode)) {
		return GatewayFactory.getClient(gatewayCode).callbackHeaders;
	}
	return { signature: GATEWAY_SIGNATURE_HEADER, eventId: null };
}

/**
 * @private one inbound callback of `gatewayCode`; `merchantId` set = it came to that merchant's
 * own URL (verified with that merchant's credentials, scoped to its payments)
 */
async function handleGatewayCallback(gatewayCode, req, res, merchantId) {
	const ctx = { ...buildContext(req), actor: { type: ActorType.GATEWAY, id: gatewayCode } };
	const headers = callbackHeadersOf(gatewayCode);
	const result = await service.receiveGatewayCallback(
		gatewayCode,
		req.rawBody,
		req.get(headers.signature),
		ctx,
		{ eventId: headers.eventId ? (req.get(headers.eventId) ?? null) : null },
		merchantId === undefined ? {} : { merchantId: String(merchantId) }
	);
	if (!result.success) {
		enrichLog(res, { gatewayCode }, StepStatus.INBOUND_CALLBACK_REJECTED);
		throw ApiError.fromResult(result);
	}

	enrichLog(res, { gatewayCode, status: result.data.status }, StepStatus.INBOUND_CALLBACK_RECEIVED);
	return ApiResponse.fromResult(res, result);
}

/**
 * POST /webhooks/gateways/:gatewayCode - asynchronous callback of a payment gateway.
 * No session and no API key: the caller is authenticated by the signature over the raw body,
 * read from the header the gateway's client declares (default X-Gateway-Signature).
 */
const receiveGatewayCallback = async (req, res, next) => {
	try {
		return await handleGatewayCallback(req.params.gatewayCode, req, res);
	} catch (error) {
		return next(error);
	}
};

/**
 * POST /webhooks/gateways/:gatewayCode/:merchantId - a gateway callback for one merchant's own
 * account, verified with that merchant's credentials.
 */
const receiveMerchantGatewayCallback = async (req, res, next) => {
	try {
		return await handleGatewayCallback(req.params.gatewayCode, req, res, req.params.merchantId);
	} catch (error) {
		return next(error);
	}
};

/**
 * POST /webhooks/razorpay - LEGACY platform URL: verified with the platform RAZORPAY_WEBHOOK_SECRET;
 * answers 404 ROUTE_NOT_FOUND unless platform keys are configured (merchants use their own URL).
 */
const receiveRazorpayWebhook = async (req, res, next) => {
	try {
		return await handleGatewayCallback(GatewayCode.RAZORPAY, req, res);
	} catch (error) {
		return next(error);
	}
};

/**
 * POST /webhooks/razorpay/:merchantId - Razorpay webhooks of one merchant's account:
 * X-Razorpay-Signature (hex HMAC-SHA256 of the raw body with THAT merchant's webhook secret),
 * de-duplicated on X-Razorpay-Event-Id (per merchant).
 */
const receiveMerchantRazorpayWebhook = async (req, res, next) => {
	try {
		return await handleGatewayCallback(GatewayCode.RAZORPAY, req, res, req.params.merchantId);
	} catch (error) {
		return next(error);
	}
};

/** POST /webhooks/sink/:behavior - development receiver for outbound webhooks (ok, fail, slow, flaky). */
const receiveSinkEvent = async (req, res, next) => {
	try {
		const result = await service.receiveSinkEvent(String(req.params.behavior).toLowerCase(), {
			attempt: req.get(WebhookHeaders.ATTEMPT),
			eventId: req.get(WebhookHeaders.EVENT_ID),
		});
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

module.exports = {
	listEventTypes,
	listEndpoints,
	createEndpoint,
	getEndpoint,
	updateEndpoint,
	deleteEndpoint,
	rotateEndpointSecret,
	sendTestEvent,
	listDeliveries,
	getDelivery,
	replayDelivery,
	listInboundEvents,
	receiveGatewayCallback,
	receiveMerchantGatewayCallback,
	receiveRazorpayWebhook,
	receiveMerchantRazorpayWebhook,
	receiveSinkEvent,
};
