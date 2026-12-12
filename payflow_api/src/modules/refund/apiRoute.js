const { Router } = require('express');

const controller = require('./controller.js');
const { validateMerchant } = require('../../middleware/apiKeyAuth.js');

/**
 * Merchant server API of refunds (docs/CONTRACT.md 13.15), mounted at `/api/v1/refunds`.
 * Refunds are created through their payment: POST /api/v1/payments/:paymentId/refunds.
 */
const router = Router();
router.use(validateMerchant);

router.get('/', controller.listApiRefunds);
router.get('/:refundId', controller.getRefund);

module.exports = router;
