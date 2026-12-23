const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { idempotency } = require('../../middleware/idempotency.js');
const { requireMerchantAccess, requireMerchantScope, requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');
const chargebackController = require('../chargeback/controller.js');
const refundController = require('../refund/controller.js');

/**
 * Panel API of payments (docs/CONTRACT.md 13.8), mounted at `/core/payments`.
 * JWT + role check; merchant users are always scoped to their own merchant.
 */
const router = Router();
router.use(authenticate, requireMerchantAccess('transactions'));

router.get('/', requireRole(RoleSets.ALL), controller.listPayments);
router.post('/', requireRole(RoleSets.ALL), requireMerchantScope, idempotency(), controller.createPayment);
router.get('/:paymentId', requireRole(RoleSets.ALL), controller.getPaymentDetail);
router.get('/:paymentId/attempts', requireRole(RoleSets.ALL), controller.listPaymentAttempts);
router.get('/:paymentId/events', requireRole(RoleSets.ALL), controller.listPaymentEvents);
router.get(
	'/:paymentId/refunds',
	requireRole(RoleSets.ALL),
	requireMerchantAccess('refunds'),
	refundController.listPaymentRefunds
);
router.post('/:paymentId/capture', requireRole(RoleSets.ALL), idempotency(), controller.capturePayment);
router.post('/:paymentId/cancel', requireRole(RoleSets.ALL), idempotency(), controller.cancelPayment);
router.post(
	'/:paymentId/refunds',
	requireRole(RoleSets.ALL),
	requireMerchantAccess('refunds'),
	idempotency(),
	refundController.createRefund
);
router.post('/:paymentId/sync', requireRole(RoleSets.ALL), controller.syncPayment);
router.post('/:paymentId/status', requireRole(RoleSets.STAFF), controller.changePaymentStatus);
router.get('/:paymentId/chargeback', requireRole(RoleSets.ALL), chargebackController.getPaymentChargeback);
router.post('/:paymentId/chargeback', requireRole(RoleSets.STAFF), chargebackController.createChargeback);
router.patch('/:paymentId/chargeback', requireRole(RoleSets.STAFF), chargebackController.resolveChargeback);

module.exports = router;
