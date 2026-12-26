const express = require('express');
const router = express.Router();

// Import controllers from the new structure
const emailController = require('../controllers/email.controller');
const instantReportController = require('../controllers/instant_report.controller');
const schedulerController = require('../controllers/scheduler.controller');

// Email routes
router.post('/sendmail', emailController.sendEmailService);
router.post('/sendmailVerify', emailController.sendEmailVerification);
router.post('/sendmailOTPVerify', emailController.sendEmailOTPVerification);

// Report routes
router.post('/instant-report-combined', instantReportController.sendInstantReportCombined);

// Scheduler routes
router.post('/trigger-scheduler', schedulerController.triggerScheduler);

module.exports = router;