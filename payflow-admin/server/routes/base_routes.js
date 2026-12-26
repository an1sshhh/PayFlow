let express = require('express');
let router = express.Router();

const baseController = require("../controllers/base.controller")
const siteController = require("../controllers/site_config");
const commonController = require("../controllers/common_controller");
const smtpController = require("../controllers/smtp_config");
const verifyToken = require("../middleware/auth")
const verifyInternalToken = require("../middleware/verifyInternalToken")
const { resEncrypt, reqDecrypt } = require("../middleware/crypt");
const genericReadGuard = require("../middleware/genericReadGuard");
const { modelWriteGuard, rejectDangerousFilters } = genericReadGuard;
const { requireAccess } = require("../middleware/roleAccessCheck");
const payloadController = require("../controllers/payout_ledger")
const activityLogController = require("../controllers/activity_log_controller");
const { sensitiveOperationsRateLimiter } = require("../middleware/rateLimiter");
const { loginIpRateLimiter, loginEmailRateLimiter } = require("../middleware/loginRateLimiter");
console.log("base route controller loaded");

// Model-aware access gate for the shared /filter endpoint. The admin audit
// trail (adminLogs) is far more sensitive than a typical list, so it must only
// be readable by roles granted "Activity Logs" access — every other model falls
// through unchanged. Placed after reqDecrypt so req.body.model is available.
const activityLogsAccess = requireAccess('Activity Logs');
function guardLogFilter(req, res, next) {
    if (req.body && baseController.isImmutableLogModel(req.body.model)) {
        return activityLogsAccess(req, res, next);
    }
    return next();
}


router.get('/acqinfo', verifyToken, resEncrypt, reqDecrypt, baseController.getAcqInfo);
router.get('/get/:model', verifyToken, resEncrypt, reqDecrypt, genericReadGuard, baseController.list);
router.post('/create', verifyToken, resEncrypt, reqDecrypt, baseController.create);
router.post('/delete', verifyToken, resEncrypt, reqDecrypt, baseController.delete);
router.post('/create1', verifyToken, resEncrypt, reqDecrypt, baseController.create1);

router.post('/createProration/:model', verifyToken, resEncrypt, reqDecrypt, modelWriteGuard, baseController.createProration);

router.post('/createScheduler', verifyToken, resEncrypt, reqDecrypt, modelWriteGuard, baseController.createScheduler)
router.post('/create/:model', verifyToken, resEncrypt, reqDecrypt, baseController.createFormData);
router.post('/list', verifyToken, resEncrypt, reqDecrypt, rejectDangerousFilters, genericReadGuard, baseController.list);
router.post('/find/data/byid', verifyToken, resEncrypt, reqDecrypt, genericReadGuard, baseController.findById);
router.put('/update/:model/:id', verifyToken, resEncrypt, reqDecrypt, baseController.updateById);
router.post('/filter', verifyToken, resEncrypt, reqDecrypt, rejectDangerousFilters, genericReadGuard, guardLogFilter, baseController.filter);

