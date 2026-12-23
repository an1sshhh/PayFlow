const deliveryWorker = require('./deliveryWorker.js');
const signature = require('./signature.js');
const { checkWebhookUrl } = require('./urlGuard.js');
const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { findPaymentById, findPaymentByGatewayRef } = require('../../database/dbo/paymentDBO.js');
const { findRefundById, findRefundByGatewayRefundRef } = require('../../database/dbo/refundDBO.js');
const webhookDBO = require('../../database/dbo/webhookDBO.js');
const { withTransaction, isDuplicateKeyError, isTransientTransactionError } = require('../../database/index.js');
const InboundGatewayEvent = require('../../database/models/inboundGatewayEvent.js');
const WebhookDelivery = require('../../database/models/webhookDelivery.js');
const WebhookEndpoint = require('../../database/models/webhookEndpoint.js');
const { lockManager } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { systemContext } = require('../../shared/utils/context.js');
const { generateWebhookSecret } = require('../../shared/utils/crypto.js');
const { newId } = require('../../shared/utils/ids.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { parsePagination, parseSort, paginate, dateRangeFilter } = require('../../shared/utils/pagination.js');
const { toPublic } = require('../../shared/utils/serialize.js');
const { ok, created, fail, page: paged } = require('../../shared/utils/serviceResult.js');
const { sleep } = require('../../shared/utils/sleep.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { ActorType } = require('../../types/roles.js');
const { StepStatus } = require('../../types/stepStatus.js');
const {
	WebhookEventTypes,
	SubscribableWebhookEventTypes,
	WEBHOOK_ALL_EVENTS,
	WEBHOOK_API_VERSION,
	WebhookEndpointStatus,
	WebhookDeliveryStatus,
	InboundEventStatus,
	InboundCallbackResult,
} = require('../../types/webhookTypes.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');
const { resolveMerchantClient } = require('../payment/gateways/merchantClients.js');
const paymentService = require('../payment/service.js');
const refundService = require('../refund/service.js');

/**
 * Webhook engine (docs/CONTRACT.md sections 9.5, 12.4, 13.10, 13.16).
 *
 *  Outbound  merchant endpoints (CRUD, secret shown once, rotation), dispatchEvent() - the
 *            transactional outbox that stores one delivery per (event, endpoint) and its job -,
 *            the delivery log, manual replay and "send test event". The HTTP attempts themselves
 *            are made by deliveryWorker.js.
 *  Inbound   receiveGatewayCallback(): signature check, de-duplication on the gateway's event
 *            id, hand-off to the payment / refund module.
 *
 * Every function returns a ServiceResult and receives the caller's context (`ctx`) last.
 */

const ENDPOINT_RESOURCE = 'WebhookEndpoint';
const DELIVERY_RESOURCE = 'WebhookDelivery';
const ENDPOINT_SORT_FIELDS = Object.freeze(['createdAt']);
const DELIVERY_SORT_FIELDS = Object.freeze(['createdAt']);
const INBOUND_SORT_FIELDS = Object.freeze(['receivedAt', 'createdAt']);
const ReplayableDeliveryStatuses = Object.freeze([WebhookDeliveryStatus.SUCCEEDED, WebhookDeliveryStatus.FAILED]);
const FinishedInboundStatuses = Object.freeze([InboundEventStatus.PROCESSED, InboundEventStatus.IGNORED]);
// Attempts of dispatchEvent's own transaction when concurrent dispatches of one event collide.
const DISPATCH_MAX_TRIES = 8;
const INBOUND_LOCK_TTL_MS = 15000;
const INBOUND_LOCK_WAIT_MS = 10000;
const ENDPOINT_LIMIT_LOCK_WAIT_MS = 10000;
const TEST_EVENT_MESSAGE = 'Test event from PayFlow';

const EVENT_TYPE_DESCRIPTIONS = Object.freeze({
	[WebhookEventTypes.PAYMENT_PENDING]: 'A payment is waiting for the gateway to confirm it.',
	[WebhookEventTypes.PAYMENT_AUTHORIZED]: 'A payment was authorized and can be captured.',
	[WebhookEventTypes.PAYMENT_CAPTURED]: 'A payment was captured.',
	[WebhookEventTypes.PAYMENT_FAILED]: 'A payment failed or expired.',
	[WebhookEventTypes.PAYMENT_CANCELLED]: 'An authorized payment was cancelled.',
	[WebhookEventTypes.REFUND_PENDING]: 'A refund was accepted and is being processed by the gateway.',
	[WebhookEventTypes.REFUND_PROCESSED]: 'A refund was processed.',
	[WebhookEventTypes.REFUND_FAILED]: 'A refund failed; its amount can be refunded again.',
});

/* ------------------------------------------------------------------ helpers */

/** Mongo filter of the caller's merchant scope (`{}` for an admin looking at all merchants). */
function scopeFilter(ctx) {
	return ctx?.merchantId ? { merchantId: ctx.merchantId } : {};
}

function endpointNotFound(endpointId) {
	return fail(HttpStatus.NOT_FOUND, 'Webhook endpoint not found', ErrorCodes.NOT_FOUND, {
		resource: ENDPOINT_RESOURCE,
		id: endpointId,
	});
}

function deliveryNotFound(deliveryId) {
	return fail(HttpStatus.NOT_FOUND, 'Webhook delivery not found', ErrorCodes.NOT_FOUND, {
		resource: DELIVERY_RESOURCE,
		id: deliveryId,
	});
}

function invalidSort(field, allowed) {
	const message = `sort must be one of: ${allowed.join(', ')} (prefix with - for descending)`;
	return fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, {
		issues: [{ path: 'sort', message: `"${field}" is not a sortable field` }],
	});
}

function unsafeUrl(reason) {
	return fail(HttpStatus.BAD_REQUEST, reason, ErrorCodes.VALIDATION_ERROR, {
		issues: [{ path: 'url', message: reason }],
	});
}

/** An endpoint as it may leave the service: never with its signing secrets. */
function withoutSecrets(endpoint) {
	const { secret: _secret, previousSecret: _previousSecret, ...rest } = endpoint;
	return rest;
}

/** `['*']` when everything is subscribed, otherwise the distinct types in their canonical order. */
function normalizeEvents(events) {
	if (events.includes(WEBHOOK_ALL_EVENTS)) return [WEBHOOK_ALL_EVENTS];
	return SubscribableWebhookEventTypes.filter((type) => events.includes(type));
}

function endpointSnapshot(endpoint) {
	return {
		url: endpoint.url,
		description: endpoint.description,
		events: endpoint.events,
		status: endpoint.status,
	};
}

function toDate(value) {
	if (value === undefined || value === null) return null;
	const date = value instanceof Date ? value : new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The event envelope = the HTTP body of every delivery of the event. `data` is reduced to plain
 * JSON here, so that what is stored is byte for byte what every attempt and replay sends.
 */
function buildEnvelope({ eventId, type, merchantId, data, occurredAt }) {
	return {
		id: eventId,
		type,
		apiVersion: WEBHOOK_API_VERSION,
		createdAt: occurredAt.toISOString(),
		merchantId,
		data: JSON.parse(JSON.stringify(toPublic(data ?? {}))),
	};
}

/**
 * Inserts one PENDING delivery per endpoint together with the job of its first attempt.
 * Must run inside a transaction: a delivery never exists without its job, or the other way round.
 *
 * @param {{ _id: string, url: string }[]} endpoints
 * @param {{ merchantId: string, eventId: string, eventType: string, payload: object,
 *           paymentId?: string|null, refundId?: string|null, isReplay?: boolean, replayOf?: string|null }} event
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<string[]>} ids of the created deliveries
 */
async function insertDeliveries(endpoints, event, session) {
	const now = new Date();
	const deliveryIds = [];
	for (const endpoint of endpoints) {
		const deliveryId = newId('webhookDelivery');
		const { jobId } = await deliveryWorker.scheduleDeliveryJob(deliveryId, 1, { session });
		await WebhookDelivery.create(
			[
				{
					_id: deliveryId,
					merchantId: event.merchantId,
					endpointId: endpoint._id,
					url: endpoint.url,
					eventId: event.eventId,
					eventType: event.eventType,
					payload: event.payload,
					paymentId: event.paymentId ?? null,
					refundId: event.refundId ?? null,
					status: WebhookDeliveryStatus.PENDING,
					maxAttempts: config.webhooks.maxAttempts,
					nextAttemptAt: now,
					isReplay: event.isReplay ?? false,
					replayOf: event.replayOf ?? null,
					jobId,
				},
			],
			{ session }
		);
		deliveryIds.push(deliveryId);
	}
	return deliveryIds;
}

/* ---------------------------------------------------------------- endpoints */

/**
 * GET /core/webhooks/event-types
 * @returns {Promise<object>} ServiceResult with `[ { type, description } ]` - the subscribable types
 */
async function listEventTypes() {
	return ok(SubscribableWebhookEventTypes.map((type) => ({ type, description: EVENT_TYPE_DESCRIPTIONS[type] ?? '' })));
}

/**
 * GET /core/webhooks/endpoints
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, status?: string[] }} query validated query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult page of WebhookEndpoint
 */
async function listEndpoints(query, ctx) {
	const { page, limit } = parsePagination(query);
	const { sort, field } = parseSort(query.sort, ENDPOINT_SORT_FIELDS);
	if (!sort) return invalidSort(field, ENDPOINT_SORT_FIELDS);

	const filter = { ...scopeFilter(ctx), ...dateRangeFilter(query.from, query.to) };
	if (query.status?.length) filter.status = { $in: query.status };

	const { items, pagination } = await paginate(WebhookEndpoint, filter, { page, limit, sort });
	return paged(items, pagination);
}

/**
 * POST /core/webhooks/endpoints - the signing secret is generated here and returned this one time.
 * @param {string} merchantId merchant the endpoint belongs to
 * @param {{ url: string, events: string[], description?: string|null }} input validated body
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult 201 with the WebhookEndpoint + `secret`; fails with
 *          400 VALIDATION_ERROR (unsafe url) or 422 WEBHOOK_ENDPOINT_LIMIT_REACHED
 */
async function createEndpoint(merchantId, input, ctx) {
	const verdict = checkWebhookUrl(input.url);
	if (!verdict.allowed) return unsafeUrl(verdict.reason);

	const limit = config.webhooks.maxEndpointsPerMerchant;
	// Count-then-insert is serialized per merchant, otherwise two simultaneous requests could both
	// see "one slot left".
	return lockManager.withLock(
		`webhook-endpoints:${merchantId}`,
		async () => {
			const count = await WebhookEndpoint.countDocuments({ merchantId }).exec();
			if (count >= limit) {
				return fail(
					HttpStatus.UNPROCESSABLE_ENTITY,
					`A merchant can have at most ${limit} webhook endpoints`,
					ErrorCodes.WEBHOOK_ENDPOINT_LIMIT_REACHED,
					{ limit, current: count }
				);
			}

			const secret = generateWebhookSecret();
			const doc = await WebhookEndpoint.create({
				merchantId,
				url: input.url,
				description: input.description ?? '',
				events: normalizeEvents(input.events),
				status: WebhookEndpointStatus.ENABLED,
				secret,
				secretLast4: secret.slice(-4),
				createdBy: ctx?.actor?.type === ActorType.USER ? ctx.actor.id : null,
			});
			const endpoint = withoutSecrets(doc.toObject());

			await recordActivity({
				ctx,
				action: ActivityActions.WEBHOOK_ENDPOINT_CREATED,
				resourceType: ActivityResourceTypes.WEBHOOK_ENDPOINT,
				resourceId: endpoint._id,
				merchantId,
				description: `Webhook endpoint ${endpoint.url} created`,
				changes: { before: null, after: endpointSnapshot(endpoint) },
			});
			return created({ ...endpoint, secret }, 'Webhook endpoint created');
		},
		{ waitMs: ENDPOINT_LIMIT_LOCK_WAIT_MS }
	);
}

/**
 * GET /core/webhooks/endpoints/:endpointId
 * @param {string} endpointId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult with the WebhookEndpoint, or 404 NOT_FOUND
 */
async function getEndpoint(endpointId, ctx) {
	const endpoint = await webhookDBO.findEndpointById(endpointId, { merchantId: ctx?.merchantId });
	if (!endpoint) return endpointNotFound(endpointId);
	return ok(endpoint);
}

/**
 * PATCH /core/webhooks/endpoints/:endpointId
 * @param {string} endpointId
 * @param {{ url?: string, events?: string[], description?: string|null, status?: string }} input validated body
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult with the updated WebhookEndpoint; fails with 404 NOT_FOUND
 *          or 400 VALIDATION_ERROR (unsafe url)
 */
async function updateEndpoint(endpointId, input, ctx) {
	const before = await webhookDBO.findEndpointById(endpointId, { merchantId: ctx?.merchantId });
	if (!before) return endpointNotFound(endpointId);

	const set = {};
	if (input.url !== undefined) {
		const verdict = checkWebhookUrl(input.url);
		if (!verdict.allowed) return unsafeUrl(verdict.reason);
		set.url = input.url;
	}
	if (input.events !== undefined) set.events = normalizeEvents(input.events);
	if (input.description !== undefined) set.description = input.description ?? '';
	if (input.status !== undefined) {
		set.status = input.status;
		// Switching an endpoint back on starts its failure streak from zero.
		if (input.status === WebhookEndpointStatus.ENABLED && before.status !== WebhookEndpointStatus.ENABLED) {
			set.consecutiveFailures = 0;
		}
	}

	const after = await WebhookEndpoint.findOneAndUpdate(
		{ _id: endpointId, merchantId: before.merchantId },
		{ $set: set },
		{ returnDocument: 'after' }
	)
		.lean()
		.exec();
	if (!after) return endpointNotFound(endpointId);

	await recordActivity({
		ctx,
		action: ActivityActions.WEBHOOK_ENDPOINT_UPDATED,
		resourceType: ActivityResourceTypes.WEBHOOK_ENDPOINT,
		resourceId: endpointId,
		merchantId: after.merchantId,
		description: `Webhook endpoint ${after.url} updated`,
		changes: { before: endpointSnapshot(before), after: endpointSnapshot(after) },
	});
	return ok(after, 'Webhook endpoint updated');
}

/**
 * DELETE /core/webhooks/endpoints/:endpointId - the delivery history stays; deliveries that were
 * still waiting end as FAILED when their job runs.
 * @param {string} endpointId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult with `{ id }`, or 404 NOT_FOUND
 */
async function deleteEndpoint(endpointId, ctx) {
	const deleted = await WebhookEndpoint.findOneAndDelete({ _id: endpointId, ...scopeFilter(ctx) })
		.lean()
		.exec();
	if (!deleted) return endpointNotFound(endpointId);

	await recordActivity({
		ctx,
		action: ActivityActions.WEBHOOK_ENDPOINT_DELETED,
		resourceType: ActivityResourceTypes.WEBHOOK_ENDPOINT,
		resourceId: endpointId,
		merchantId: deleted.merchantId,
		description: `Webhook endpoint ${deleted.url} deleted`,
		changes: { before: endpointSnapshot(deleted), after: null },
	});
	return ok({ id: endpointId }, 'Webhook endpoint deleted');
}

/**
 * POST /core/webhooks/endpoints/:endpointId/rotate-secret - issues a new signing secret (returned
 * this one time). The old one stays valid for config.webhooks.secretRotationGraceMs: until then
 * deliveries are signed with both, so the receiver can switch without missing an event.
 * @param {string} endpointId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult with the WebhookEndpoint + `secret`, or 404 NOT_FOUND
 */
async function rotateEndpointSecret(endpointId, ctx) {
	const now = new Date();
	const secret = generateWebhookSecret();
	// One atomic pipeline update: "previous = current" and "current = new" can never be torn apart
	// by a second rotation running at the same moment.
	const updated = await WebhookEndpoint.collection.findOneAndUpdate(
		{ _id: endpointId, ...scopeFilter(ctx) },
		[
			{
				$set: {
					previousSecret: '$secret',
					previousSecretExpiresAt: new Date(now.getTime() + config.webhooks.secretRotationGraceMs),
					secret: { $literal: secret },
					secretLast4: { $literal: secret.slice(-4) },
					updatedAt: now,
				},
			},
		],
		{ returnDocument: 'after' }
	);
	if (!updated) return endpointNotFound(endpointId);

	const endpoint = withoutSecrets(updated);
	await recordActivity({
		ctx,
		action: ActivityActions.WEBHOOK_ENDPOINT_SECRET_ROTATED,
		resourceType: ActivityResourceTypes.WEBHOOK_ENDPOINT,
		resourceId: endpointId,
		merchantId: endpoint.merchantId,
		description: `Signing secret of webhook endpoint ${endpoint.url} rotated`,
		metadata: { secretLast4: endpoint.secretLast4, previousSecretExpiresAt: endpoint.previousSecretExpiresAt },
	});
	return ok({ ...endpoint, secret }, 'Webhook secret rotated');
}

/**
 * POST /core/webhooks/endpoints/:endpointId/test - queues a `webhook.test` event for this one
 * endpoint, whatever it subscribed to.
 * @param {string} endpointId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult 201 with the WebhookDelivery; fails with 404 NOT_FOUND
 *          or 409 CONFLICT (endpoint disabled)
 */
async function sendTestEvent(endpointId, ctx) {
	const endpoint = await webhookDBO.findEndpointById(endpointId, { merchantId: ctx?.merchantId });
	if (!endpoint) return endpointNotFound(endpointId);
	if (endpoint.status !== WebhookEndpointStatus.ENABLED) {
		return fail(
			HttpStatus.CONFLICT,
			'The webhook endpoint is disabled. Enable it before sending a test event.',
			ErrorCodes.CONFLICT,
			{ status: endpoint.status }
		);
	}

	const envelope = buildEnvelope({
		eventId: newId('event'),
		type: WebhookEventTypes.WEBHOOK_TEST,
		merchantId: endpoint.merchantId,
		data: { message: TEST_EVENT_MESSAGE, endpointId },
		occurredAt: new Date(),
	});
	const [deliveryId] = await withTransaction((session) =>
		insertDeliveries(
			[endpoint],
			{ merchantId: endpoint.merchantId, eventId: envelope.id, eventType: envelope.type, payload: envelope },
			session
		)
	);
	const delivery = await webhookDBO.findDeliveryById(deliveryId);

	await recordActivity({
		ctx,
		action: ActivityActions.WEBHOOK_TEST_SENT,
		resourceType: ActivityResourceTypes.WEBHOOK_ENDPOINT,
		resourceId: endpointId,
		merchantId: endpoint.merchantId,
		description: `Test event sent to webhook endpoint ${endpoint.url}`,
		metadata: { deliveryId, eventId: envelope.id },
	});
	return created(delivery, 'Test event queued for delivery');
}

/* --------------------------------------------------------------- deliveries */

/**
 * GET /core/webhooks/deliveries - the delivery log, without `attempts` and `payload`.
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, status?: string[],
 *           endpointId?: string, eventType?: string[], eventId?: string, paymentId?: string,
 *           refundId?: string, isReplay?: boolean }} query validated query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult page of WebhookDelivery
 */
async function listDeliveries(query, ctx) {
	const { page, limit } = parsePagination(query);
	const { sort, field } = parseSort(query.sort, DELIVERY_SORT_FIELDS);
	if (!sort) return invalidSort(field, DELIVERY_SORT_FIELDS);

	const filter = { ...scopeFilter(ctx), ...dateRangeFilter(query.from, query.to) };
	if (query.status?.length) filter.status = { $in: query.status };
	if (query.eventType?.length) filter.eventType = { $in: query.eventType };
	if (query.endpointId) filter.endpointId = query.endpointId;
	if (query.eventId) filter.eventId = query.eventId;
	if (query.paymentId) filter.paymentId = query.paymentId;
	if (query.refundId) filter.refundId = query.refundId;
	if (typeof query.isReplay === 'boolean') filter.isReplay = query.isReplay;

	const { items, pagination } = await paginate(WebhookDelivery, filter, {
		page,
		limit,
		sort,
		select: webhookDBO.DELIVERY_LIST_PROJECTION,
	});
	return paged(items, pagination);
}

/**
 * GET /core/webhooks/deliveries/:deliveryId - with the attempt log and the payload.
 * @param {string} deliveryId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult with the WebhookDelivery, or 404 NOT_FOUND
 */
async function getDelivery(deliveryId, ctx) {
	const delivery = await webhookDBO.findDeliveryById(deliveryId, { merchantId: ctx?.merchantId });
	if (!delivery) return deliveryNotFound(deliveryId);
	return ok(delivery);
}

/**
 * POST /core/webhooks/deliveries/:deliveryId/replay - sends a finished delivery again as a NEW
 * delivery (`isReplay`, `replayOf`) with the same event id and payload and a fresh attempt
 * budget, to the endpoint's current URL. The original stays in the log untouched.
 * @param {string} deliveryId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult 201 with the new WebhookDelivery; fails with 404
 *          NOT_FOUND or 409 WEBHOOK_DELIVERY_NOT_REPLAYABLE (still in progress, endpoint deleted
 *          or disabled)
 */
async function replayDelivery(deliveryId, ctx) {
	const original = await webhookDBO.findDeliveryById(deliveryId, { merchantId: ctx?.merchantId });
	if (!original) return deliveryNotFound(deliveryId);

	const notReplayable = (message, details) =>
		fail(HttpStatus.CONFLICT, message, ErrorCodes.WEBHOOK_DELIVERY_NOT_REPLAYABLE, details);
	if (!ReplayableDeliveryStatuses.includes(original.status)) {
		return notReplayable(`The delivery is ${original.status}; only finished deliveries can be replayed`, {
			status: original.status,
		});
	}
	const endpoint = await webhookDBO.findEndpointById(original.endpointId);
	if (!endpoint) {
		return notReplayable('The webhook endpoint of this delivery no longer exists', {
			endpointId: original.endpointId,
		});
	}
	if (endpoint.status !== WebhookEndpointStatus.ENABLED) {
		return notReplayable('The webhook endpoint of this delivery is disabled', { endpointId: endpoint._id });
	}

	const [replayId] = await withTransaction((session) =>
		insertDeliveries(
			[endpoint],
			{
				merchantId: original.merchantId,
				eventId: original.eventId,
				eventType: original.eventType,
				payload: original.payload,
				paymentId: original.paymentId,
				refundId: original.refundId,
				isReplay: true,
				replayOf: original._id,
			},
			session
		)
	);
	const replay = await webhookDBO.findDeliveryById(replayId);

	await recordActivity({
		ctx,
		action: ActivityActions.WEBHOOK_DELIVERY_REPLAYED,
		resourceType: ActivityResourceTypes.WEBHOOK_DELIVERY,
		resourceId: original._id,
		merchantId: original.merchantId,
		description: `Webhook delivery of ${original.eventType} (${original.eventId}) replayed`,
		metadata: { replayDeliveryId: replayId, endpointId: endpoint._id, eventId: original.eventId },
	});
	return created(replay, 'Webhook delivery replayed');
}

/* ----------------------------------------------------------------- dispatch */

/**
 * @typedef {object} DispatchInput
 * @property {string} merchantId
 * @property {string} type            WebhookEventTypes value, e.g. 'payment.captured'
 * @property {object} data            envelope `data`: { payment } or { refund, payment } - public
 *                                    resource shapes (pass documents through serialize())
 * @property {string|null} [paymentId]
 * @property {string|null} [refundId]
 * @property {string} [eventId]       evt_...; generated when omitted. Dispatching the same eventId
 *                                    again is a no-op for endpoints that already have it.
 * @property {Date|string} [occurredAt] defaults to now
 */

/** Stores the deliveries an event still lacks. Runs inside a transaction. */
async function fanOut(event, session) {
	const endpoints = await webhookDBO.findSubscribedEndpoints(event.merchantId, event.eventType, { session });
	if (endpoints.length === 0) return [];
	const served = await webhookDBO.findEndpointIdsHavingEvent(
		event.eventId,
		endpoints.map((endpoint) => endpoint._id),
		{ session }
	);
	const targets = endpoints.filter((endpoint) => !served.has(endpoint._id));
	return insertDeliveries(targets, event, session);
}

/**
 * fanOut() in a transaction of its own. Simultaneous dispatches of one event collide on the
 * unique index (endpointId, eventId): the loser's transaction is rolled back as a whole and run
 * again, and then finds the winner's deliveries.
 */
async function fanOutInOwnTransaction(event) {
	for (let attempt = 1; ; attempt++) {
		try {
			return await withTransaction((session) => fanOut(event, session));
		} catch (error) {
			const collision = isDuplicateKeyError(error) || isTransientTransactionError(error);
			if (!collision || attempt >= DISPATCH_MAX_TRIES) throw error;
			await sleep(5 * attempt + Math.random() * 20);
		}
	}
}

/**
 * Fans a merchant event out to the merchant's subscribed, enabled webhook endpoints: stores one
 * WebhookDelivery per endpoint and enqueues one `webhook.deliver` job per delivery. Sends nothing
 * itself - delivery is asynchronous, signed, retried with exponential backoff and logged.
 *
 * Called by payment/service.js and refund/service.js INSIDE the transaction of the state change
 * (pass `opts.session`): deliveries and jobs then exist if and only if the state change commits.
 * No subscribed endpoint is NOT a failure: `deliveryIds` is empty.
 *
 * Without `opts.session` the deliveries and their jobs are written in a transaction of this
 * function. `deliveryIds` lists the deliveries THIS call created: dispatching an event again
 * returns an empty list for endpoints that already have it. A malformed input (no merchant, a
 * type that is not a subscribable WebhookEventTypes value) is the one failure: 400 BAD_REQUEST.
 *
 * @param {DispatchInput} input
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: { eventId: string, deliveryIds: string[] } }>}
 */
async function dispatchEvent(input, opts = {}) {
	if (!input || typeof input.merchantId !== 'string' || input.merchantId === '') {
		return fail(HttpStatus.BAD_REQUEST, 'dispatchEvent: merchantId is required', ErrorCodes.BAD_REQUEST);
	}
	if (!SubscribableWebhookEventTypes.includes(input.type)) {
		return fail(HttpStatus.BAD_REQUEST, `dispatchEvent: unknown event type "${input.type}"`, ErrorCodes.BAD_REQUEST, {
			type: input.type ?? null,
		});
	}

	const eventId = typeof input.eventId === 'string' && input.eventId !== '' ? input.eventId : newId('event');
	const envelope = buildEnvelope({
		eventId,
		type: input.type,
		merchantId: input.merchantId,
		data: input.data,
		occurredAt: toDate(input.occurredAt) ?? new Date(),
	});
	const event = {
		merchantId: input.merchantId,
		eventId,
		eventType: input.type,
		payload: envelope,
		paymentId: input.paymentId ?? null,
		refundId: input.refundId ?? null,
	};

	const deliveryIds = opts.session ? await fanOut(event, opts.session) : await fanOutInOwnTransaction(event);

	if (deliveryIds.length > 0) {
		extraLogger(
			'',
			{ merchantId: event.merchantId, paymentId: event.paymentId ?? undefined, refundId: event.refundId ?? undefined },
			{ eventId, eventType: event.eventType, deliveryIds },
			StepStatus.WEBHOOK_DISPATCHED
		);
	}
	const message =
		deliveryIds.length > 0
			? `Event queued for ${deliveryIds.length} webhook endpoint(s)`
			: 'No webhook delivery was created for this event';
	return ok({ eventId, deliveryIds }, message);
}

/* ------------------------------------------------------------------ inbound */

/**
 * GET /core/webhooks/inbound-events (admins) - the log of gateway callbacks.
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, gatewayCode?: string,
 *           status?: string[], type?: string[], paymentId?: string }} query validated query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult page of InboundGatewayEvent
 */
async function listInboundEvents(query, ctx) {
	const { page, limit } = parsePagination(query);
	const { sort, field } = parseSort(query.sort, INBOUND_SORT_FIELDS, '-receivedAt');
	if (!sort) return invalidSort(field, INBOUND_SORT_FIELDS);

	const filter = { ...scopeFilter(ctx), ...dateRangeFilter(query.from, query.to) };
	if (query.gatewayCode) filter.gatewayCode = query.gatewayCode;
	if (query.status?.length) filter.status = { $in: query.status };
	if (query.type?.length) filter.type = { $in: query.type };
	if (query.paymentId) filter.paymentId = query.paymentId;

	const { items, pagination } = await paginate(InboundGatewayEvent, filter, { page, limit, sort });
	return paged(items, pagination);
}

/**
 * Stores a callback under its (gatewayCode, eventId) - or, when the unique index says it is
 * already there, counts the redelivery on the stored one. A callback received on a merchant's own
 * URL is stored under `<merchantId>:<eventId>`: one merchant's account can never claim (and so
 * suppress) an event id of another merchant's account.
 * @param {string} gatewayCode
 * @param {object} event NormalizedGatewayEvent
 * @param {{ merchantId?: string|null }} [scope]
 * @returns {Promise<{ inbound: object, duplicate: boolean }>}
 */
async function registerInboundEvent(gatewayCode, event, scope = {}) {
	const eventId = inboundEventKey(event, scope);
	try {
		const doc = await InboundGatewayEvent.create({
			gatewayCode,
			eventId,
			merchantId: scope.merchantId ?? null,
			type: event.type,
			gatewayRef: event.gatewayRef ?? null,
			gatewayRefundRef: event.gatewayRefundRef ?? null,
			paymentId: event.paymentId ?? null,
			refundId: event.refundId ?? null,
			status: InboundEventStatus.RECEIVED,
			payload: event.raw ?? {},
		});
		return { inbound: doc.toObject(), duplicate: false };
	} catch (error) {
		if (!isDuplicateKeyError(error)) throw error;
		const inbound = await InboundGatewayEvent.findOneAndUpdate(
			{ gatewayCode, eventId },
			{ $inc: { receivedCount: 1 } },
			{ returnDocument: 'after' }
		)
			.lean()
			.exec();
		if (!inbound) throw error;
		return { inbound, duplicate: true };
	}
}

/** @private the de-duplication key of a callback (see registerInboundEvent) */
function inboundEventKey(event, scope = {}) {
	return scope.merchantId ? `${scope.merchantId}:${event.eventId}` : event.eventId;
}

/**
 * @private The payment a callback is about, and the account it was made with - found exactly the
 * way payment / refund applyGatewayEvent find it. null when PayFlow does not know it.
 * @returns {Promise<{ payment: object|null, account: object|null }>}
 */
async function subjectOfEvent(event) {
	if (typeof event.type === 'string' && event.type.startsWith('refund.')) {
		const refund = event.refundId
			? await findRefundById(event.refundId)
			: event.gatewayRefundRef
				? await findRefundByGatewayRefundRef(event.gatewayCode, event.gatewayRefundRef)
				: null;
		if (!refund) return { payment: null, account: null };
		const payment = await findPaymentById(refund.paymentId);
		return {
			payment: payment ?? { _id: refund.paymentId, merchantId: refund.merchantId },
			account: refund.acquirerAccount ?? payment?.acquirerAccount ?? null,
		};
	}
	const payment = event.paymentId
		? await findPaymentById(event.paymentId)
		: event.gatewayRef
			? await findPaymentByGatewayRef(event.gatewayCode, event.gatewayRef)
			: null;
	return { payment: payment ?? null, account: payment?.acquirerAccount ?? null };
}

/**
 * @private Whether a verified callback may touch the payment it is about (null = yes):
 *  - on a merchant's own URL: only that merchant's payments and refunds
 *  - on the platform URL of a gateway whose merchants bring their own accounts (legacy, needs the
 *    platform keys): only payments made with the platform account, or before merchants had their
 *    own accounts (no acquirerAccount)
 * @returns {Promise<string|null>} the reason it may not
 */
async function scopeProblem(event, scope) {
	if (!scope.merchantId && !scope.platformOnly) return null;
	const { payment, account } = await subjectOfEvent(event);
	if (!payment) return null;
	if (scope.merchantId) return payment.merchantId === scope.merchantId ? null : 'MERCHANT_MISMATCH';
	if (!account?.fingerprint) return null;
	return account.fingerprint === scope.platformFingerprint ? null : 'ACCOUNT_MISMATCH';
}

function inboundLogContext(inbound, status) {
	return {
		merchantId: inbound.merchantId ?? undefined,
		paymentId: inbound.paymentId ?? undefined,
		refundId: inbound.refundId ?? undefined,
		gatewayCode: inbound.gatewayCode,
		status,
	};
}

function duplicateCallback(inbound, ctx) {
	extraLogger(
		ctx.requestId,
		inboundLogContext(inbound, inbound.status),
		{ inboundEventId: inbound._id, eventId: inbound.eventId, type: inbound.type, receivedCount: inbound.receivedCount },
		StepStatus.INBOUND_CALLBACK_DUPLICATE
	);
	return ok(
		{ status: InboundCallbackResult.DUPLICATE, inboundEventId: inbound._id },
		'The callback was already processed'
	);
}

/** Hands a stored callback to the module that owns the resource and records how it ended. */
async function applyInboundEvent(inbound, event, ctx) {
	let result;
	try {
		if (event.type.startsWith('payment.')) {
			result = await paymentService.applyGatewayEvent(event, ctx);
		} else if (event.type.startsWith('refund.')) {
			result = await refundService.applyGatewayEvent(event, ctx);
		} else {
			result = ok({ applied: false, paymentId: null, refundId: null, reason: 'UNSUPPORTED_EVENT' });
		}
		if (!result || result.success !== true) throw ApiError.fromResult(result ?? {});
	} catch (error) {
		// Keep the event open (FAILED) and let the error out: the gateway redelivers, and the
		// redelivery continues with this very record.
		await InboundGatewayEvent.updateOne(
			{ _id: inbound._id },
			{ $set: { status: InboundEventStatus.FAILED, error: String(error?.message ?? error).slice(0, 500) } }
		)
			.exec()
			.catch(() => undefined);
		throw error;
	}

	const outcome = result.data ?? {};
	const applied = outcome.applied === true;
	const paymentId = outcome.paymentId ?? inbound.paymentId ?? null;
	const refundId = outcome.refundId ?? inbound.refundId ?? null;
	const payment = paymentId ? await findPaymentById(paymentId) : null;
	const status = applied ? InboundEventStatus.PROCESSED : InboundEventStatus.IGNORED;
	const reason = applied ? null : (outcome.reason ?? 'NOT_APPLIED');

	await InboundGatewayEvent.updateOne(
		{ _id: inbound._id },
		{
			$set: {
				status,
				error: reason,
				paymentId,
				refundId,
				merchantId: payment?.merchantId ?? null,
				processedAt: new Date(),
			},
		}
	).exec();

	extraLogger(
		ctx.requestId,
		{ ...inboundLogContext(inbound, status), merchantId: payment?.merchantId, paymentId, refundId },
		{ inboundEventId: inbound._id, eventId: inbound.eventId, type: inbound.type, applied, reason },
		StepStatus.INBOUND_CALLBACK_RECEIVED
	);
	return ok(
		{
			status: applied ? InboundCallbackResult.PROCESSED : InboundCallbackResult.IGNORED,
			inboundEventId: inbound._id,
		},
		applied ? 'Callback processed' : `Callback ignored: ${reason}`
	);
}

/** @private 401 WEBHOOK_SIGNATURE_INVALID - also for an unknown merchant or one without credentials */
function signatureRejected(context, code, reason, bodyLength, merchantId) {
	extraLogger(
		context.requestId,
		{ gatewayCode: code, merchantId: merchantId ?? undefined },
		{ reason, bodyLength },
		StepStatus.INBOUND_CALLBACK_REJECTED,
		'warn'
	);
	return fail(
		HttpStatus.UNAUTHORIZED,
		'The callback signature is missing, invalid or too old',
		ErrorCodes.WEBHOOK_SIGNATURE_INVALID
	);
}

/**
 * Entry point for an inbound gateway callback: verifies the signature with the gateway client,
 * parses the native body, de-duplicates on (gatewayCode, eventId) and applies the event through
 * payment/service.applyGatewayEvent or refund/service.applyGatewayEvent (docs/CONTRACT.md 12.4).
 *
 * Two kinds of URL (docs/CONTRACT.md 13.16):
 *  - a MERCHANT's own (`options.merchantId`: POST /webhooks/razorpay/:merchantId,
 *    POST /webhooks/gateways/:gatewayCode/:merchantId): verified with THAT merchant's credentials
 *    (its client from gateways/merchantClients.js; Razorpay: its webhook secret). An unknown
 *    merchant, one without usable credentials and a bad signature all answer the same
 *    401 WEBHOOK_SIGNATURE_INVALID (nothing tells which merchants exist). The event may only touch
 *    that merchant's payments and refunds: one about another merchant's is stored IGNORED
 *    (MERCHANT_MISMATCH), and nothing of it reaches gateway_transactions or a payment.
 *  - the PLATFORM one (POST /webhooks/razorpay, POST /webhooks/gateways/:gatewayCode): verified
 *    with the registered client. For a gateway whose merchants bring their own accounts it exists
 *    only while platform keys are configured (otherwise 404 ROUTE_NOT_FOUND, as if removed), and
 *    only touches payments made with the platform account or before merchants had their own
 *    (ACCOUNT_MISMATCH otherwise).
 *
 * Also called in-process by the simulated gateways' callback job (tests) and the seed. Before the
 * event is applied the client may record it (client.recordCallback: Razorpay writes the reported
 * payment / refund into gateway_transactions). Events the client does not act on are stored and
 * IGNORED. An event is applied by one caller at a time (lease lock per gateway event): redeliveries
 * that arrive while the first one is still being applied wait and then answer DUPLICATE.
 *
 * @param {string} gatewayCode
 * @param {string} rawBody exact bytes of the callback body
 * @param {string|undefined|null} signatureHeader value of the signature header the client declares
 * @param {import('../../shared/utils/context').RequestContext} [ctx]
 * @param {import('../payment/gateways/IGatewayClient').CallbackMeta} [meta] e.g. { eventId } from
 *        X-Razorpay-Event-Id
 * @param {{ merchantId?: string }} [options] merchantId: the callback came to that merchant's URL
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: { status: 'PROCESSED'|'DUPLICATE'|'IGNORED', inboundEventId: string } }
 *          | { success: false, statusCode: number, message: string, data: null, code: string, details: object|null }>}
 *          fails with 404 GATEWAY_NOT_FOUND, 404 ROUTE_NOT_FOUND (platform URL without platform
 *          keys), 401 WEBHOOK_SIGNATURE_INVALID, 400 VALIDATION_ERROR (unparseable body)
 */
async function receiveGatewayCallback(gatewayCode, rawBody, signatureHeader, ctx, meta = {}, options = {}) {
	if (typeof gatewayCode !== 'string' || !GatewayFactory.has(gatewayCode)) {
		return fail(HttpStatus.NOT_FOUND, `Unknown gateway "${gatewayCode}"`, ErrorCodes.GATEWAY_NOT_FOUND, {
			gatewayCode: gatewayCode ?? null,
		});
	}
	const shared = GatewayFactory.getClient(gatewayCode);
	const code = shared.code;
	const context = ctx ?? {
		...systemContext('', 'gateway.callback'),
		actor: { type: ActorType.GATEWAY, id: code },
	};
	const body = typeof rawBody === 'string' ? rawBody : '';
	const merchantId = typeof options.merchantId === 'string' && options.merchantId !== '' ? options.merchantId : null;

	let client = shared;
	const scope = {};
	if (options.merchantId !== undefined) {
		if (!merchantId) return signatureRejected(context, code, 'no merchant', body.length, null);
		const resolved = await resolveMerchantClient(code, merchantId);
		if (!resolved.ok) {
			return signatureRejected(context, code, 'no usable merchant credentials', body.length, merchantId);
		}
		client = resolved.client;
		scope.merchantId = merchantId;
	} else if (shared.usesMerchantCredentials) {
		if (!shared.isConfigured()) {
			return fail(
				HttpStatus.NOT_FOUND,
				`This URL is not in use: ${code} webhooks go to each merchant's own URL`,
				ErrorCodes.ROUTE_NOT_FOUND
			);
		}
		scope.platformOnly = true;
		scope.platformFingerprint =
			typeof shared.platformAccountFingerprint === 'string' ? shared.platformAccountFingerprint : null;
	}

	let verified = false;
	try {
		verified = body !== '' && client.verifyCallback(body, signatureHeader) === true;
	} catch {
		verified = false;
	}
	if (!verified) {
		return signatureRejected(
			context,
			code,
			signatureHeader ? 'signature rejected' : 'signature missing',
			body.length,
			merchantId
		);
	}

	let event;
	try {
		event = client.parseCallback(body, meta ?? {});
	} catch (error) {
		const message = `The callback body could not be parsed: ${String(error?.message ?? error).slice(0, 200)}`;
		return fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, {
			issues: [{ path: 'body', message }],
		});
	}
	const missing = ['eventId', 'type'].filter((key) => typeof event?.[key] !== 'string' || event[key] === '');
	if (missing.length > 0) {
		return fail(HttpStatus.BAD_REQUEST, 'The callback body is incomplete', ErrorCodes.VALIDATION_ERROR, {
			issues: missing.map((key) => ({ path: key, message: `${key} is required` })),
		});
	}

	// Out of scope: stored (answered 200, so it is not redelivered), nothing of it recorded or applied.
	const outOfScope = await scopeProblem(event, scope);
	if (outOfScope) return ignoreOutOfScope(code, event, scope, outOfScope, context);

	try {
		await client.recordCallback(event);
	} catch (error) {
		extraLogger(
			context.requestId,
			{ gatewayCode: code },
			{ message: 'gateway record of the callback could not be stored', eventId: event.eventId, error: error?.message },
			StepStatus.INBOUND_CALLBACK_RECEIVED,
			'warn'
		);
	}

	const { inbound, duplicate } = await registerInboundEvent(code, event, scope);
	if (duplicate && FinishedInboundStatuses.includes(inbound.status)) return duplicateCallback(inbound, context);

	return lockManager.withLock(
		`inbound-event:${code}:${inboundEventKey(event, scope)}`,
		async () => {
			// Re-read under the lock: a concurrent redelivery may have finished the event meanwhile.
			const current = await InboundGatewayEvent.findById(inbound._id).lean().exec();
			if (!current) return applyInboundEvent(inbound, event, context);
			if (FinishedInboundStatuses.includes(current.status)) return duplicateCallback(current, context);
			return applyInboundEvent(current, event, context);
		},
		{ ttlMs: INBOUND_LOCK_TTL_MS, waitMs: INBOUND_LOCK_WAIT_MS }
	);
}

/** @private stores a verified callback that may not touch its payment as IGNORED (reason stored) */
async function ignoreOutOfScope(code, event, scope, reason, context) {
	const { inbound, duplicate } = await registerInboundEvent(code, event, scope);
	if (duplicate && FinishedInboundStatuses.includes(inbound.status)) return duplicateCallback(inbound, context);
	await InboundGatewayEvent.updateOne(
		{ _id: inbound._id },
		{ $set: { status: InboundEventStatus.IGNORED, error: reason, processedAt: new Date() } }
	).exec();
	extraLogger(
		context.requestId,
		{ gatewayCode: code, merchantId: scope.merchantId ?? undefined },
		{ inboundEventId: inbound._id, eventId: event.eventId, type: event.type, reason },
		StepStatus.INBOUND_CALLBACK_REJECTED,
		'warn'
	);
	return ok({ status: InboundCallbackResult.IGNORED, inboundEventId: inbound._id }, `Callback ignored: ${reason}`);
}

/* ----------------------------------------------------------------- dev sink */

/**
 * POST /webhooks/sink/:behavior (not mounted in production) - a webhook receiver for developers
 * who have no server of their own yet. Verifies nothing and stores nothing.
 *
 *   ok     200                       fail   500
 *   slow   200 after twice the delivery timeout (the delivery times out)
 *   flaky  500 for attempts 1 and 2 (by X-PayFlow-Attempt), then 200
 *
 * @param {string} behavior
 * @param {{ attempt?: string|number, eventId?: string }} delivery values of the X-PayFlow-Attempt
 *        and X-PayFlow-Event-Id headers
 * @returns {Promise<object>} ServiceResult with `{ received: true, eventId, attempt }`; 500 for a
 *          simulated failure, 404 ROUTE_NOT_FOUND for an unknown behaviour
 */
async function receiveSinkEvent(behavior, delivery = {}) {
	const parsedAttempt = Number.parseInt(delivery.attempt, 10);
	const attempt = Number.isInteger(parsedAttempt) && parsedAttempt >= 1 ? parsedAttempt : 1;
	const receipt = { received: true, eventId: delivery.eventId ?? null, attempt };
	const simulatedFailure = () =>
		fail(
			HttpStatus.INTERNAL_SERVER_ERROR,
			`The webhook sink failed this delivery on purpose (${behavior})`,
			ErrorCodes.INTERNAL_ERROR,
			receipt
		);

	switch (behavior) {
		case 'ok':
			return ok(receipt, 'Webhook received');
		case 'fail':
			return simulatedFailure();
		case 'slow':
			await sleep(2 * config.webhooks.timeoutMs);
			return ok(receipt, 'Webhook received (slowly)');
		case 'flaky':
			return attempt <= 2 ? simulatedFailure() : ok(receipt, 'Webhook received');
		default:
			return fail(HttpStatus.NOT_FOUND, `Unknown webhook sink "${behavior}"`, ErrorCodes.ROUTE_NOT_FOUND);
	}
}

/**
 * Verifies the `X-PayFlow-Signature` header of a merchant webhook. Exported for merchants'
 * integration code and for tests; the documented example is in ./signature.js.
 * @see module:signature.verifySignature
 */
const verifySignature = signature.verifySignature;

Object.assign(module.exports, {
	// cross-module surface (docs/CONTRACT.md 9.5)
	dispatchEvent,
	receiveGatewayCallback,
	// panel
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
	// dev sink + helpers
	receiveSinkEvent,
	verifySignature,
});
