const { Router } = require('express');

const controller = require('./controller.js');

/**
 * Hosted checkout pages (docs/CONTRACT.md 13.18), mounted at `/checkout`. No API key and no
 * session: every request carries the payment's short-lived signed token, and a completion only
 * counts after the acquirer's own proof and a read-back from the acquirer agree.
 */
const router = Router();

router.get('/:paymentId', controller.showCheckout);
router.get('/:paymentId/result', controller.showResult);
router.get('/:paymentId/return', controller.returnFromAcquirer);
router.post('/:paymentId/return', controller.returnFromAcquirer);
router.post('/:paymentId/complete', controller.completeCheckout);
router.post('/:paymentId/cancel', controller.cancelCheckout);

module.exports = router;
