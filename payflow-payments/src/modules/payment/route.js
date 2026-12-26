const { Router } = require('express');

const paymentController = require('./controller.js');
const { validateAuthCapture, validateCharge } = require('../../middleware/authCapture.js');
const { simpleValidateMerchant, validateMerchant } = require('../../middleware/intent.js');
const { validateRefund } = require('../../middleware/refund.js');
const merchantDetailsController = require('../merchantDetailList/controller.js');
const quicklink = require('../quickLink/controller.js');
const subscriptionController = require('../subscription/controller.js');

const router = Router();

// Middleware: merge HyperPay AES-GCM encryption headers into req.body so the
// acquirer client (index.js) can read them without touching the generic controller.
// HyperPay sends X-Initialization-Vector and X-Authentication-Tag as HTTP headers
// alongside the { encryptedBody: "..." } JSON body.
const injectHyperpayHeaders = (req, res, next) => {
	const webhookType = req.params.type || '';
	if (webhookType.toLowerCase().startsWith('hyperpay')) {
		const iv = req.headers['x-initialization-vector'];
		const authTag = req.headers['x-authentication-tag'];
		if (iv) req.body['x-initialization-vector'] = iv;
		if (authTag) req.body['x-authentication-tag'] = authTag;
	}
	next();
};

// HyperPay Copy & Pay – creates a HyperPay checkoutId for the Apple Pay widget.
// Called by wpwlOptions.createCheckout on the checkout page; HyperPay's widget
// then owns the Apple Pay session (no S2S token processing needed here).
router.post('/payment/apple-pay/checkout', paymentController.createHyperpayApplePayCheckout);

router.get('/capture/:orderId', paymentController.capturePayment);
router.all('/payment/response/:id', paymentController.handlePaymentResponse);

router.post('/payment/balance/session', simpleValidateMerchant, paymentController.getBalanceSession);
router.post('/payment/charge', validateCharge, paymentController.charge);
router.post('/payment/authcapture', validateAuthCapture, paymentController.authCapture);
router.all('/acquirer_webhook/:type', injectHyperpayHeaders, paymentController.acquirerWebHook);
router.post('/payment/process/hosted/page', paymentController.processHostedPage);
router.post('/payment/staging/:id', paymentController.testPaymentResponse);
router.post('/payment/submitstagingform', paymentController.submitStagingForm);
router.get('/process/payment_qr/:id', paymentController.SeamlessPaymentProcessQR);
router.get('/process/payment_s2s/:id', paymentController.SeamlessPaymentProcessS2S);
router.get('/payout_capture/:id', paymentController.capturePayoutOrder);
router.post('/payment/confirmation', paymentController.paymentNotificationConfirmation);
router.post('/bulksms/save', paymentController.readBulkMessages);
router.post('/payment/process/query', paymentController.processQuery);
router.get('/utr/link/pending/:id', quicklink.utrpending);
router.get('/payment/retry/:id', paymentController.paymentRetry);
router.get('/merchant/details', merchantDetailsController.merchantDetails);
router.post('/token/update', paymentController.updateRazorpayHeader);
router.get('/track/qr/qr.jpg', paymentController.razorpayImage);
router.get('/payment/upi_response/:id', paymentController.upiResponse);
router.post('/updatemerchantpassword', paymentController.updatePasswordMerchant);
router.get('/sessiontimeout/:id', paymentController.sessionExpired);
router.get('/show-acs-auth', paymentController.showACSauth);
router.get('/track/payment/:id', paymentController.payPageLoaderPixle);

// QR Code page route for MYO wallet payments
router.post('/o_qrcode', paymentController.renderQRCodePage);

router.post('/payment/3dsresponse/:id', paymentController.paymentResponse3DS);
router.get('/payment/3dsresponse/:id', paymentController.paymentResponse3DS);
router.post('/payment/retry/:id', paymentController.paymentRetry);
router.get('/merchant/details', paymentController.merchantDetails);
router.get('/process/payment/:id', paymentController.seamlessPaymentProcess);
router.get('/quick/link/view/:id', quicklink.viewquicklink);
router.post('/quick/link/submit/:id', quicklink.submitquicklink);
router.get('/quick/link/confirmation/:id', quicklink.confirmquicklink);

module.exports = router;
