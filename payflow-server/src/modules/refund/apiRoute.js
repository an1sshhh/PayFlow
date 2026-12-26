const { Router } = require('express');

const controller = require('./controller.js');
const { validateMerchant } = require('../../middleware/apiKeyAuth.js');
const { merchantRateLimiter } = require('../../middleware/rateLimiter.js');
const { requireStatusCheckAllowed } = require('../../middleware/statusCheck.js');

/**
 * Merchant server API of refunds (docs/CONTRACT.md 13.15), mounted at `/api/v1/refunds`.
 * Refunds are created through their payment: POST /api/v1/payments/:paymentId/refunds.
 */
const router = Router();
router.use(validateMerchant, merchantRateLimiter);

router.get('/', requireStatusCheckAllowed, controller.listRefunds);
router.get('/:refundId', requireStatusCheckAllowed, controller.getRefund);

module.exports = router;