// Page-view beacon — one "View" audit entry per admin-page navigation.
router.post('/activity/view', verifyToken, resEncrypt, reqDecrypt, activityLogController.logPageView);
// Export beacon — client-side CSV exports report here so the audit trail records them
// (see activityLogController.logExport; excluded from activityAudit to avoid double entries).
router.post('/activity/export', verifyToken, resEncrypt, reqDecrypt, activityLogController.logExport);
router.post('/filter/statistics', verifyToken, resEncrypt, reqDecrypt, baseController.transactionsCount);
router.post('/filter/status/count/statistics', verifyToken, resEncrypt, reqDecrypt, baseController.transactionsStatusCount);
router.post('/filter/terminal/options', verifyToken, resEncrypt, reqDecrypt, baseController.terminalOptions);
router.post('/filter/acquirer/names', verifyToken, resEncrypt, reqDecrypt, baseController.orderAcquirerNames);
router.get('/filter/count/statistics', verifyToken, resEncrypt, reqDecrypt, baseController.capturedTransactionsCount);
router.get('/filter/payout/count/statistics', verifyToken, resEncrypt, reqDecrypt, baseController.payoutTransactionsCount);
router.get('/filter/merchant/monthly/statistics', verifyToken, resEncrypt, reqDecrypt, baseController.merchantMonthlyStatistics);
router.post('/dashboard/summary', verifyToken, resEncrypt, reqDecrypt, baseController.getDashboardSummary);
router.post('/dashboard/filter-options', verifyToken, resEncrypt, reqDecrypt, baseController.getDashboardFilterOptions);
router.post('/uploadfile', verifyToken, resEncrypt, reqDecrypt, baseController.upoadfile);
router.post('/upload', verifyToken, resEncrypt, reqDecrypt, commonController.upload);
router.post('/site/config', verifyToken, resEncrypt, reqDecrypt, siteController.save_config);
router.get('/site/config/info', verifyToken, siteController.get_config);
router.get('/site/image/logo', siteController.readLogoimage);
router.get('/site/image/fevicon.png', siteController.readFeviconimage);
router.get('/masters/counties', verifyToken, resEncrypt, reqDecrypt, baseController.getAllCounties);
router.get('/masters/status-codes', verifyToken, resEncrypt, reqDecrypt, baseController.getStatusCodes);
router.post('/upload', verifyToken, resEncrypt, reqDecrypt, commonController.upload);
router.post('/get/info', verifyToken, genericReadGuard, baseController.getOne);
router.get('/getpro/info/:model', verifyToken, baseController.getProOne);
router.get('/get/image/preview/:model/:name/:id', verifyToken, baseController.readimageFromDB);
router.get('/get/file/:name', verifyToken, baseController.showFile);
router.get('/get/pdfreport/:name', verifyToken, baseController.pdfReport);
router.get('/reports', verifyToken, resEncrypt, reqDecrypt, baseController.generateReports);
router.post('/reports/list', verifyToken, resEncrypt, reqDecrypt, baseController.getReports);
router.post('/recon-mrt-transactions/list', verifyToken, resEncrypt, reqDecrypt, baseController.getReconMrtTransactions);
router.get('/recon-mrt-transactions/export', verifyToken, baseController.exportReconMrtTransactions);
router.get('/order-transaction-report/export', verifyToken, baseController.exportOrderTransactionReport);

// Order Transaction Report (VP-2766) — async queue + download
router.get('/order-transaction-report/generate', verifyToken, resEncrypt, reqDecrypt, baseController.generateOrderTransactionReport);
router.post('/order-transaction-report/list', verifyToken, resEncrypt, reqDecrypt, baseController.getOrderTransactionReports);
router.get('/order-transaction-report/download/:name', verifyToken, baseController.downloadOrderTransactionReport);
router.post('/recon-txn-logs/list', verifyToken, resEncrypt, reqDecrypt, baseController.getReconTxnLogs);
router.get('/recon-txn-logs/export', verifyToken, baseController.exportReconTxnLogs);
router.post('/recon-txn-compare/list', verifyToken, resEncrypt, reqDecrypt, baseController.getReconTxnCompare);
router.get('/recon-txn-compare/export', verifyToken, baseController.exportReconTxnCompare);
// The PDF export is generated client-side (jsPDF), so it makes no server
// request and would otherwise be invisible to the audit trail. This no-op
// beacon is fired by the frontend after the PDF is saved so activityAudit
// can record it as an "Export" (path contains /export), like the CSV one.
router.post('/recon-txn-compare/export-log', verifyToken, resEncrypt, reqDecrypt, baseController.logReconCompareExport);
router.post("/transactionUpdate", verifyToken,  resEncrypt, reqDecrypt, modelWriteGuard, baseController.transactionUpdate)
router.post('/createDocument/:model', verifyToken, resEncrypt, reqDecrypt, modelWriteGuard, baseController.createDocument);
router.get('/settlement/generate', verifyToken,  resEncrypt, reqDecrypt, baseController.generateSettlement);
router.post('/settlement/group', verifyToken, resEncrypt, reqDecrypt, baseController.getGroupSettlement);
router.get('/settlement/generate/report/:id', verifyToken, baseController.getGroupSettlement);
router.post('/settlement', verifyToken, resEncrypt, reqDecrypt, baseController.getSettlement);
router.post('/settlement/:id/settle', verifyToken,  resEncrypt, reqDecrypt, baseController.updateSettlement);
router.post('/smtp/config', verifyToken, resEncrypt, reqDecrypt, smtpController.save_config);
router.post('/transaction/status/update', verifyToken,  resEncrypt, reqDecrypt, baseController.updateSatus);
router.post('/transaction/status/utr_update', verifyToken,  resEncrypt, reqDecrypt, baseController.updateUTRSatus);
router.post('/transaction/status/resendWebhook', verifyToken,  resEncrypt, reqDecrypt, baseController.resendWebhook);
router.post('/transaction/status/payoutupdate', verifyToken,  resEncrypt, reqDecrypt, baseController.updatePayoutSatus);
router.post('/transaction/status/reversalUpdate', verifyToken, resEncrypt, reqDecrypt, baseController.updatePayoutReversalStatus);


