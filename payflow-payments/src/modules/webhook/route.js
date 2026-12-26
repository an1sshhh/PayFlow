const { Router } = require('express');

const webhookController = require('./controller');

const router = Router();

router.post('/call_qpaywebhook', webhookController.qpayWebhook);
router.post('/call/webhook/:name', webhookController.callWebhook);

module.exports = router;
