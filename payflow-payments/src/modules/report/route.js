const { Router } = require('express');

const { customReport, customRefundReport } = require('./controller.js');
const { simpleValidateMerchant } = require('../../middleware/intent.js');

const router = Router();

router.post('/custom_report', simpleValidateMerchant, customReport);
router.post('/custom_refund_report', simpleValidateMerchant, customRefundReport);

module.exports = router;