router.post('/instant-report-combined', verifyToken, resEncrypt, reqDecrypt, baseController.sendInstantEmailReport);



router.get('/payouts_ledger/byid', verifyToken, resEncrypt, reqDecrypt, payloadController.load_money_config);
router.get('/payouts_ledger/byid/:id', verifyToken, resEncrypt, reqDecrypt, payloadController.load_money_config);
router.get('/load_moneys/byid/:id', verifyToken, resEncrypt, reqDecrypt, payloadController.load_money_config);
router.post('/payouts_ledger/create', verifyToken, resEncrypt, reqDecrypt, modelWriteGuard, payloadController.create);
router.post('/payouts_contacts/create', verifyToken, resEncrypt, reqDecrypt, modelWriteGuard, payloadController.create);
router.get('/payouts_contacts/byid', verifyToken, resEncrypt, reqDecrypt, payloadController.payout_contact_config);
router.get('/payouts_contacts/byid/:id', verifyToken, resEncrypt, reqDecrypt, payloadController.payout_contact_config);
router.get('/payment_ledger/byid', verifyToken, resEncrypt, reqDecrypt, payloadController.get_payment_ledger);
router.get('/payment_ledger/byid/:id', verifyToken, resEncrypt, reqDecrypt, payloadController.get_payment_ledger);
router.get('/ip_whitelist/byid', verifyToken, resEncrypt, reqDecrypt, payloadController.ip_whitelisting);
router.get('/ip_whitelist/byid/:id', verifyToken, resEncrypt, reqDecrypt, payloadController.ip_whitelisting);

router.get('/self_ledger/byid', verifyToken, resEncrypt, reqDecrypt, payloadController.load_self_ledger);
router.get('/self_ledger/byid/:id', verifyToken, resEncrypt, reqDecrypt, payloadController.load_self_ledger);
router.get("/payment_ledger/getAdminBalance/:id", verifyToken, resEncrypt, reqDecrypt, payloadController.getAdminBalance);

router.post("/payout", verifyToken, resEncrypt, reqDecrypt, baseController.bulk_payout_save);
router.get("/bulk-payout/file/:id", verifyToken, baseController.bulk_payout_file);
router.get("/bulk-payout/sample-file", verifyToken, baseController.bulk_payout_sample_file);
router.get("/reconcilation/sample-file", verifyToken, baseController.reconcilation_samplefile);
router.post("/recon", verifyToken, resEncrypt, reqDecrypt, baseController.recon_save);
router.post("/getrecon", verifyToken, resEncrypt, reqDecrypt, baseController.getRecondata);
router.post("/getreconById", verifyToken, resEncrypt, reqDecrypt, baseController.getRecondataById);
router.get("/recon/generate/:id", verifyToken, baseController.generateReconCSV);
router.post("/checkotp", sensitiveOperationsRateLimiter, resEncrypt, reqDecrypt, baseController.checkOtp);
// Per-IP limit before decrypt, per-email limit after (see middleware/loginRateLimiter.js).
router.post("/sendOTPVerify", loginIpRateLimiter, reqDecrypt, loginEmailRateLimiter, baseController.sendmailOTPVerify);



router.get("/payment-ledger/balance", verifyToken, resEncrypt, reqDecrypt, baseController.payoutMerchantBalance);
router.get('/payout_reports', verifyToken, resEncrypt, reqDecrypt, baseController.generatePayoutReports);
router.get('/payout_reports/list', verifyToken, resEncrypt, reqDecrypt, baseController.getPayoutReports);

router.get('/settlement/generate_new', verifyToken, resEncrypt, reqDecrypt, baseController.generateSettlement);
router.get('/settlement/search', verifyToken, resEncrypt, reqDecrypt, baseController.getSearchSettlement);
router.post('/settlement/save', verifyToken, resEncrypt, reqDecrypt, baseController.saveSearchSettlement);

router.post('/uploadmultiplerule/:model', verifyToken, resEncrypt, reqDecrypt, modelWriteGuard, commonController.uploadmultiplerule);
router.post('/profitandloss', verifyToken, resEncrypt, reqDecrypt, baseController.generateProfitandLoss);
router.post('/getMerchantSummary', verifyToken, resEncrypt, reqDecrypt, baseController.getMerchantMrtSummary);
router.post('/getAcquirerSummary', verifyToken, resEncrypt, reqDecrypt, baseController.getAcquirerMrtSummary);

router.get('/pandlreports', verifyToken, baseController.generatepandlReports);
router.get('/paymentLedgerreports', verifyToken, baseController.paymentLedgerReports);

