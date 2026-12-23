const express = require('express');

const { healthCheck, readinessCheck, livenessCheck } = require('./controller.js');

const router = express.Router();

router.get('/', healthCheck);
router.get('/status', healthCheck);
router.get('/live', livenessCheck);
router.get('/ready', readinessCheck);

module.exports = router;
