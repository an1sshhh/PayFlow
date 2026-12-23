const { Router } = require('express');

const controller = require('./controller.js');
const config = require('../../config.js');

/**
 * Mounted at `/webhooks` (docs/CONTRACT.md section 13.16).
 *
 *   POST /webhooks/razorpay/:merchantId    Razorpay webhooks of ONE merchant's account, verified with
 *                                          that merchant's webhook secret (X-Razorpay-Signature,
 *                                          X-Razorpay-Event-Id); only that merchant's payments
 *   POST /webhooks/gateways/:gatewayCode/:merchantId  the same for any registered gateway
 *   POST /webhooks/razorpay                LEGACY platform URL: only while platform keys are set
 *                                          (RAZORPAY_*), else 404 ROUTE_NOT_FOUND
 *   POST /webhooks/gateways/:gatewayCode   platform-level callbacks of any registered gateway,
 *                                          authenticated by the signature header its client declares
 *                                          (Razorpay: as POST /webhooks/razorpay; default
 *                                          X-Gateway-Signature)
 *   POST /webhooks/sink/:behavior          development receiver for PayFlow's own outbound
 *                                          webhooks - does not exist in production
 */
const router = Router();

router.post('/razorpay', controller.receiveRazorpayWebhook);
router.post('/razorpay/:merchantId', controller.receiveMerchantRazorpayWebhook);
router.post('/gateways/:gatewayCode', controller.receiveGatewayCallback);
router.post('/gateways/:gatewayCode/:merchantId', controller.receiveMerchantGatewayCallback);

if (!config.isProd) {
	router.post('/sink/:behavior', controller.receiveSinkEvent);
}

module.exports = router;
