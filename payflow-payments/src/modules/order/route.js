const { Router } = require('express');

const {
	createIntent,
	createDirectIntent,
	statusCheck,
	generateHash,
	seamlessPayment,
	getOffers,
	validateOffers,
	testPage,
	saveCardToken,
	getToken,
	getRsaEncryption,
	getRsaDecryption,
	intentSaveCard,
	saveCardHtml,
	cardBlock,
	transactionStatus,
	walletsList,
	nbList,
	paymentMailConfirmation,
	processOrder,
	qpayWebhook,
	retryIntents,
	getCustomerCardList,
	getBinList,
	acquirerAuthANDcapture,
	verifyVPA,
	seamlessPaymentRender,
	refundPayment,
	refundOrderv1,
	refundOrderv12,
	refundOrderv11,
	refundStatus,
	saveCardSeamless,
	paymentResultPage,
	validateBin,
	newValidateBin,
	txnCancelledByUser,
	reconTxn,
	redemptionDetails,
	getVacCardDetails,
	getBalanceSession,
} = require('./controller.js');
const { validateCardTokenMonitoring } = require('../../middleware/cardTokenMonitoring.js');
const { validateCheckStatus } = require('../../middleware/checkStatus.js');
const {
	bypassIpWhitelist,
	validateIntent,
	validateMerchant,
	simpleValidateMerchant,
	offerCheck,
	validateProcessOrder,
	validateReconTxn,
	validateMerchantHash,
} = require('../../middleware/intent.js');
const { validateMerchantLimits } = require('../../middleware/merchantLimit.js');
const { validateRefund, validateRefundV1, validateRefundStatus } = require('../../middleware/refund.js');
const { checkRefundAccess } = require('../../middleware/refundAccess.js');
const paynowAdobe = require('../adobe/indigo_pg.adobe.js');
const couponController = require('../coupons/controller.js');
const { balanceInquiry, pointsRedeem, cancelRedemption, generateToken } = require('../NiWrapper/controller.js');
const { validateJwtToken } = require('../NiWrapper/middleware.js');
const otpverifyController = require('../payment/otpverify/controller.js');
const subscriptionController = require('../subscription/controller.js');

const router = Router();

router.post(
	'/payment/intents',
	validateMerchant,
	validateIntent,
	validateMerchantHash,
	validateMerchantLimits,
	validateCardTokenMonitoring,
	createIntent
);
router.post(
	'/payment/intents/direct',
	validateMerchant,
	validateIntent,
	validateMerchantHash,
	validateMerchantLimits,
	createDirectIntent
);
router.post('/payment/generate-hash', generateHash);
router.post('/intent/check/status', validateCheckStatus, simpleValidateMerchant, statusCheck);
router.post('/payment/seamless/:orderId', seamlessPayment);
router.post('/payment/offers', offerCheck, getOffers);
router.post('/payment/validateOffers', offerCheck, validateOffers);
router.post('/transaction/status', transactionStatus);
router.get('/payment/methods/wallets/list', validateMerchant, walletsList);
router.get('/payment/methods/nb/list', validateMerchant, nbList);
router.post('/imap/check-status/:id', paymentMailConfirmation);
router.post('/payment/capture', validateProcessOrder, simpleValidateMerchant, processOrder);
router.post('/coupon/getcoupons', couponController.getCoupon);
router.get('/test/page', testPage);
router.post('/OtpVerify', otpverifyController.VerifyOtp);
router.post('/call_qpaywebhook', qpayWebhook);
router.get('/payment/retry_intent/:id', retryIntents);
router.post('/payment/getcard', validateMerchant, getCustomerCardList);
router.post('/payment/binlist', getBinList);
router.post('/payment/validate-bin', validateBin); //ENBD Bin
router.post('/payment/new-validate-bin', newValidateBin); //HyperPay Bin
router.post('/payment/authcapture', acquirerAuthANDcapture);
router.post('/payment/upi/verifyvpa', verifyVPA);
router.get('/payment/seamless-render/:id', seamlessPaymentRender);

// adobe routes
router.post('/adobe/payNowAdobe', paynowAdobe.payNowAdobe);
router.post('/adobe/page_load', paynowAdobe.page_load);

router.post('/saveCardToken', validateMerchant, saveCardToken);
router.post('/getCardToken', validateMerchant, getToken);
router.post('/getRsaEncryption', validateMerchant, getRsaEncryption);
router.post('/getRsaDecryption', validateMerchant, getRsaDecryption);

router.post('/intent/saveCard', validateMerchant, intentSaveCard);
router.get('/saveCard/html', saveCardHtml);
router.post('/cardBlock', validateMerchant, cardBlock);

// Subscription routes
router.post('/createPlan', validateMerchant, subscriptionController.createPlan);
router.post('/fetchPlan', validateMerchant, subscriptionController.fetchPlan);
router.post('/createSubscription', validateMerchant, subscriptionController.createSubscription);
router.post('/cancelSubscription', validateMerchant, subscriptionController.cancelSubscription);
router.post('/updateSubscription', validateMerchant, subscriptionController.updateSubscription);
router.post('/fetchSubscription', validateMerchant, subscriptionController.fetchSubscription);
router.post('/pauseSubscription', validateMerchant, subscriptionController.pauseSubscription);
router.post('/resumeSubscription', validateMerchant, subscriptionController.resumeSubscription);
router.post('/subscriptionInvoice', validateMerchant, subscriptionController.subscriptionInvoice);
router.post('/fetchPendingUpdate', validateMerchant, subscriptionController.fetchPendingUpdate);
router.post('/cancelUpdate', validateMerchant, subscriptionController.cancelUpdate);
router.post('/deleteOffer', validateMerchant, subscriptionController.deleteOffer);
router.post('/createAddOn', validateMerchant, subscriptionController.createAddOn);
router.post('/fetchAddOn', validateMerchant, subscriptionController.fetchAddOn);
router.post('/deleteAddOn', validateMerchant, subscriptionController.deleteAddOn);

router.post('/payment/refund', validateRefund, validateMerchant, checkRefundAccess, refundPayment); // payflow
router.post('/payment/refundv1.0', validateRefundV1, validateMerchant, checkRefundAccess, refundOrderv1); //indigo
router.post('/payment/refundv12', validateRefund, validateMerchant, checkRefundAccess, refundOrderv12); // no use as of now
router.post('/payment/v1.1/refund', validateRefund, validateMerchant, checkRefundAccess, refundPayment); // SBIC
router.post('/payment/refundStatus', validateRefundStatus, validateMerchant, checkRefundAccess, refundStatus); // payflow

// XLS Rewards API routes
router.post('/ENBD/oauth/token', generateToken);
router.post('/ENBD/balance-inquiry/:txnId', bypassIpWhitelist, validateMerchant, balanceInquiry);
router.post('/ENBD/points-redeem', validateMerchant, pointsRedeem);
router.post('/ENBD/cancel-redeem', validateMerchant, cancelRedemption);

// Cancel by user
router.post('/payment/cancel/byuser/:txnId', bypassIpWhitelist, validateMerchant, txnCancelledByUser);

router.get('/payment/result', paymentResultPage);

router.post('/v1/recon_txn', validateReconTxn, validateMerchant, reconTxn);
router.post('/redemption-details', validateMerchant, redemptionDetails);

// Juspay VAC – Get Card Details
router.post('/vac/card/get', getVacCardDetails);
router.get('/payment/balance_session', simpleValidateMerchant, getBalanceSession);

module.exports = router;
