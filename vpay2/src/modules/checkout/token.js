const config = require('../../config.js');
const { hmacSha256Hex, timingSafeEqualStr } = require('../../shared/utils/crypto.js');

/**
 * Short-lived signed links to the hosted checkout page:
 *
 *   <publicBaseUrl>/checkout/<paymentId>?token=<expiresAtSec>.<hex HMAC-SHA256(secret, "<paymentId>.<expiresAtSec>")>
 *
 * The token binds the link to ONE payment and expires after config.checkout.tokenTtlSec, or at
 * the payment's own `pendingExpiresAt` when the merchant's acquirer entry sets a session timeout
 * (payment/sessionTimeout.js: the link and the PENDING payment expire together). It is what lets
 * an unauthenticated browser open the page and post the completion; Razorpay's own signature and
 * a read-back from Razorpay are what make a completion count. The RESULT-scope link always uses
 * config.checkout.tokenTtlSec.
 *
 * Two scopes:
 *   checkout  the payment link: opens the pay page, posts the completion / cancellation, and
 *             opens the result page
 *   result    handed out with the redirect after the checkout: opens the result page ONLY
 *             (signed over "<paymentId>.<expiresAtSec>.result", so it can never be used as a
 *             payment link - a result link never renews access to the pay page)
 */

const TokenScope = Object.freeze({ CHECKOUT: 'checkout', RESULT: 'result' });

/** @returns {string} hex signature of a payment id + expiry (+ scope) */
function sign(paymentId, expiresAtSec, scope = TokenScope.CHECKOUT) {
	const suffix = scope === TokenScope.CHECKOUT ? '' : `.${scope}`;
	return hmacSha256Hex(config.checkout.tokenSecret, `${paymentId}.${expiresAtSec}${suffix}`);
}

/**
 * @param {string} paymentId
 * @param {{ ttlSec?: number, expiresAt?: Date|null, now?: number, scope?: 'checkout'|'result' }} [options]
 *        scope default checkout; expiresAt: a fixed expiry (whole seconds, rounded down) instead of
 *        now + ttlSec
 * @returns {{ token: string, expiresAt: Date }}
 */
function createCheckoutToken(paymentId, options = {}) {
	const nowSec = Math.floor((options.now ?? Date.now()) / 1000);
	const expiresAtSec = options.expiresAt
		? Math.floor(new Date(options.expiresAt).getTime() / 1000)
		: nowSec + (options.ttlSec ?? config.checkout.tokenTtlSec);
	const signature = sign(paymentId, expiresAtSec, options.scope ?? TokenScope.CHECKOUT);
	return { token: `${expiresAtSec}.${signature}`, expiresAt: new Date(expiresAtSec * 1000) };
}

/**
 * @param {string} paymentId
 * @param {string|undefined|null} token
 * @param {{ now?: number, scope?: 'checkout'|'result' }} [options] scope (default checkout): what the
 *        token must allow - `result` accepts a result token and a payment link, `checkout` only a
 *        payment link
 * @returns {{ valid: boolean, reason: 'MISSING'|'MALFORMED'|'EXPIRED'|'INVALID'|null }}
 */
function verifyCheckoutToken(paymentId, token, options = {}) {
	if (typeof token !== 'string' || token.trim() === '') return { valid: false, reason: 'MISSING' };
	const match = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(token.trim());
	if (!match) return { valid: false, reason: 'MALFORMED' };
	const expiresAtSec = Number(match[1]);
	const scopes = options.scope === TokenScope.RESULT ? [TokenScope.CHECKOUT, TokenScope.RESULT] : [TokenScope.CHECKOUT];
	const authentic = scopes
		.map((scope) => timingSafeEqualStr(sign(paymentId, expiresAtSec, scope), match[2]))
		.includes(true);
	if (!authentic) return { valid: false, reason: 'INVALID' };
	if (expiresAtSec * 1000 <= (options.now ?? Date.now())) return { valid: false, reason: 'EXPIRED' };
	return { valid: true, reason: null };
}

/**
 * The customer-facing link of a payment's hosted checkout page.
 * @param {string} paymentId
 * @param {{ expiresAt?: Date|null }} [options] expiresAt: the payment's pendingExpiresAt when its
 *        acquirer entry sets a session timeout; absent = now + config.checkout.tokenTtlSec
 * @returns {{ type: 'redirect', url: string, expiresAt: Date }}
 */
function checkoutRedirect(paymentId, options = {}) {
	const { token, expiresAt } = createCheckoutToken(paymentId, { expiresAt: options.expiresAt ?? null });
	const url = `${config.publicBaseUrl}/checkout/${encodeURIComponent(paymentId)}?token=${encodeURIComponent(token)}`;
	return { type: 'redirect', url, expiresAt };
}

Object.assign(module.exports, { TokenScope, createCheckoutToken, verifyCheckoutToken, checkoutRedirect });
