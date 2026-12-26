const express = require('express');
const router = express.Router();
const emailConfigController = require('../controllers/emailConfigController');
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');

// All routes require authentication
router.use(verifyToken);

// Save email alert configuration
router.post('/save', resEncrypt, reqDecrypt, emailConfigController.saveEmailAlert);

// Get all email alert configurations
router.get('/list', resEncrypt, reqDecrypt, emailConfigController.getEmailAlerts);

// Filter email alert configurations by merchant_id or email_id
router.post('/filter', resEncrypt, reqDecrypt, emailConfigController.filterEmailAlerts);

// Update email alert configuration by _id (POST for update)
router.post('/update/:id', resEncrypt, reqDecrypt, emailConfigController.updateEmailAlert);

// Delete email alert configuration by _id
router.delete('/delete/:id', resEncrypt, reqDecrypt, emailConfigController.deleteEmailAlert);

module.exports = router;
