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
 * an unauthenticated browser open the page and post the completion; the acquirer's own proof and
 * a read-back from the acquirer are what make a completion count. The RESULT-scope link always uses
 * config.checkout.tokenTtlSec.
 *
 * Three scopes:
 *   checkout  the payment link: opens the pay page, posts the completion / cancellation, and
 *             opens the result page
 *   result    handed out with the redirect after the checkout: opens the result page ONLY
 *             (signed over "<paymentId>.<expiresAtSec>.result", so it can never be used as a
 *             payment link - a result link never renews access to the pay page)
 *   return    given to an acquirer that takes the payment on its own page, to send the customer
 *             back with: opens GET / POST /checkout/:paymentId/return ONLY
 */

const TokenScope = Object.freeze({ CHECKOUT: 'checkout', RESULT: 'result', RETURN: 'return' });

// Longer than any payment stays PENDING (a 24 h session timeout, doubled while the customer is still
// paying), so a customer who comes back late still reaches the merchant.
const RETURN_TOKEN_TTL_SEC = 3 * 24 * 60 * 60;

/** The scopes a token may have to pass a check for the key's scope. */
const ACCEPTED_SCOPES = Object.freeze({
	[TokenScope.CHECKOUT]: [TokenScope.CHECKOUT],
	[TokenScope.RESULT]: [TokenScope.CHECKOUT, TokenScope.RESULT],
	[TokenScope.RETURN]: [TokenScope.RETURN],
});

/** @returns {string} hex signature of a payment id + expiry (+ scope) */
function sign(paymentId, expiresAtSec, scope = TokenScope.CHECKOUT) {
	const suffix = scope === TokenScope.CHECKOUT ? '' : `.${scope}`;
	return hmacSha256Hex(config.checkout.tokenSecret, `${paymentId}.${expiresAtSec}${suffix}`);
}

/**
 * @param {string} paymentId
 * @param {{ ttlSec?: number, expiresAt?: Date|null, now?: number, scope?: 'checkout'|'result'|'return' }} [options]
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
 * @param {{ now?: number, scope?: 'checkout'|'result'|'return' }} [options] scope (default checkout): what
 *        the token must allow - `result` accepts a result token and a payment link, `checkout` only
 *        a payment link, `return` only a return token
 * @returns {{ valid: boolean, reason: 'MISSING'|'MALFORMED'|'EXPIRED'|'INVALID'|null, expiresAt?: Date }}
 */
function verifyCheckoutToken(paymentId, token, options = {}) {
	if (typeof token !== 'string' || token.trim() === '') return { valid: false, reason: 'MISSING' };
	const match = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(token.trim());
	if (!match) return { valid: false, reason: 'MALFORMED' };
	const expiresAtSec = Number(match[1]);
	const authentic = ACCEPTED_SCOPES[options.scope ?? TokenScope.CHECKOUT]
		.map((scope) => timingSafeEqualStr(sign(paymentId, expiresAtSec, scope), match[2]))
		.includes(true);
	if (!authentic) return { valid: false, reason: 'INVALID' };
	if (expiresAtSec * 1000 <= (options.now ?? Date.now())) return { valid: false, reason: 'EXPIRED' };
	return { valid: true, reason: null, expiresAt: new Date(expiresAtSec * 1000) };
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

/**
 * Where an acquirer's own page sends the customer back to (AuthorizeRequest.returnUrl).
 * @param {string} paymentId
 * @returns {string}
 */
function acquirerReturnUrl(paymentId) {
	const { token } = createCheckoutToken(paymentId, { scope: TokenScope.RETURN, ttlSec: RETURN_TOKEN_TTL_SEC });
	return `${config.publicBaseUrl}/checkout/${encodeURIComponent(paymentId)}/return?token=${encodeURIComponent(token)}`;
}

Object.assign(module.exports, {
	TokenScope,
	RETURN_TOKEN_TTL_SEC,
	createCheckoutToken,
	verifyCheckoutToken,
	checkoutRedirect,
	acquirerReturnUrl,
});
