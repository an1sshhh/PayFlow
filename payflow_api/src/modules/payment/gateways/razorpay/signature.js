const { hmacSha256Hex, timingSafeEqualStr } = require('../../../../shared/utils/crypto.js');

/**
 * Razorpay's two signatures (both hex HMAC-SHA256):
 *
 *  - Checkout: after a successful payment Razorpay Checkout hands the browser
 *    `razorpay_signature = HMAC_SHA256(order_id + "|" + razorpay_payment_id, key_secret)`.
 *  - Webhooks: header `X-Razorpay-Signature = HMAC_SHA256(raw request body, webhook_secret)`.
 *
 * Comparisons are constant time. A missing secret or signature never verifies.
 */

/** @returns {string} the checkout signature Razorpay computes for an order + payment */
function checkoutSignature(orderId, paymentId, keySecret) {
	return hmacSha256Hex(keySecret, `${orderId}|${paymentId}`);
}

/** @returns {boolean} */
function verifyCheckoutSignature({ orderId, paymentId, signature }, keySecret) {
	if (!keySecret || !orderId || !paymentId || typeof signature !== 'string' || signature === '') return false;
	return timingSafeEqualStr(checkoutSignature(orderId, paymentId, keySecret), signature.trim().toLowerCase());
}

/** @returns {string} the X-Razorpay-Signature of a webhook body */
function webhookSignature(rawBody, webhookSecret) {
	return hmacSha256Hex(webhookSecret, rawBody);
}

/** @returns {boolean} */
function verifyWebhookSignature(rawBody, signature, webhookSecret) {
	if (!webhookSecret || typeof rawBody !== 'string' || rawBody === '') return false;
	if (typeof signature !== 'string' || signature.trim() === '') return false;
	return timingSafeEqualStr(webhookSignature(rawBody, webhookSecret), signature.trim().toLowerCase());
}

module.exports = { checkoutSignature, verifyCheckoutSignature, webhookSignature, verifyWebhookSignature };
