/**
 * Reports Routes
 * All report-related routes
 */

const express  = require('express');
const router   = express.Router();

// Import controllers
const viewController     = require('../controllers/view.controller');
const scheduleController = require('../controllers/schedule.controller');

// Import middleware
const verifyToken   = require('../../middleware/auth');
const crypt         = require('../../middleware/crypt');
const resEncrypt    = crypt.resEncrypt;
const reqDecrypt    = crypt.reqDecrypt;

// Shared models used inline in this file
const EmailTemplate      = require('../../models/email_template');
const ReportServerConfig = require('../../models/report-server-config');
const AdminLogs          = require('../../models/adminLogs');

const REPORT_TYPES = require('../configs/report-configs').map((c) => c.reportType);

// ────────────────────────────────────────────────────────────────────────────
// REPORT SERVER CONFIG — list active report types for the dropdown
// GET /api/reports/config
// ────────────────────────────────────────────────────────────────────────────

router.get(
  '/config',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  async (req, res) => {
    try {
      const configs = await ReportServerConfig.find({ status: 'active', reportType: { $in: REPORT_TYPES } }, { reportType: 1, reportName: 1, view: 1, schedule: 1 }).sort({ reportName: 1 }).lean();
      return res.success(configs, 'Report configs fetched successfully');
    } catch (err) {
      console.error('Error fetching report configs:', err);
      return res.internalError('Failed to fetch report configs');
    }
  }
);


// ────────────────────────────────────────────────────────────────────────────
// EMAIL TEMPLATES — list all templates for dropdown
// GET /api/reports/schedule/email-templates
// ────────────────────────────────────────────────────────────────────────────

router.get(
  '/schedule/email-templates',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  async (req, res) => {
    try {
      const templates = await EmailTemplate.find(
        {},
        { tmp_code: 1, tmp_desc: 1, subject: 1 }
      ).sort({ tmp_code: 1 }).lean();

      return res.success(templates, 'Email templates fetched successfully');
    } catch (err) {
      console.error('Error fetching email templates:', err);
      return res.internalError('Failed to fetch email templates');
    }
  }
);

// ────────────────────────────────────────────────────────────────────────────
// TRANSACTIONS REPORT — self-contained async CSV queue (no base_controller dep)
// ────────────────────────────────────────────────────────────────────────────

const txnReportService = require('../services/transactions-report.service');
const reportsModel     = require('../../models/reports');
const orderTransactionReportService = require('../services/order-transaction-report.service');
const orderTransactionReportsModel = require('../../models/order_transaction_reports');

/**
 * Queue a new transactions CSV report
 * GET /api/reports/view/transactions/generate
 */
router.get(
  '/view/transactions/generate',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  async (req, res) => {
    try {
      const filter = JSON.stringify(req.query);
      const record = await new reportsModel({ filter, channel: 'ADMIN' }).save();

      // Fire-and-forget: generate CSV in background
      txnReportService
        .generateTransactionsReport({ ...req.query, id: record._id })
        .catch(err => console.error('[TxnReport] Background error:', err));

      return res.json({ status: true, data: record });
    } catch (err) {
      console.error('[TxnReport] generate error:', err);
      return res.status(500).json({ status: false, message: err.message });
    }
  }
);

/**
 * List queued transactions reports
 * POST /api/reports/view/transactions/list
 */
router.post(
  '/view/transactions/list',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  async (req, res) => {
    try {
      const pagesize = Number(req.body.pagesize) > 0 ? Number(req.body.pagesize) : 10;
      const page     = Number(req.body.page) > 0 ? Number(req.body.page) : 1;
      const sortby   = req.body.sortby || '_id';
      const sortdir  = Number(req.body.sortdirection) === 1 ? 1 : -1;
      const skip     = (page - 1) * pagesize;

      const [items, total] = await Promise.all([
        reportsModel.find({ channel: 'ADMIN' }).sort({ [sortby]: sortdir }).skip(skip).limit(pagesize).lean(),
        reportsModel.countDocuments({ channel: 'ADMIN' })
      ]);

      return res.json({
        status: true,
        items,
        total,
        total_pages:  Math.ceil(total / pagesize) || 0,
        current_page: page
      });
    } catch (err) {
      console.error('[TxnReport] list error:', err);
      return res.status(500).json({ status: false, message: err.message });
    }
  }
);

/**
 * Download a completed transactions CSV or PDF
 * GET /api/reports/view/transactions/download/:name
 */
