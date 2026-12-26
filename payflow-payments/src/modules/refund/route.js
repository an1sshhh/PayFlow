const { Router } = require('express');

const refundController = require('./controller');

const router = Router();
router.post('/refund/transaction', refundController.raiseRefund);

module.exports = router;
