const express = require('express');
const router = express.Router();

const binConfigController = require('../controllers/bin_config.controller');
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');

// List BIN config rules from merchant.monitoring.restrictbinrange (same source as velocity)
router.post('/list-monitoring', verifyToken, resEncrypt, reqDecrypt, binConfigController.listFromMonitoring);

// List BIN config rules (paginated, filtered, sorted)
router.post('/list', verifyToken, resEncrypt, reqDecrypt, binConfigController.list);

// Create a new BIN config rule
router.post('/create', verifyToken, resEncrypt, reqDecrypt, binConfigController.create);

// Bulk create BIN config rules from CSV
router.post('/bulk-create', verifyToken, resEncrypt, reqDecrypt, binConfigController.bulkCreate);

// Update an existing BIN config rule
router.put('/:id', verifyToken, resEncrypt, reqDecrypt, binConfigController.update);

// Delete a BIN config rule
router.delete('/:id', verifyToken, resEncrypt, reqDecrypt, binConfigController.remove);

// Get merchant list for dropdown
router.get('/merchants', verifyToken, resEncrypt, reqDecrypt, binConfigController.getMerchants);

module.exports = router;