router.get(
  '/view/transactions/download/:name',
  verifyToken,
  (req, res) => {
    try {
      const filePath = txnReportService.getFilePath(req.params.name);
      if (!filePath) {
        return res.status(404).json({ status: false, message: 'File not found or invalid name' });
      }
      const ext = req.params.name.split('.').pop();
      const contentType = ext === 'pdf' ? 'application/pdf' : 'text/csv';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${req.params.name}"`);
      res.sendFile(filePath);
    } catch (err) {
      console.error('[TxnReport] download error:', err);
      if (!res.headersSent) res.status(500).json({ status: false, message: err.message });
    }
  }
);

// ────────────────────────────────────────────────────────────────────────────
// ORDER TRANSACTION REPORT — async dynamic CSV queue
// ────────────────────────────────────────────────────────────────────────────

/**
 * Queue a new order transaction CSV report
 * GET /api/reports/view/order-transaction/generate
 */
router.get(
  '/view/order-transaction/generate',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  async (req, res) => {
    try {
      const filter = JSON.stringify(req.query);
      const record = await new orderTransactionReportsModel({ filter, channel: 'ADMIN' }).save();

      orderTransactionReportService
        .generateOrderTransactionReport({ ...req.query, id: record._id })
        .catch(err => console.error('[OrderTransactionReport] Background error:', err));

      // Record activity log entry for the Order Transaction Report access/export
      AdminLogs.addLogs({
        module_name: 'order_transaction_report',
        module_label: 'Order Transaction Report',
        module_id: record._id,
        action: 'Create',
        action_description: `Generated Order Transaction Report with filters: ${filter}`,
        old_data: {},
        new_data: { filter, channel: 'ADMIN' },
        created_by: req.user?.id || null,
        created_by_name: req.user?.first_name || '',
        user_role: req.user?.role || '',
        req
      }).catch(logErr => console.error('❌ Failed to write activity log for Order Transaction Report:', logErr));

      return res.json({ status: true, data: record });
    } catch (err) {
      console.error('[OrderTransactionReport] generate error:', err);
      return res.status(500).json({ status: false, message: err.message });
    }
  }
);

/**
 * List queued order transaction reports
 * POST /api/reports/view/order-transaction/list
 */
router.post(
  '/view/order-transaction/list',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  async (req, res) => {
    try {
      const pagesize = Number(req.body.pagesize) > 0 ? Number(req.body.pagesize) : 10;
      const page = Number(req.body.page) > 0 ? Number(req.body.page) : 1;
      const sortby = req.body.sortby || '_id';
      const sortdir = Number(req.body.sortdirection) === 1 ? 1 : -1;
      const skip = (page - 1) * pagesize;

      const [items, total] = await Promise.all([
        orderTransactionReportsModel
          .find({ channel: 'ADMIN' })
          .sort({ [sortby]: sortdir })
          .skip(skip)
          .limit(pagesize)
          .lean(),
        orderTransactionReportsModel.countDocuments({ channel: 'ADMIN' })
      ]);

      return res.json({
        status: true,
        items,
        total,
        total_pages: Math.ceil(total / pagesize) || 0,
        current_page: page
      });
    } catch (err) {
      console.error('[OrderTransactionReport] list error:', err);
      return res.status(500).json({ status: false, message: err.message });
    }
  }
);

/**
 * Download a completed order transaction CSV
 * GET /api/reports/view/order-transaction/download/:name
 */
router.get(
  '/view/order-transaction/download/:name',
  verifyToken,
  (req, res) => {
    try {
      const filePath = orderTransactionReportService.getFilePath(req.params.name);
      if (!filePath) {
        return res.status(404).json({ status: false, message: 'File not found or invalid name' });
      }

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${req.params.name}"`);
      res.sendFile(filePath);
    } catch (err) {
      console.error('[OrderTransactionReport] download error:', err);
      if (!res.headersSent) res.status(500).json({ status: false, message: err.message });
    }
  }
);

// ────────────────────────────────────────────────────────────────────────────
// SUMMARY REPORT — single-call analytics endpoint
// POST /api/reports/view/summary/data
// ────────────────────────────────────────────────────────────────────────────

const SummaryReport = require('../reports/summary/summary.report');
const summaryReportInstance = new SummaryReport();

