const config = require('../../config.js');
const crypto = require('../../shared/utils/crypto.js');

/**
 * Signing of outbound merchant webhooks and the helper a receiver verifies them with.
 *
 * Every delivery carries
 *
 *   X-PayFlow-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 *
 * While an endpoint secret is being rotated the header holds one `v1=` per valid secret, so a
 * receiver can switch to the new secret at any moment of the grace period.
 */

const WebhookHeaders = Object.freeze({
	SIGNATURE: crypto.SIGNATURE_HEADER,
	EVENT_ID: 'X-PayFlow-Event-Id',
	EVENT_TYPE: 'X-PayFlow-Event-Type',
	DELIVERY_ID: 'X-PayFlow-Delivery-Id',
	ATTEMPT: 'X-PayFlow-Attempt',
});

const WEBHOOK_USER_AGENT = 'PayFlow-Webhooks/1.0';
/** Retry delays are spread by +-20 %. */
const RETRY_JITTER = 0.2;

/**
 * The secrets a delivery is signed with right now: the current one, plus the previous one until
 * its rotation grace period ends.
 * @param {{ secret: string, previousSecret?: string|null, previousSecretExpiresAt?: Date|null }} endpoint
 *        loaded with its secrets
 * @param {Date} [now]
 * @returns {string[]}
 */
function activeSecrets(endpoint, now = new Date()) {
	const secrets = [endpoint.secret];
	const expiresAt = endpoint.previousSecretExpiresAt ? new Date(endpoint.previousSecretExpiresAt) : null;
	if (endpoint.previousSecret && expiresAt && expiresAt.getTime() > now.getTime()) {
		secrets.push(endpoint.previousSecret);
	}
	return secrets.filter(Boolean);
}

/**
 * Headers of one delivery attempt.
 * @param {{ _id: string, eventId: string, eventType: string }} delivery
 * @param {string} rawBody the exact bytes that are sent
 * @param {string[]} secrets from activeSecrets()
 * @param {number} attempt 1-based attempt number
 * @param {number} [timestampSec] defaults to now
 * @returns {Record<string, string>}
 */
function buildDeliveryHeaders(delivery, rawBody, secrets, attempt, timestampSec) {
	return {
		'Content-Type': 'application/json',
		'User-Agent': WEBHOOK_USER_AGENT,
		[WebhookHeaders.SIGNATURE]: crypto.signPayload(secrets, rawBody, timestampSec),
		[WebhookHeaders.EVENT_ID]: delivery.eventId,
		[WebhookHeaders.EVENT_TYPE]: delivery.eventType,
		[WebhookHeaders.DELIVERY_ID]: delivery._id,
		[WebhookHeaders.ATTEMPT]: String(attempt),
	};
}

/**
 * Verifies the `X-PayFlow-Signature` header of a webhook - what a merchant's receiver does before
 * it trusts a notification.
 *
 * Rules: verify against the RAW request body (the bytes as received, before any JSON parsing),
 * compare in constant time, and reject timestamps outside the tolerance (replay protection,
 * 300 seconds by default).
 *
 * @example
 * // Express receiver. The raw body is needed, so the JSON parser must not run first.
 * app.post('/webhooks/payflow', express.raw({ type: 'application/json' }), (req, res) => {
 *   const rawBody = req.body.toString('utf8');
 *   const check = verifySignature(process.env.PAYFLOW_WEBHOOK_SECRET, rawBody, req.get('X-PayFlow-Signature'));
 *   if (!check.valid) return res.status(400).send(check.reason);
 *
 *   const event = JSON.parse(rawBody);
 *   // X-PayFlow-Event-Id (= event.id) is identical on every retry and replay: use it to de-duplicate.
 *   if (!alreadyHandled(event.id)) handle(event);
 *   return res.sendStatus(200); // any 2xx within 5 seconds = delivered; anything else is retried
 * });
 *
 * @example
 * // The same check without this helper (any language: HMAC-SHA256, hex, constant-time compare).
 * const crypto = require('crypto');
 * function verify(secret, rawBody, header, toleranceSec = 300) {
 *   const parts = header.split(',').map((part) => part.trim().split('='));
 *   const timestamp = parts.find(([name]) => name === 't')?.[1];
 *   const signatures = parts.filter(([name]) => name === 'v1').map(([, value]) => value);
 *   if (!timestamp || Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSec) return false;
 *   const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
 *   return signatures.some(
 *     (candidate) =>
 *       candidate.length === expected.length && crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(expected))
 *   );
 * }
 *
 * @param {string|string[]} secret the endpoint secret (`whsec_...`); a list during a rotation
 * @param {string} rawBody exact request body as received
 * @param {string|undefined|null} signatureHeader value of `X-PayFlow-Signature`
 * @param {{ toleranceSec?: number, nowMs?: number }} [options] toleranceSec defaults to
 *        config.webhooks.signatureToleranceSec (300); 0 disables the timestamp check
 * @returns {{ valid: boolean, reason: string|null, timestampSec: number|null }} reason is
 *          MISSING_HEADER | MALFORMED_HEADER | TIMESTAMP_OUT_OF_TOLERANCE | SIGNATURE_MISMATCH
 */
function verifySignature(secret, rawBody, signatureHeader, options = {}) {
	return crypto.verifySignature(secret, rawBody, signatureHeader, options);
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
	activeSecrets,
	buildDeliveryHeaders,
	verifySignature,
	computeRetryDelayMs,
};
