const express = require('express');
const TestController = require('./controller.js');

const router = express.Router();

router.get('/', TestController.GetTest);

module.exports = router;
