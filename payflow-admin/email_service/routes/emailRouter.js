const express = require('express');
const router = express.Router();

// Import controllers from the new structure
const emailController = require('../controllers/email.controller');

// Email routes
router.post('/sendmail', emailController.sendEmailService);
router.post('/sendmailVerify', emailController.sendEmailVerification);
router.post('/sendmailOTPVerify', emailController.sendEmailOTPVerification);

module.exports = router;