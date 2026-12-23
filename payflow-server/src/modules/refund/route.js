const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireMerchantAccess, requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Panel API of refunds (docs/CONTRACT.md 13.9), mounted at `/core/refunds`. Refunds are created
 * through their payment: POST /core/payments/:paymentId/refunds.
 */
const router = Router();
router.use(authenticate, requireMerchantAccess('refunds'));

router.get('/', requireRole(RoleSets.ALL), controller.listRefunds);
router.get('/:refundId', requireRole(RoleSets.ALL), controller.getRefundDetail);

module.exports = router;
