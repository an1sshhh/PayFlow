const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');
const controller = require('../controllers/merchant_transaction_limit.controller');

// Standard middleware chain: auth → encrypt response → decrypt request → handler

router.post('/list', verifyToken, resEncrypt, reqDecrypt, controller.list);
router.get('/byid/:id', verifyToken, resEncrypt, reqDecrypt, controller.getById);
router.get('/by-merchant/:merchantId', verifyToken, resEncrypt, reqDecrypt, controller.getByMerchantId);

router.post('/create', verifyToken, resEncrypt, reqDecrypt, controller.create);

router.put('/update/:id', verifyToken, resEncrypt, reqDecrypt, controller.update);
router.put('/update-by-merchant/:merchantId', verifyToken, resEncrypt, reqDecrypt, controller.updateByMerchantId);

router.delete('/delete/:id', verifyToken, resEncrypt, reqDecrypt, controller.delete);

// Velocity Mapping endpoints
router.get('/velocity-mapping/:merchantId', verifyToken, resEncrypt, reqDecrypt, controller.getVelocityMapping);
router.put('/velocity-mapping/:merchantId', verifyToken, resEncrypt, reqDecrypt, controller.updateVelocityMapping);

// Per-Transaction Limits endpoints
router.get('/per-transaction-limits/:merchantId', verifyToken, resEncrypt, reqDecrypt, controller.getPerTransactionLimits);
router.put('/per-transaction-limits/:merchantId', verifyToken, resEncrypt, reqDecrypt, controller.updatePerTransactionLimits);

module.exports = router;
