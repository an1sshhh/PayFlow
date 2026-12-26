const express = require('express');
const router = express.Router();

const controller = require('../controllers/merchant_card_scheme_config.controller');
const verifyToken = require('../middleware/auth');
const verifyInternalToken = require('../middleware/verifyInternalToken');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');

// HPP endpoint — uses verifyInternalToken (called by HPP server, not admin users)
// Must be before /:merchantId to avoid being caught by the param route
router.get('/hpp/:merchantId', verifyInternalToken, controller.getHppConfig);

// Create or update merchant card scheme config
router.post('/upsert', verifyToken, resEncrypt, reqDecrypt, controller.upsert);

// Toggle enabled/disabled for a merchant's config
router.put('/toggle/:merchantId', verifyToken, resEncrypt, reqDecrypt, controller.toggle);

// Get card scheme config for a merchant (generic param route — must be last)
router.get('/:merchantId', verifyToken, resEncrypt, reqDecrypt, controller.getByMerchant);

module.exports = router;
