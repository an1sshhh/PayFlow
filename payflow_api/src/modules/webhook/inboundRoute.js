const { Router } = require('express');

const controller = require('./controller.js');
const config = require('../../config.js');

/**
 * Mounted at `/webhooks` (docs/CONTRACT.md section 13.16).
 *
 *   POST /webhooks/razorpay                Razorpay webhooks (X-Razorpay-Signature, X-Razorpay-Event-Id)
 *   POST /webhooks/gateways/:gatewayCode   asynchronous callbacks of any registered gateway,
 *                                          authenticated by the signature header its client declares
 *                                          (Razorpay: X-Razorpay-Signature; default X-Gateway-Signature)
 *   POST /webhooks/sink/:behavior          development receiver for PayFlow's own outbound
 *                                          webhooks - does not exist in production
 */
const router = Router();

router.post('/razorpay', controller.receiveRazorpayWebhook);
router.post('/gateways/:gatewayCode', controller.receiveGatewayCallback);

if (!config.isProd) {
	router.post('/sink/:behavior', controller.receiveSinkEvent);
}

module.exports = router;