router.get('/webanalysisreport', verifyToken, baseController.webanalysisReports);






router.get('/profitandloss', verifyToken, resEncrypt, reqDecrypt, baseController.generateProfitandLoss);
router.post("/payout/revert/:id", verifyToken, resEncrypt, reqDecrypt, baseController.revertPayout);
router.post("/chargebackUpdate", verifyToken, resEncrypt, reqDecrypt, modelWriteGuard, baseController.transChargebackUpdate)
router.post('/createworkflow', verifyToken, resEncrypt, reqDecrypt, modelWriteGuard, baseController.createWorkflow);
router.post('/uniqueInsert', verifyToken, resEncrypt, reqDecrypt, modelWriteGuard, baseController.uniqueInsert);
router.post('/subscriptionReports', verifyToken, resEncrypt, reqDecrypt, baseController.generateSubscriptionReports);
router.post('/subscriptionReports/list', verifyToken, resEncrypt, reqDecrypt, baseController.getSubscriptionReports);
router.get('/get/subFile/:name', verifyToken, baseController.showSubscriptionFile);

router.post('/transactions/export-excel', verifyToken, reqDecrypt, baseController.exportTransactionsExcel);

router.post('/email-scheduler-config', verifyToken, resEncrypt, reqDecrypt, baseController.createEmailSchedulerConfig);
router.get('/email-scheduler-config', verifyToken, resEncrypt, reqDecrypt, baseController.getAllEmailSchedulerConfigs);
router.get('/email-scheduler-config/:id', verifyToken, resEncrypt, reqDecrypt, baseController.getEmailSchedulerConfigById);
router.delete('/email-scheduler-config/:id', verifyToken, resEncrypt, reqDecrypt, baseController.deleteEmailSchedulerConfig);

// Daily email logs endpoint
router.get('/email-logs/daily/:merchantName', verifyToken, resEncrypt, reqDecrypt, baseController.getDailyEmailLogs);

// Weekly email logs endpoint
router.get('/email-logs/weekly/:merchantName', verifyToken, resEncrypt, reqDecrypt, baseController.getWeeklyEmailLogs);

// Monthly email logs endpoint
router.get('/email-logs/monthly/:merchantName', verifyToken, resEncrypt, reqDecrypt, baseController.getMonthlyEmailLogs);
router.get('/email-logs', verifyToken, resEncrypt, reqDecrypt, baseController.getAllEmailLogs);
router.get('/email-logs/instant/:merchantName', verifyToken, resEncrypt, reqDecrypt, baseController.getInstantEmailLogsByMerchant);
router.post('/instant-report-combined', verifyToken, resEncrypt, reqDecrypt, baseController.sendInstantEmailReport);

router.get('/cardtokenreport', verifyToken, baseController.cardTokenData);
router.get('/getCardTokenLogs', verifyToken, baseController.getCardTokenLogs);
router.get('/getMstCardTokenLogs', verifyToken, baseController.getMstCardTokenLogs);
router.post("/resendOtpCount", sensitiveOperationsRateLimiter, resEncrypt, reqDecrypt, baseController.checkResendCount);
router.get('/timezones', verifyToken, resEncrypt, reqDecrypt, baseController.getTimezoneList);

//create route to run migration script
// /migration-script removed: it ran a DB migration on an unauthenticated GET.
// Run migrations from a deploy/ops script instead.

router.get('/get/countries/data', verifyToken, reqDecrypt, baseController.get_Contries);
router.post("/get/states/:data", verifyToken, baseController.get_States);
router.post("/get/cities/data", verifyToken, reqDecrypt, baseController.get_City);

router.post('/usercreate', verifyToken, resEncrypt, reqDecrypt, baseController.usercreate);
router.post('/merchant-user/delete', verifyToken, resEncrypt, reqDecrypt, baseController.deleteMerchantUser);
router.post('/merchant-user/restore', verifyToken, resEncrypt, reqDecrypt, baseController.restoreMerchantUser);
router.post('/admin-user/delete', verifyToken, resEncrypt, reqDecrypt, baseController.deleteAdminUser);
router.post('/admin-user/restore', verifyToken, resEncrypt, reqDecrypt, baseController.restoreAdminUser);
router.get('/acquirerDowntimeStatus', verifyToken, resEncrypt, reqDecrypt, baseController.getAcquirerDowntimeStatus);
router.post('/toggleAcquirerDowntime', verifyToken, resEncrypt, reqDecrypt, baseController.toggleAcquirerDowntimeStatus);

