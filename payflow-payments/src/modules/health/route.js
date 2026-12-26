const express = require('express');

const { healthCheck, readinessCheck, livenessCheck } = require('./controller.js');

const router = express.Router();

router.get('/', healthCheck);

router.get('/live', livenessCheck);
router.get('/ready', readinessCheck);

router.get('/status', healthCheck);

module.exports = router;
