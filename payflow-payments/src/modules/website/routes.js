const { Router } = require('express');

const ctrl = require('./controller');
const {
	docsLoginRateLimiter,
	logout,
	requireDocsAuth,
	sendCode,
	showLogin,
	verifyCode,
} = require('../../middleware/docsAuth.js');

const router = Router();

// Public pages
router.get('/', ctrl.home);
router.get('/about', ctrl.about);
router.get('/privacy-policy', ctrl.privacyPolicy);
router.get('/terms-of-use', ctrl.termsOfUse);
router.get('/services', ctrl.services);
router.get('/features', ctrl.features);
router.get('/contact', ctrl.contact);

router.get('/payflow-payment-gateway', ctrl.payflowPg);
router.get('/checkout-apis', ctrl.checkoutApis);
router.get('/hosted-checkout-page', ctrl.hostedCheckoutPage);
router.get('/payment-link', ctrl.paymentLink);
router.get('/support', ctrl.support);
router.get('/payflow-one', ctrl.payflowOne);

// Docs — email-code sign-in for @payflow.local, see middleware/docsAuth.js
router.use('/docs', ctrl.loadDocsSite);
router.get('/docs/login', showLogin);
router.post('/docs/login/send', docsLoginRateLimiter, sendCode);
router.post('/docs/login/verify', docsLoginRateLimiter, verifyCode);
router.post('/docs/logout', logout);
router.use('/docs', requireDocsAuth);

router.get('/docs', ctrl.docsIndex);
router.get('/docs/intent', ctrl.docsIntent);
router.get('/docs/direct_intent', ctrl.docsDirectIntent);
router.get('/docs/payout', ctrl.docsPayout);
router.get('/docs/payment_method_wise_integration', ctrl.docsPMWise);
router.get('/docs/payment_method_wise_integration_new', (req, res) =>
	res.redirect(301, '/docs/payment_method_wise_integration')
);
router.get('/docs/webhook', ctrl.docsWebhook);
router.get('/docs/status_check', ctrl.docsStatusCheck);
router.get('/docs/response_codes', ctrl.docsResponseCodes);
router.get('/docs/payment_methods', ctrl.docsPaymentMethods);
router.get('/docs/refund', ctrl.docsRefund);
router.get('/docs/capture', ctrl.docsCapture);
router.get('/docs/tokenization', ctrl.docsTokenization);
router.get('/docs/custom_report', ctrl.docsCustomReport);
router.get('/docs/custom_refund_report', ctrl.docsCustomRefundReport);
router.use('/docs', ctrl.docsNotFound);

module.exports = router;
