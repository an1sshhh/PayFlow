const config = require('../../../../config.js');

/**
 * Razorpay credentials and mode, resolved once per client from src/config.js (or from explicit
 * options in tests and the seed). Values are never logged; describe() is safe to show anywhere.
 */

const LIVE_KEY_PREFIX = 'rzp_live_';
const TEST_KEY_PREFIX = 'rzp_test_';

/**
 * @typedef {object} RazorpaySettings
 * @property {boolean} configured   keys present and accepted
 * @property {string} status        'configured' | 'not configured' | 'refused: ...'
 * @property {string|null} reason   why it is not configured (no secret in it)
 * @property {string} mode          'test' (or 'live' when explicitly allowed)
 * @property {string} keyId         public key id (shown to the browser by Checkout)
 * @property {string} keySecret
 * @property {string} webhookSecret
 * @property {string} apiBaseUrl
 * @property {string} checkoutScriptUrl
 * @property {number} requestTimeoutMs
 * @property {number} maxRetries
 * @property {number} retryBaseMs
 * @property {string} displayName
 */

/**
 * @param {Partial<typeof config.razorpay>} [overrides] explicit values (tests, seed)
 * @returns {RazorpaySettings}
 */
function resolveRazorpaySettings(overrides = {}) {
	const source = { ...config.razorpay, ...overrides };
	const keyId = String(source.keyId ?? '').trim();
	const keySecret = String(source.keySecret ?? '').trim();
	const mode = String(source.mode ?? 'test').toLowerCase();
	const base = {
		mode,
		keyId,
		keySecret,
		webhookSecret: String(source.webhookSecret ?? '').trim(),
		apiBaseUrl: String(source.apiBaseUrl).replace(/\/+$/, ''),
		checkoutScriptUrl: source.checkoutScriptUrl,
		requestTimeoutMs: source.requestTimeoutMs,
		maxRetries: Math.max(0, source.maxRetries ?? 0),
		retryBaseMs: Math.max(0, source.retryBaseMs ?? 0),
		displayName: source.displayName,
	};
	const refuse = (reason) => ({ ...base, configured: false, status: `refused: ${reason}`, reason });

	if (!keyId || !keySecret) {
		return {
			...base,
			configured: false,
			status: 'not configured',
			reason: 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not set',
		};
	}
	const liveKey = keyId.startsWith(LIVE_KEY_PREFIX);
	if (!source.allowLive) {
		if (mode !== 'test') return refuse(`RAZORPAY_MODE must be "test" (got "${mode}")`);
		if (liveKey) return refuse('a live key (rzp_live_...) was supplied; PayFlow runs Razorpay in test mode only');
	}
	return { ...base, configured: true, status: 'configured', reason: null };
}

/** @returns {object} what GET /health shows about Razorpay (no secret, no key id) */
function describe(settings) {
	return {
		configured: settings.configured,
		status: settings.status,
		mode: settings.mode,
		reason: settings.reason,
		webhookSecretSet: Boolean(settings.webhookSecret),
	};
}

module.exports = { resolveRazorpaySettings, describe, LIVE_KEY_PREFIX, TEST_KEY_PREFIX };
