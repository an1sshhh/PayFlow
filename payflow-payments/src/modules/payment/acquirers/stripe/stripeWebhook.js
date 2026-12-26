// src/modules/payment/acquirers/stripe/stripeWebhook.js
//
// Shared by the Stripe SL and NSL clients' webhook():
//   - verifyStripeSignature: checks the `Stripe-Signature` header against the
//     endpoint's signing secret (credential.WEBHOOK_SECRET, the `whsec_...`
//     value of that endpoint in the Stripe dashboard).
//   - Event allow-lists: Stripe sends 5-8 events per payment (charge.updated,
//     payment_intent.created, ...). Each one that reaches the dispatcher runs a
//     full status check (bumping status_check_count) and may re-fire the
//     merchant webhook, so only terminal payment events are processed; the rest
//     are acknowledged with `isTestWebhook` (200, no processing).

const crypto = require('crypto');

const Order = require('../../../../database/models/order.js');

// Only what enrichLogWithOrder reads. Never widen this to the full order: the
// webhook result is logged and echoed back to Stripe, and the order carries
// acquirer_info (SECRET_KEY / WEBHOOK_SECRET).
const LOG_ORDER_PROJECTION = {
	trans_id: 1,
	merchant_order_token: 1,
	'merchant.id': 1,
	'merchant.mid': 1,
	'merchant.name': 1,
	amount: 1,
	curr_code: 1,
	status: 1,
};

// Stripe's default tolerance for replayed events.
const SIGNATURE_TOLERANCE_SECONDS = 300;

const NSL_EVENTS = new Set([
	'checkout.session.completed',
	'checkout.session.async_payment_succeeded',
	'checkout.session.async_payment_failed',
	'checkout.session.expired',
	'payment_intent.payment_failed',
]);

const SL_EVENTS = new Set(['payment_intent.succeeded', 'payment_intent.payment_failed', 'payment_intent.canceled']);

/**
 * Reads the signing secret(s) from the credential. A comma-separated value is
 * accepted so a secret can be rotated without downtime (old,new).
 * @param {object|undefined} credential - acquirer credential
 * @returns {string[]} configured secrets (empty when none)
 */
function getWebhookSecrets(credential) {
	return String(credential?.WEBHOOK_SECRET || '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
}

/**
 * Verifies a Stripe webhook signature: header `t=<ts>,v1=<sig>[,v1=<sig>...]`,
 * signed payload `${t}.${rawBody}`, HMAC-SHA256 hex keyed by the secret.
 * @param {string|undefined} header - value of the `stripe-signature` header
 * @param {string|undefined} rawBody - exact request bytes (req.rawBody)
 * @param {string[]} secrets - candidate signing secrets
 * @param {number} [nowSeconds] - current unix time (injectable for tests)
 * @returns {{ valid: boolean, reason?: string }}
 */
function verifyStripeSignature(header, rawBody, secrets, nowSeconds = Math.floor(Date.now() / 1000)) {
	if (!header) {
		return { valid: false, reason: 'missing Stripe-Signature header' };
	}
	if (!rawBody) {
		return { valid: false, reason: 'missing raw body' };
	}

	let timestamp = null;
	const signatures = [];
	for (const part of String(header).split(',')) {
		const [key, value] = part.split('=');
		if (key === 't') {
			timestamp = Number(value);
		} else if (key === 'v1' && value) {
			signatures.push(value);
		}
	}
	if (!Number.isFinite(timestamp) || signatures.length === 0) {
		return { valid: false, reason: 'malformed Stripe-Signature header' };
	}
	if (Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS) {
		return { valid: false, reason: 'timestamp outside tolerance' };
	}

	const signedPayload = `${timestamp}.${rawBody}`;
	for (const secret of secrets) {
		const expected = Buffer.from(crypto.createHmac('sha256', secret).update(signedPayload, 'utf8').digest('hex'));
		for (const sig of signatures) {
			const received = Buffer.from(sig);
			if (received.length === expected.length && crypto.timingSafeEqual(received, expected)) {
				return { valid: true };
			}
		}
	}
	return { valid: false, reason: 'no matching signature' };
}

/**
 * Enforces the signature when the endpoint has a secret configured. Throws on
 * failure: the dispatcher falls back to the payload's own trans_id when a client
 * returns no reference, so throwing is the only way to stop a forged event from
 * being processed (it answers 500 instead).
 * @param {object} webhookData - dispatcher envelope ({ headers, rawBody, credential, ... })
 * @param {object|undefined} credential - acquirer credential
 * @returns {boolean} true when verified, false when no secret is configured
 */
function assertStripeSignature(webhookData, credential) {
	const secrets = getWebhookSecrets(credential || webhookData?.credential);
	if (secrets.length === 0) {
		return false;
	}
	const header = webhookData?.headers?.['stripe-signature'];
	const result = verifyStripeSignature(header, webhookData?.rawBody, secrets);
	if (!result.valid) {
		throw new Error(`Stripe webhook signature verification failed: ${result.reason}`);
	}
	return true;
}

/**
 * Builds the acknowledgement returned for events this integration ignores.
 * `isTestWebhook` makes the dispatcher answer 200 without a status check.
 * @param {string} eventType - Stripe event type
 * @param {object} [logContext] - { order, acqName } for Kibana enrichment
 * @returns {object} webhook() result
 */
function ignoredEventResponse(eventType, logContext = {}) {
	return {
		success: true,
		isTestWebhook: true,
		message: `Stripe event ${eventType || 'unknown'} acknowledged without processing`,
		...logContext,
	};
}

/**
 * Read-only order lookup purely for Kibana enrichment (payflowTxnId, merchant,
 * amount...): the webhook controller logs `result.data.order`. It does not drive
 * the status transition (webhookCallAndUpdate re-verifies), so a miss or DB
 * error returns null rather than failing the webhook.
 * @param {object} object - the event's data.object (session / intent / charge)
 * @returns {Promise<object|null>} projected order, or null
 */
async function findOrderForLog(object) {
	const transId = object?.metadata?.trans_id || object?.client_reference_id;
	const stripeIds = [object?.id, object?.payment_intent].filter(Boolean);
	const or = [...(transId ? [{ trans_id: transId }] : []), ...stripeIds.map((id) => ({ temp_order_id: id }))];
	if (or.length === 0) {
		return null;
	}
	try {
		return await Order.findOne({ $or: or }, LOG_ORDER_PROJECTION).lean();
	} catch (_err) {
		return null;
	}
}

module.exports = {
	NSL_EVENTS,
	SL_EVENTS,
	assertStripeSignature,
	findOrderForLog,
	ignoredEventResponse,
	verifyStripeSignature,
};
