const config = require('../../config.js');

/**
 * Where an acquirer sends its webhooks for ONE merchant's account (docs/CONTRACT.md 13.16). The
 * merchant's id is part of the URL: the callback is verified with THAT merchant's webhook secret
 * and may only touch that merchant's payments and refunds.
 *
 *   razorpay        <publicBaseUrl>/webhooks/razorpay/<merchantId>
 *   any other code  <publicBaseUrl>/webhooks/gateways/<gatewayCode>/<merchantId>
 */

/** Acquirers with a named inbound route (src/modules/webhook/inboundRoute.js). */
const NAMED_ROUTES = Object.freeze({ razorpay: '/webhooks/razorpay' });

/**
 * @param {string} gatewayCode
 * @param {string} merchantId
 * @returns {string} absolute URL built from config.publicBaseUrl (same base as checkout links)
 */
function merchantWebhookUrl(gatewayCode, merchantId) {
	const code = String(gatewayCode ?? '')
		.trim()
		.toLowerCase();
	const base = NAMED_ROUTES[code] ?? `/webhooks/gateways/${encodeURIComponent(code)}`;
	return `${config.publicBaseUrl}${base}/${encodeURIComponent(merchantId)}`;
}

module.exports = { merchantWebhookUrl, NAMED_ROUTES };
