const { Router } = require('express');

const controller = require('./controller.js');

/**
 * Hosted checkout pages (docs/CONTRACT.md 13.18), mounted at `/checkout`. No API key and no
 * session: every request carries the payment's short-lived signed token, and a completion only
 * counts after Razorpay's signature and a read-back from Razorpay agree.
 */
const router = Router();

router.get('/:paymentId', controller.showCheckout);
router.get('/:paymentId/result', controller.showResult);
router.post('/:paymentId/complete', controller.completeCheckout);
router.post('/:paymentId/cancel', controller.cancelCheckout);

module.exports = router;
