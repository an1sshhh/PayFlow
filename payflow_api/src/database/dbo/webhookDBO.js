const { WebhookDeliveryStatus, WebhookEndpointStatus, WEBHOOK_ALL_EVENTS } = require('../../types/webhookTypes.js');
const WebhookDelivery = require('../models/webhookDelivery.js');
const WebhookEndpoint = require('../models/webhookEndpoint.js');

/**
 * Data-access helpers for webhook endpoints and deliveries. They hold the guarded, atomic updates
 * of the delivery state machine (PENDING -> DELIVERING -> SUCCEEDED | RETRYING -> ... -> FAILED),
 * so that the worker, the replay action and a re-run job all go through the same guards.
 * All of them accept `{ session }` and take part in the caller's transaction.
 */

/** Statuses in which a delivery still has an attempt to make. */
const OpenDeliveryStatuses = Object.freeze([
	WebhookDeliveryStatus.PENDING,
	WebhookDeliveryStatus.RETRYING,
	WebhookDeliveryStatus.DELIVERING,
]);

/** List projection of a delivery: everything except the attempt log and the payload. */
const DELIVERY_LIST_PROJECTION = '-attempts -payload';

/**
 * @param {string} endpointId
 * @param {{ merchantId?: string|null, withSecrets?: boolean, session?: import('mongoose').ClientSession }} [options]
 *        merchantId: when given, an endpoint of another merchant is reported as not found;
 *        withSecrets: also load `secret` / `previousSecret` (signing only - never return them)
 * @returns {Promise<object|null>} lean endpoint
 */
async function findEndpointById(endpointId, options = {}) {
	const filter = { _id: endpointId };
	if (options.merchantId) filter.merchantId = options.merchantId;
	const query = WebhookEndpoint.findOne(filter).session(options.session ?? null);
	if (options.withSecrets) query.select('+secret +previousSecret');
	return query.lean().exec();
}

/**
 * The merchant's ENABLED endpoints that subscribed to `eventType` (or to everything).
 * @param {string} merchantId
 * @param {string} eventType WebhookEventTypes value
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<{ _id: string, url: string }[]>} oldest endpoint first
 */
async function findSubscribedEndpoints(merchantId, eventType, options = {}) {
	return WebhookEndpoint.find({
		merchantId,
		status: WebhookEndpointStatus.ENABLED,
		events: { $in: [eventType, WEBHOOK_ALL_EVENTS] },
	})
		.select('_id url')
		.sort({ createdAt: 1, _id: 1 })
		.session(options.session ?? null)
		.lean()
		.exec();
}

/**
 * Ids of the endpoints that already hold a (non replay) delivery of an event - the read side of
 * the unique index (endpointId, eventId).
 * @param {string} eventId
 * @param {string[]} endpointIds
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<Set<string>>}
 */
async function findEndpointIdsHavingEvent(eventId, endpointIds, options = {}) {
	if (endpointIds.length === 0) return new Set();
	const existing = await WebhookDelivery.find({ endpointId: { $in: endpointIds }, eventId, isReplay: false })
		.select('endpointId')
		.session(options.session ?? null)
		.lean()
		.exec();
	return new Set(existing.map((delivery) => delivery.endpointId));
}

/**
 * @param {string} deliveryId
 * @param {{ merchantId?: string|null, summary?: boolean, session?: import('mongoose').ClientSession }} [options]
 *        summary: leave out `attempts` and `payload`
 * @returns {Promise<object|null>} lean delivery
 */
async function findDeliveryById(deliveryId, options = {}) {
	const filter = { _id: deliveryId };
	if (options.merchantId) filter.merchantId = options.merchantId;
	const query = WebhookDelivery.findOne(filter).session(options.session ?? null);
	if (options.summary) query.select(DELIVERY_LIST_PROJECTION);
	return query.lean().exec();
}

