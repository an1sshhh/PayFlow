const { Router } = require('express');

const clickEventController = require('./controller');

const router = Router();

router.post('/clickevent', clickEventController.callClickEvent);

module.exports = router;
