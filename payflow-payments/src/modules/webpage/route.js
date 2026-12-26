const express = require('express');

const WebPageController = require('./controller.js');

const router = express.Router();

router.get('/', WebPageController.GetWebPage);

module.exports = router;
