const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { idempotency } = require('../../middleware/idempotency.js');
const { requireMerchantScope, requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');
const refundController = require('../refund/controller.js');

/**
 * Panel API of payments (docs/CONTRACT.md 13.8), mounted at `/core/payments`.
 * JWT + role check; owner / developer / analyst are always scoped to their own merchant.
 */
const router = Router();
router.use(authenticate);

router.get('/', requireRole(RoleSets.ALL), controller.listPayments);
router.post('/', requireRole(RoleSets.WRITE), requireMerchantScope, idempotency(), controller.createPayment);
router.get('/:paymentId', requireRole(RoleSets.ALL), controller.getPaymentDetail);
router.get('/:paymentId/attempts', requireRole(RoleSets.ALL), controller.listPaymentAttempts);
router.get('/:paymentId/events', requireRole(RoleSets.ALL), controller.listPaymentEvents);
router.get('/:paymentId/refunds', requireRole(RoleSets.ALL), refundController.listPaymentRefunds);
router.post('/:paymentId/capture', requireRole(RoleSets.WRITE), idempotency(), controller.capturePayment);
router.post('/:paymentId/cancel', requireRole(RoleSets.WRITE), idempotency(), controller.cancelPayment);
router.post('/:paymentId/refunds', requireRole(RoleSets.WRITE), idempotency(), refundController.createRefund);
router.post('/:paymentId/sync', requireRole(RoleSets.WRITE), controller.syncPayment);

module.exports = router;
