const config = require('../../config.js');
const WebhookHeaders = Object.freeze({
	EVENT_ID: 'X-PayFlow-Event-Id',
	EVENT_TYPE: 'X-PayFlow-Event-Type',
	DELIVERY_ID: 'X-PayFlow-Delivery-Id',
	ATTEMPT: 'X-PayFlow-Attempt',
});

const WEBHOOK_USER_AGENT = 'PayFlow-Webhooks/1.0';
/** Retry delays are spread by +-20 %. */
const RETRY_JITTER = 0.2;

/**
 * Headers of one delivery attempt.
 * @param {{ _id: string, eventId: string, eventType: string }} delivery
 * @param {number} attempt 1-based attempt number
 * @returns {Record<string, string>}
 */
function buildDeliveryHeaders(delivery, attempt) {
	return {
		'Content-Type': 'application/json',
		'User-Agent': WEBHOOK_USER_AGENT,
		[WebhookHeaders.EVENT_ID]: delivery.eventId,
		[WebhookHeaders.EVENT_TYPE]: delivery.eventType,
		[WebhookHeaders.DELIVERY_ID]: delivery._id,
		[WebhookHeaders.ATTEMPT]: String(attempt),
	};
}

/**
 * Pause before the next attempt, given that attempt `attempt` (1-based) just failed:
 * `min(retryMaxMs, retryBaseMs * 2^(attempt - 1))`, spread by +-20 % so that many deliveries
 * failing together do not retry in lock-step. With the defaults: ~5 s, 10 s, 20 s, 40 s, 80 s.
 *
 * @param {number} attempt 1-based number of the attempt that failed
 * @param {() => number} [random] injectable for tests
 * @returns {number} milliseconds
 */
function computeRetryDelayMs(attempt, random = Math.random) {
	const { retryBaseMs, retryMaxMs } = config.webhooks;
	const exponent = Math.min(Math.max(attempt, 1) - 1, 30);
	const capped = Math.min(retryMaxMs, retryBaseMs * 2 ** exponent);
	const factor = 1 + (random() * 2 - 1) * RETRY_JITTER;
	return Math.max(0, Math.round(capped * factor));
}

module.exports = {
	WebhookHeaders,
	WEBHOOK_USER_AGENT,
	RETRY_JITTER,
	buildDeliveryHeaders,
	computeRetryDelayMs,
};
