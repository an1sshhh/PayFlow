const { hmacSha256Hex, timingSafeEqualStr } = require('../../../../shared/utils/crypto.js');

/**
 * Razorpay Checkout signature:
 *
 *  - Checkout: after a successful payment Razorpay Checkout hands the browser
 *    `razorpay_signature = HMAC_SHA256(order_id + "|" + razorpay_payment_id, key_secret)`.
 *
 * Comparisons are constant time. A missing secret or signature never verifies.
 */

/** @returns {string} the checkout signature Razorpay computes for an order + payment */
function checkoutSignature(orderId, paymentId, keySecret) {
	return hmacSha256Hex(keySecret, `${orderId}|${paymentId}`);
}

/** @returns {boolean} */
function verifyCheckoutSignature({ orderId, paymentId, signature }, keySecret) {
	// The fields come from the browser: a form can send an object where a string belongs.
	const given = [orderId, paymentId, signature].every((value) => typeof value === 'string' && value !== '');
	if (!keySecret || !given) return false;
	return timingSafeEqualStr(checkoutSignature(orderId, paymentId, keySecret), signature.trim().toLowerCase());
}

module.exports = { checkoutSignature, verifyCheckoutSignature };
