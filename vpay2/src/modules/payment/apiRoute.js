const { Router } = require('express');

const controller = require('./controller.js');
const { validateMerchant } = require('../../middleware/apiKeyAuth.js');
const { idempotency } = require('../../middleware/idempotency.js');
const { requireStatusCheckAllowed } = require('../../middleware/statusCheck.js');
const refundController = require('../refund/controller.js');

/**
 * Merchant server API of payments (docs/CONTRACT.md 13.15), mounted at `/api/v1/payments`.
 * API key auth: everything is scoped to the key's merchant (req.merchantId). Every POST accepts
 * an Idempotency-Key. The GETs are refused when the merchant turned the status check API off
 * (requireStatusCheckAllowed).
 */
const router = Router();
router.use(validateMerchant);

router.post('/', idempotency(), controller.createPayment);
router.get('/', requireStatusCheckAllowed, controller.listApiPayments);
router.get('/:paymentId', requireStatusCheckAllowed, controller.getPayment);
router.post('/:paymentId/capture', idempotency(), controller.capturePayment);
router.post('/:paymentId/cancel', idempotency(), controller.cancelPayment);
router.post('/:paymentId/refunds', idempotency(), refundController.createRefund);
router.get('/:paymentId/refunds', requireStatusCheckAllowed, refundController.listPaymentRefunds);

module.exports = router;
