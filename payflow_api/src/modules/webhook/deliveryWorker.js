const { sendWebhook } = require('./sender.js');
const { activeSecrets, buildDeliveryHeaders, computeRetryDelayMs } = require('./signature.js');
const { checkWebhookTarget } = require('./urlGuard.js');
const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const webhookDBO = require('../../database/dbo/webhookDBO.js');
const { withTransaction } = require('../../database/index.js');
const WebhookDelivery = require('../../database/models/webhookDelivery.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { queue } = require('../../shared/queue/index.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { JobNames } = require('../../types/jobNames.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { WebhookDeliveryStatus, WebhookEndpointStatus } = require('../../types/webhookTypes.js');

/**
 * The `webhook.deliver` worker: one job = one HTTP attempt of one delivery.
 *
 * Why it is safe to run a job more than once (the queue is at-least-once):
 *  - one sender at a time: everything happens under the lease lock of the delivery;
 *  - a job only acts while it is the job the delivery is waiting for (`delivery.jobId`): a job
 *    that already recorded its attempt finds the next job registered there and does nothing;
 *  - the outcome is written by ONE guarded update (status DELIVERING + the attempt counter the
 *    attempt started with), so an attempt can never be logged or counted twice;
 *  - that update, the endpoint counters and the job of the next attempt commit in one
 *    transaction: a retry is never lost and never scheduled twice (the job also has a dedupe key).
 * What can repeat is the HTTP call itself when a worker dies between sending and recording -
 * receivers de-duplicate on `X-PayFlow-Event-Id`.
 */

/**
 * Runs of ONE job. A job covers one delivery attempt; further runs exist only for problems on
 * PayFlow's side (worker crash, database error), never for a receiver that failed - that is a
 * recorded attempt followed by a NEW job.
 */
const DELIVERY_JOB_MAX_ATTEMPTS = 3;
const DELIVERY_JOB_BACKOFF = Object.freeze({ delayMs: 1000, maxDelayMs: 30000 });
// The lock outlives the HTTP timeout by this much (database work before and after the call).
const LOCK_MARGIN_MS = 10000;
const ENDPOINT_DISABLED_ERROR = 'endpoint disabled';

/** @returns {string} dedupe key of the job that performs attempt `attemptNumber` of a delivery */
function deliveryJobKey(deliveryId, attemptNumber) {
	return `${JobNames.WEBHOOK_DELIVER}:${deliveryId}:${attemptNumber}`;
}

/**
 * Enqueues the job of one delivery attempt (idempotent through the dedupe key).
 * @param {string} deliveryId
 * @param {number} attemptNumber 1-based attempt the job will perform
 * @param {{ delayMs?: number, session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<{ jobId: string, deduplicated: boolean }>}
 */
async function scheduleDeliveryJob(deliveryId, attemptNumber, options = {}) {
	return queue.enqueue(
		JobNames.WEBHOOK_DELIVER,
		{ deliveryId },
		{
			delayMs: options.delayMs ?? 0,
			maxAttempts: DELIVERY_JOB_MAX_ATTEMPTS,
			backoff: DELIVERY_JOB_BACKOFF,
			dedupeKey: deliveryJobKey(deliveryId, attemptNumber),
			session: options.session,
		}
	);
}

function logContext(delivery, status) {
	return {
		merchantId: delivery.merchantId,
		paymentId: delivery.paymentId ?? undefined,
		refundId: delivery.refundId ?? undefined,
		status,
	};
}

/**
 * Stores the outcome of an attempt and what follows from it, atomically.
 * @returns {Promise<object|null>} the updated delivery, or null when this attempt was already recorded
 */
async function recordAttempt(delivery, attemptNumber, result) {
	const finishedAt = new Date(result.startedAt.getTime() + result.durationMs);
	const retry = !result.success && attemptNumber < delivery.maxAttempts;
	const delayMs = retry ? computeRetryDelayMs(attemptNumber) : 0;
	const entry = {
		attempt: attemptNumber,
		startedAt: result.startedAt,
		durationMs: result.durationMs,
		statusCode: result.statusCode,
		success: result.success,
		error: result.error,
		responseBody: result.responseBody,
	};
	const set = { lastAttemptAt: result.startedAt, lastStatusCode: result.statusCode, lastError: result.error };
	if (result.success) {
		Object.assign(set, { status: WebhookDeliveryStatus.SUCCEEDED, deliveredAt: finishedAt, nextAttemptAt: null });
	} else if (retry) {
		Object.assign(set, {
			status: WebhookDeliveryStatus.RETRYING,
			nextAttemptAt: new Date(finishedAt.getTime() + delayMs),
		});
	} else {
		Object.assign(set, { status: WebhookDeliveryStatus.FAILED, nextAttemptAt: null });
	}

	return withTransaction(async (session) => {
		const updated = await webhookDBO.recordDeliveryAttempt(delivery._id, attemptNumber - 1, entry, set, { session });
		if (!updated) return null;
		await webhookDBO.recordEndpointResult(delivery.endpointId, result.success, finishedAt, { session });
		if (!retry) return updated;

		const { jobId } = await scheduleDeliveryJob(delivery._id, attemptNumber + 1, { delayMs, session });
		await WebhookDelivery.updateOne({ _id: delivery._id }, { $set: { jobId } }, { session }).exec();
		return { ...updated, jobId };
	});
}

async function deliverUnderLock(deliveryId, job) {
	const reqId = job.jobId ?? '';
	const delivery = await webhookDBO.findDeliveryById(deliveryId);
	if (!delivery) return { deliveryId, skipped: 'DELIVERY_NOT_FOUND' };
	if (!webhookDBO.OpenDeliveryStatuses.includes(delivery.status)) {
		return { deliveryId, skipped: 'ALREADY_FINAL', status: delivery.status };
	}
	// Another job owns the next attempt: this one already did its work (or was superseded).
	if (delivery.jobId && delivery.jobId !== job.jobId) {
		return { deliveryId, skipped: 'STALE_JOB', status: delivery.status };
	}

	if (delivery.attemptCount >= delivery.maxAttempts) {
		await webhookDBO.closeDeliveryAsFailed(deliveryId, delivery.lastError ?? 'attempts exhausted');
		return { deliveryId, status: WebhookDeliveryStatus.FAILED, attempt: delivery.attemptCount };
	}

	const endpoint = await webhookDBO.findEndpointById(delivery.endpointId, { withSecrets: true });
	if (!endpoint || endpoint.status !== WebhookEndpointStatus.ENABLED) {
		await webhookDBO.closeDeliveryAsFailed(deliveryId, ENDPOINT_DISABLED_ERROR);
		extraLogger(
			reqId,
			logContext(delivery, WebhookDeliveryStatus.FAILED),
			{ deliveryId, endpointId: delivery.endpointId, eventId: delivery.eventId, reason: ENDPOINT_DISABLED_ERROR },
			StepStatus.WEBHOOK_DELIVERY_FAILED,
			'warn'
		);
		return { deliveryId, status: WebhookDeliveryStatus.FAILED, attempt: delivery.attemptCount };
	}

	const claimed = await webhookDBO.claimDeliveryForSending(deliveryId, delivery.attemptCount);
	if (!claimed) return { deliveryId, skipped: 'CONCURRENT_UPDATE' };

	const attemptNumber = claimed.attemptCount + 1;
	const rawBody = JSON.stringify(claimed.payload);
	const target = await checkWebhookTarget(claimed.url);
	const result = target.allowed
		? await sendWebhook({
				url: claimed.url,
				body: rawBody,
				headers: buildDeliveryHeaders(claimed, rawBody, activeSecrets(endpoint), attemptNumber),
				timeoutMs: config.webhooks.timeoutMs,
			})
		: {
				startedAt: new Date(),
				durationMs: 0,
				statusCode: null,
				success: false,
				error: `blocked: ${target.reason}`,
				responseBody: null,
			};

	const updated = await recordAttempt(claimed, attemptNumber, result);
	if (!updated) return { deliveryId, skipped: 'ALREADY_RECORDED' };

	const payload = {
		deliveryId,
		endpointId: updated.endpointId,
		eventId: updated.eventId,
		eventType: updated.eventType,
		attempt: attemptNumber,
		maxAttempts: updated.maxAttempts,
		statusCode: result.statusCode,
		durationMs: result.durationMs,
		error: result.error,
		nextAttemptAt: updated.nextAttemptAt,
	};
	if (updated.status === WebhookDeliveryStatus.SUCCEEDED) {
		extraLogger(reqId, logContext(updated, updated.status), payload, StepStatus.WEBHOOK_DELIVERED);
	} else if (updated.status === WebhookDeliveryStatus.RETRYING) {
		extraLogger(reqId, logContext(updated, updated.status), payload, StepStatus.WEBHOOK_DELIVERY_FAILED, 'warn');
	} else {
		extraLogger(reqId, logContext(updated, updated.status), payload, StepStatus.WEBHOOK_DELIVERY_EXHAUSTED, 'error');
	}
	return { deliveryId, status: updated.status, attempt: attemptNumber, statusCode: result.statusCode };
}

/**
 * Performs the next attempt of a delivery, if `job` is the job that delivery is waiting for.
 * Safe to call any number of times and from several workers at once.
 *
 * @param {string} deliveryId
 * @param {{ jobId?: string }} [job] the job context given by the queue
 * @returns {Promise<{ deliveryId: string, status?: string, attempt?: number, statusCode?: number|null, skipped?: string }>}
 *          `skipped` says why nothing was sent (DELIVERY_NOT_FOUND, ALREADY_FINAL, STALE_JOB,
 *          CONCURRENT_UPDATE, ALREADY_RECORDED)
 * @throws {ApiError} 409 RESOURCE_LOCKED when another worker holds the delivery for longer than expected
 */
async function processDelivery(deliveryId, job = {}) {
	const timeoutMs = config.webhooks.timeoutMs;
	return lockManager.withLock(lockKey.webhookDelivery(deliveryId), () => deliverUnderLock(deliveryId, job), {
		ttlMs: timeoutMs + LOCK_MARGIN_MS,
		// A sender that is alive finishes within the HTTP timeout; wait for it, then see what is left to do.
		waitMs: timeoutMs + LOCK_MARGIN_MS / 2,
	});
}

/**
 * Handler of the `webhook.deliver` job.
 *
 * A receiver that fails is NOT an error here (the attempt is recorded and the next job is
 * scheduled). Errors that do escape are PayFlow's own (database, lock): the queue re-runs the
 * job, and when its last run fails too the delivery is closed as FAILED so that it does not stay
 * open for ever - it can then be replayed from the panel.
 *
 * @param {{ deliveryId?: string }} payload
 * @param {import('../../shared/queue/JobQueue.js').JobContext} job
 */
async function handleDeliveryJob(payload, job) {
	const deliveryId = payload?.deliveryId;
	if (typeof deliveryId !== 'string' || deliveryId === '') return { skipped: 'INVALID_PAYLOAD' };
	try {
		return await processDelivery(deliveryId, job);
	} catch (error) {
		const lockBusy = ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED;
		if (job?.isLastAttempt && !lockBusy) {
			const reason = `internal error: ${String(error?.message ?? error).slice(0, 200)}`;
			await webhookDBO.closeDeliveryAsFailed(deliveryId, reason, { jobId: job.jobId }).catch(() => undefined);
			extraLogger(job.jobId, {}, { deliveryId, error: reason }, StepStatus.WEBHOOK_DELIVERY_EXHAUSTED, 'error');
		}
		throw error;
	}
}

module.exports = {
	DELIVERY_JOB_MAX_ATTEMPTS,
	ENDPOINT_DISABLED_ERROR,
	deliveryJobKey,
	scheduleDeliveryJob,
	processDelivery,
	handleDeliveryJob,
};