// ===================== SCHEDULER HANDLERS =====================
const schedulerHandlersController = require("../controllers/scheduler_handlers.controller");

// Get available scheduler handlers
router.get('/scheduler-handlers', verifyToken, resEncrypt, reqDecrypt, schedulerHandlersController.getHandlers);

// Execute a specific scheduler configuration
router.post('/scheduler-handlers/:configId/execute', verifyToken, resEncrypt, reqDecrypt, schedulerHandlersController.executeScheduler);

// ===================== SCHEDULER CONFIGURATION =====================
// Manage scheduler configurations
router.get('/scheduler-config', verifyToken, resEncrypt, reqDecrypt, baseController.manageSchedulerConfig);
router.post('/scheduler-config', verifyToken, resEncrypt, reqDecrypt, baseController.manageSchedulerConfig);
router.put('/scheduler-config/:id', verifyToken, resEncrypt, reqDecrypt, baseController.manageSchedulerConfig);
router.delete('/scheduler-config/:id', verifyToken, resEncrypt, reqDecrypt, baseController.manageSchedulerConfig);

// ===================== CRON JOBS =====================
router.get('/cron-jobs', verifyToken, resEncrypt, reqDecrypt, baseController.getCronJobs);

// Get specific cron job
router.get('/cron-jobs/:jobId', verifyToken, resEncrypt, reqDecrypt, baseController.getCronJobById);

// Get journey logs for a job
router.get('/journey-logs/:jobId', verifyToken, resEncrypt, reqDecrypt, baseController.getSchedulerJourneyLogs);

// Retry a failed job
router.post('/cron-jobs/:jobId/retry', verifyToken, resEncrypt, reqDecrypt, baseController.retryCronJob);

// Delete a job
router.delete('/cron-jobs/:jobId', verifyToken, resEncrypt, reqDecrypt, baseController.deleteCronJob);

// SFTP Scheduler Report APIs
// Note: No resEncrypt middleware because this endpoint returns CSV files or JSON errors directly
router.post('/sftp-scheduler-report/generate', verifyToken, reqDecrypt, baseController.generateSftpSchedulerReport);
// SFTP Refund Report API
router.post('/sftp-refund-report/generate', verifyToken, reqDecrypt, baseController.generateSftpRefundReport);
// Get SFTP reports list with pagination
router.post('/sftp-reports/list', verifyToken, resEncrypt, reqDecrypt, baseController.getSftpReportsList);

// EOD Report
router.get('/eod-report', verifyToken, resEncrypt, reqDecrypt, baseController.getEodReport);
// The EOD report PDF is generated client-side (window.print), so the download
// makes no server request and would otherwise be invisible to the audit trail.
// This beacon is fired by the frontend after the download starts so the export
// is recorded as an "Export" activity, like other report exports.
router.post('/eod-report/export-log', verifyToken, resEncrypt, reqDecrypt, baseController.logEodReportExport);

// Funnel Report
router.get('/funnel-report', verifyToken, resEncrypt, reqDecrypt, baseController.getFunnelReport);
router.get('/funnel-failure-metrics', verifyToken, resEncrypt, reqDecrypt, baseController.getFunnelFailureMetrics);
router.get('/funnel-stage-report', verifyToken, resEncrypt, reqDecrypt, baseController.getFunnelStageReport);
router.get('/funnel-report/export', verifyToken, baseController.exportFunnelReport);
router.get('/funnel-report/export-pdf', verifyToken, baseController.exportFunnelReportPdf);
// Internal route for email_service — no user cookie, but requires the shared
// internal API token (x-internal-token header). Fails closed if unconfigured.
router.get('/funnel-report/export-pdf-internal', verifyInternalToken, baseController.exportFunnelReportPdf);

// Funnel Report Config (Schedule)
router.post('/funnel-report-config', verifyToken, resEncrypt, reqDecrypt, baseController.createFunnelReportConfig);
router.post('/funnel-report-config/list', verifyToken, resEncrypt, reqDecrypt, baseController.listFunnelReportConfigs);
router.get('/funnel-report-config/:id', verifyToken, resEncrypt, reqDecrypt, baseController.getFunnelReportConfigById);
router.put('/funnel-report-config/:id', verifyToken, resEncrypt, reqDecrypt, baseController.updateFunnelReportConfig);
router.delete('/funnel-report-config/:id', verifyToken, resEncrypt, reqDecrypt, baseController.deleteFunnelReportConfig);
router.get('/funnel-email-logs/:config_id', verifyToken, baseController.getFunnelEmailLogs);

module.exports = router;