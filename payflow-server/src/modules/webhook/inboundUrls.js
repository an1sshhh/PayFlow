const config = require('../../config.js');

/**
 * @param {string} gatewayCode
 * @param {string} merchantId
 * @returns {string} absolute URL built from config.publicBaseUrl (same base as checkout links)
 */
function merchantWebhookUrl(gatewayCode, merchantId) {
	const code = String(gatewayCode ?? '')
		.trim()
		.toLowerCase();
	const base = `/webhooks/gateways/${encodeURIComponent(code)}`;
	return `${config.publicBaseUrl}${base}/${encodeURIComponent(merchantId)}`;
}

module.exports = { merchantWebhookUrl };
