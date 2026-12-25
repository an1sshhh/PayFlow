const { Router } = require('express');

const controller = require('./controller.js');
const config = require('../../config.js');

// Generic callbacks are available only to clients that support them.
const router = Router();

router.post('/gateways/:gatewayCode', controller.receiveGatewayCallback);
router.post('/gateways/:gatewayCode/:merchantId', controller.receiveMerchantGatewayCallback);

if (!config.isProd) {
	router.post('/sink/:behavior', controller.receiveSinkEvent);
}

module.exports = router;