router.post(
  '/view/summary/data',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  async (req, res) => {
    try {
      const filters = req.body?.filters || {};
      summaryReportInstance.validateFilters(filters);
      const { records } = await summaryReportInstance.fetchData(filters);
      return res.json({ status: true, data: records });
    } catch (err) {
      console.error('[SummaryReport] data error:', err);
      return res.status(500).json({ status: false, message: err.message });
    }
  }
);

/**
 * CSV export
 * GET /api/reports/view/summary/download/csv
 */
router.get(
  '/view/summary/download/csv',
  verifyToken,
  async (req, res) => {
    try {
      const filters = req.query || {};
      summaryReportInstance.validateFilters(filters);
      const { records } = await summaryReportInstance.fetchData(filters);
      const { headers, rows } = summaryReportInstance._formatCSV(records);

      const esc = (v) => {
        if (v == null) return '';
        const s = String(v);
        return s.includes(',') || s.includes('"') || s.includes('\n')
          ? `"${s.replace(/"/g, '""')}"` : s;
      };

      const csvRows = [headers.join(','), ...rows.map(r => r.map(esc).join(','))];
      const fileName = `summary_report_${Date.now()}.csv`;
      res.writeHead(200, {
        'Content-Type':        'text/csv',
        'Content-Disposition': `attachment; filename="${fileName}"`
      });
      res.end(csvRows.join('\n'), 'binary');
    } catch (err) {
      console.error('[SummaryReport] csv error:', err);
      if (!res.headersSent) res.status(500).json({ status: false, message: err.message });
    }
  }
);

/**
 * PDF export — delegates to the generic export endpoint
 * GET /api/reports/view/export/pdf?reportType=summary&filters={...}
 * (handled by view.controller.js -> report-generator.service.js -> SummaryReport.formatForExport)
 */



/**
 * Filter reports with pagination
 * POST /api/reports/view/filter
 */
router.post(
  '/view/filter',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  (req, res) => viewController.filterReport(req, res)
);

/**
 * Export to PDF
 * GET /api/reports/view/export/pdf?reportType=funnel&filters={...}
 */
router.get(
  '/view/export/pdf',
  verifyToken,
  (req, res) => viewController.exportPDF(req, res)
);

/**
 * Export to CSV
 * GET /api/reports/view/export/csv?reportType=funnel&filters={...}
 */
router.get(
  '/view/export/csv',
  verifyToken,
  (req, res) => viewController.exportCSV(req, res)
);

/**
 * Export to Excel
 * GET /api/reports/view/export/excel?reportType=funnel&filters={...}
 */
router.get(
  '/view/export/excel',
  verifyToken,
  (req, res) => viewController.exportExcel(req, res)
);

// ────────────────────────────────────────────────────────────────────────────
// SCHEDULE OPERATIONS
// ────────────────────────────────────────────────────────────────────────────

/**
 * Create a new schedule
 * POST /api/reports/schedule/create
 */
router.post(
  '/schedule/create',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  (req, res) => scheduleController.create(req, res)
);

/**
 * Update an existing schedule
 * PUT /api/reports/schedule/:id
 */
router.put(
  '/schedule/:id',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  (req, res) => scheduleController.update(req, res)
);

/**
 * Filter schedules with pagination
 * POST /api/reports/schedule/filter
 */
router.post(
  '/schedule/filter',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  (req, res) => scheduleController.filter(req, res)
);

/**
 * Delete a schedule
 * DELETE /api/reports/schedule/:id
 */
router.delete(
  '/schedule/:id',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  (req, res) => scheduleController.delete(req, res)
);

/**
 * Get schedule by ID
 * GET /api/reports/schedule/:id
 */
router.get(
  '/schedule/:id',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  (req, res) => scheduleController.getById(req, res)
);

/**
 * Get execution logs for a schedule
 * POST /api/reports/schedule/:scheduleId/logs
 */
router.post(
  '/schedule/:scheduleId/logs',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  (req, res) => scheduleController.getLogs(req, res)
);

/**
 * Toggle schedule status
 * PATCH /api/reports/schedule/:scheduleId/status
 */
router.patch(
  '/schedule/:scheduleId/status',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  (req, res) => scheduleController.toggleStatus(req, res)
);

/**
 * Trigger schedule manually
 * POST /api/reports/schedule/:scheduleId/trigger
 */
router.post(
  '/schedule/:scheduleId/trigger',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  (req, res) => scheduleController.trigger(req, res)
);

module.exports = router;