/**
 * Takes a delivery for sending: PENDING | RETRYING | DELIVERING -> DELIVERING, guarded on the
 * attempt counter the caller saw. `null` means somebody else moved the delivery in the meantime.
 * (DELIVERING is accepted so that a sender which died mid-attempt can be resumed by its job.)
 *
 * @param {string} deliveryId
 * @param {number} expectedAttemptCount attempts recorded so far, as read by the caller
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object|null>} the claimed lean delivery
 */
async function claimDeliveryForSending(deliveryId, expectedAttemptCount, options = {}) {
	return WebhookDelivery.findOneAndUpdate(
		{ _id: deliveryId, status: { $in: OpenDeliveryStatuses }, attemptCount: expectedAttemptCount },
		{ $set: { status: WebhookDeliveryStatus.DELIVERING } },
		{ returnDocument: 'after', session: options.session ?? null }
	)
		.lean()
		.exec();
}

/**
 * Writes the outcome of one HTTP attempt: appends the log entry, bumps the counter and moves the
 * delivery to its next status - in ONE update guarded on `status = DELIVERING` and on the counter
 * the attempt was started with. A second writer of the same attempt (a job that ran twice) does
 * not match and changes nothing.
 *
 * @param {string} deliveryId
 * @param {number} expectedAttemptCount attempts recorded BEFORE this one
 * @param {object} attempt entry for `attempts[]`: { attempt, startedAt, durationMs, statusCode, success, error, responseBody }
 * @param {object} set fields of the delivery after the attempt (status, nextAttemptAt, deliveredAt ...)
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object|null>} the updated lean delivery (without payload), or null when the guard did not match
 */
async function recordDeliveryAttempt(deliveryId, expectedAttemptCount, attempt, set, options = {}) {
	return WebhookDelivery.findOneAndUpdate(
		{ _id: deliveryId, status: WebhookDeliveryStatus.DELIVERING, attemptCount: expectedAttemptCount },
		{ $push: { attempts: attempt }, $inc: { attemptCount: 1 }, $set: set },
		{ returnDocument: 'after', session: options.session ?? null }
	)
		.select('-payload')
		.lean()
		.exec();
}

/**
 * Ends a delivery that still had attempts to make without sending anything (endpoint gone or
 * disabled, attempts used up, unrecoverable internal error).
 *
 * @param {string} deliveryId
 * @param {string} reason stored as `lastError`
 * @param {{ jobId?: string, session?: import('mongoose').ClientSession }} [options] jobId: only when
 *        that job still owns the next attempt
 * @returns {Promise<object|null>} the updated lean delivery (summary), or null when it was not open any more
 */
async function closeDeliveryAsFailed(deliveryId, reason, options = {}) {
	const filter = { _id: deliveryId, status: { $in: OpenDeliveryStatuses } };
	if (options.jobId) filter.jobId = options.jobId;
	return WebhookDelivery.findOneAndUpdate(
		filter,
		{ $set: { status: WebhookDeliveryStatus.FAILED, lastError: reason, nextAttemptAt: null } },
		{ returnDocument: 'after', session: options.session ?? null }
	)
		.select(DELIVERY_LIST_PROJECTION)
		.lean()
		.exec();
}

/**
 * Updates the health counters of an endpoint after an attempt.
 * @param {string} endpointId
 * @param {boolean} success
 * @param {Date} at when the attempt finished
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 */
async function recordEndpointResult(endpointId, success, at, options = {}) {
	const update = success
		? { $set: { lastDeliveryAt: at, lastSuccessAt: at, consecutiveFailures: 0 } }
		: { $set: { lastDeliveryAt: at, lastFailureAt: at }, $inc: { consecutiveFailures: 1 } };
	await WebhookEndpoint.updateOne({ _id: endpointId }, update, { session: options.session ?? null }).exec();
}

module.exports = {
	OpenDeliveryStatuses,
	DELIVERY_LIST_PROJECTION,
	findEndpointById,
	findSubscribedEndpoints,
	findEndpointIdsHavingEvent,
	findDeliveryById,
	claimDeliveryForSending,
	recordDeliveryAttempt,
	closeDeliveryAsFailed,
	recordEndpointResult,
};
