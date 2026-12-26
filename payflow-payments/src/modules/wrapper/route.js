const { Router } = require('express');

const wrapperController = require('./controller');

const router = Router();

router.post('/payment/processgrezpay', wrapperController.callWrapperIntent);
router.get('/payment/statuscheckwrapper', wrapperController.grezpayStatusCheck);

module.exports = router;
