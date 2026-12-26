/**
 * Reports Routes
 * All report-related routes
 */

const express  = require('express');
const router   = express.Router();
const moment   = require('moment-timezone');

// Import controllers
const viewController     = require('../controllers/view.controller');
const scheduleController = require('../controllers/schedule.controller');

// Import middleware
const verifyToken   = require('../../middleware/auth');
const crypt         = require('../../middleware/crypt');
const resEncrypt    = crypt.resEncrypt;
const reqDecrypt    = crypt.reqDecrypt;
const { requireAccess } = require('../../middleware/roleAccessCheck');

// Shared models used inline in this file
const EmailTemplate      = require('../../models/email_template');
const ReportServerConfig = require('../../models/report-server-config');
const AdminLogs          = require('../../models/adminLogs');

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
      const configs = await ReportServerConfig.find({ status: 'active' }, { reportType: 1, reportName: 1, view: 1, schedule: 1 }).sort({ reportName: 1 }).lean();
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
// RECON TRANSACTION REPORT — self-contained paginated list + CSV export
// ────────────────────────────────────────────────────────────────────────────

const reconMrtTransactions = require('../../models/recon_mrt_transactions');
const RECON_TZ = 'Asia/Kolkata';

function buildReconFilters(rawFilters = {}) {
  const q = {};
  if (rawFilters.transaction_id && String(rawFilters.transaction_id).trim())
    q.transaction_id = new RegExp(String(rawFilters.transaction_id).trim(), 'i');
  if (rawFilters.mid && String(rawFilters.mid).trim())
    q.mid = new RegExp(String(rawFilters.mid).trim(), 'i');
  if (rawFilters.terminal_id && String(rawFilters.terminal_id).trim())
    q.terminal_id = new RegExp(String(rawFilters.terminal_id).trim(), 'i');
  if (rawFilters.merchant_token && String(rawFilters.merchant_token).trim())
    q.merchant_token = new RegExp(String(rawFilters.merchant_token).trim(), 'i');
  if (rawFilters.from_date || rawFilters.to_date) {
    q.createdAt = {};
    if (rawFilters.from_date)
      q.createdAt.$gte = new Date(moment(rawFilters.from_date).tz(RECON_TZ).startOf('day').toISOString());
    if (rawFilters.to_date)
      q.createdAt.$lte = new Date(moment(rawFilters.to_date).tz(RECON_TZ).endOf('day').toISOString());
  }
  return q;
}

/**
 * Paginated list
 * POST /api/reports/view/recon-transaction/list
 */
router.post(
  '/view/recon-transaction/list',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  async (req, res) => {
    try {
      const page     = Number(req.body?.page) > 0 ? Number(req.body.page) : 1;
      const pagesize = Number(req.body?.pagesize) > 0 ? Number(req.body.pagesize) : 10;
      const sortby   = req.body?.sortby || 'createdAt';
      const sortdir  = Number(req.body?.sortdirection) === 1 ? 1 : -1;
      const skip     = (page - 1) * pagesize;
      const filters  = buildReconFilters(req.body?.filters || {});

      const [items, total] = await Promise.all([
        reconMrtTransactions.find(filters).sort({ [sortby]: sortdir, _id: sortdir }).skip(skip).limit(pagesize).lean(),
        reconMrtTransactions.countDocuments(filters)
      ]);

      return res.json({
        status: true,
        data: {
          items,
          total,
          total_pages: Math.ceil(total / pagesize) || 0,
          current_page: page
        }
      });
    } catch (err) {
      console.error('[ReconReport] list error:', err);
      return res.status(500).json({ status: false, message: err.message });
    }
  }
);

/**
 * CSV export
 * GET /api/reports/view/recon-transaction/download
 */
router.get(
  '/view/recon-transaction/download',
  verifyToken,
  async (req, res) => {
    try {
      const filters = buildReconFilters(req.query || {});
      const items = await reconMrtTransactions.find(filters).sort({ createdAt: -1, _id: -1 }).lean();

      const headers = ['Transaction ID','MID','Terminal ID','Merchant Token','Amount','Currency',
        'Redeem Points','Redeem Amount','Status Code','Status','Transaction DateTime','Created Date'];

      const esc = (v) => {
        if (v == null || String(v).trim() === '') return '-';
        const s = String(v);
        return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g,'""')}"` : s;
      };

      const csvRows = [headers.join(',')];
      items.forEach(row => {
        csvRows.push([
          esc(row.transaction_id),
          esc(row.mid),
          esc(row.terminal_id),
          esc(row.merchant_token),
          esc(row.amount != null ? row.amount / 100 : 0),
          esc(row.currency),
          esc(row.redeem_point ?? 0),
          esc(row.redeem_amount != null ? row.redeem_amount / 100 : 0),
          esc(row.status_code),
          esc(row.status),
          esc(row.txn_datetime ? moment(row.txn_datetime).tz(RECON_TZ).format('DD/MM/YYYY HH:mm:ss') : '-'),
          esc(row.createdAt ? moment(row.createdAt).tz(RECON_TZ).format('DD/MM/YYYY HH:mm:ss') : '-')
        ].join(','));
      });

      const fileName = `recon_transaction_report_${Date.now()}.csv`;
      res.writeHead(200, {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'X-Record-Count': String(items.length)
      });
      res.end(csvRows.join('\n'), 'binary');
    } catch (err) {
      console.error('[ReconReport] download error:', err);
      if (!res.headersSent) res.status(500).json({ status: false, message: err.message });
    }
  }
);

// ────────────────────────────────────────────────────────────────────────────
// ENBD RECON TRANSACTION COMPARE REPORT — CSV / PDF export
// The table itself is served by POST /api/base/recon-txn-compare/list; the exports reuse the
// scheduler's row fetch, CSV builder and PDF renderer so a downloaded file matches the emailed one.
// ────────────────────────────────────────────────────────────────────────────

/**
 * CSV export
 * GET /api/reports/view/recon-txn-compare/download
 */
router.get(
  '/view/recon-txn-compare/download',
  verifyToken,
  async (req, res) => {
    try {
      const { fetchReconTxnCompareRows, buildReconTxnCompareCsv } = require('../../controllers/base.controller');
      const rows = await fetchReconTxnCompareRows(req.query || {});

      res.writeHead(200, {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="recon_txn_compare_${Date.now()}.csv"`,
        'X-Record-Count': String(rows.length)
      });
      res.end(buildReconTxnCompareCsv(rows), 'binary');
    } catch (err) {
      console.error('[ReconCompare] csv download error:', err);
      if (!res.headersSent) res.status(500).json({ status: false, message: err.message });
    }
  }
);

// Largest export the synchronous PDF route accepts; above this use a narrower range or the CSV export.
const RECON_PDF_MAX_ROWS = 250000;
// Overall budget for one PDF, kept under the usual 60 s proxy timeout.
const RECON_PDF_DEADLINE_MS = 55000;

const RECON_PDF_ERRORS = {
  TOO_MANY_ROWS: { status: 422, retryable: false },
  BUSY: { status: 429, retryable: true },
  TIMEOUT: { status: 504, retryable: true },
};

/**
 * PDF export (same renderer as the scheduled report).
 * GET /api/reports/view/recon-txn-compare/download/pdf
 *
 * Rows are streamed from Mongo in batches and folded into a summary, so memory stays flat for large
 * ranges. Errors use { error: { code, message, request_id, retryable } }.
 */
router.get(
  '/view/recon-txn-compare/download/pdf',
  verifyToken,
  async (req, res) => {
    const requestId = require('crypto').randomUUID();
    let clientGone = false;
    res.on('close', () => { if (!res.writableFinished) clientGone = true; });
    const deadline = Date.now() + RECON_PDF_DEADLINE_MS;

    try {
      const { countReconTxnCompareRows, forEachReconTxnCompareRow } = require('../../controllers/base.controller');
      const { generateReconCompareReportPdfFromStream } = require('../utils/reconCompareReportPdfHelper');
      const filters = req.query || {};

      const matching = await countReconTxnCompareRows(filters);
      if (matching > RECON_PDF_MAX_ROWS) {
        const err = new Error(`This range has ${matching.toLocaleString('en-US')} records, more than the ${RECON_PDF_MAX_ROWS.toLocaleString('en-US')} a PDF can hold. Narrow the date range or use the CSV export.`);
        err.code = 'TOO_MANY_ROWS';
        throw err;
      }

      const shouldStop = () => {
        if (clientGone) { const e = new Error('Client closed the connection'); e.code = 'ABORTED'; throw e; }
        if (Date.now() > deadline) { const e = new Error('The PDF took too long to build. Try a narrower date range.'); e.code = 'TIMEOUT'; throw e; }
      };

      const { buffer, stats } = await generateReconCompareReportPdfFromStream(
        (onRow) => forEachReconTxnCompareRow(filters, onRow, { shouldStop }),
        { fromDate: filters.from_date, toDate: filters.to_date, filters }
      );
      shouldStop();

      console.log(`[ReconCompare] pdf ${requestId} rows=${stats.rows} exceptions=${stats.exceptions} listed=${stats.listed} others_listed=${stats.othersListed}/${stats.others} pages=${stats.pages} fetch_ms=${stats.fetchMs} render_ms=${stats.renderMs}`);
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="recon_txn_compare_${Date.now()}.pdf"`,
        'Content-Length': String(buffer.length),
        'X-Record-Count': String(stats.rows),
        'X-Exception-Count': String(stats.exceptions),
        'X-Exceptions-Listed': String(stats.listed),
        'X-Other-Count': String(stats.others),
        'X-Others-Listed': String(stats.othersListed),
        'X-Truncated': String(stats.exceptions > stats.listed || stats.others > stats.othersListed),
        'Access-Control-Expose-Headers': 'Content-Disposition, X-Record-Count, X-Exception-Count, X-Exceptions-Listed, X-Other-Count, X-Others-Listed, X-Truncated'
      });
      res.end(buffer);
    } catch (err) {
      if (err.code === 'ABORTED' || clientGone) return;
      // Mongo's maxTimeMS expiry
      const code = err.code === 50 || err.codeName === 'MaxTimeMSExpired' ? 'TIMEOUT' : err.code;
      const known = RECON_PDF_ERRORS[code];
      console.error(`[ReconCompare] pdf download error ${requestId}:`, err);
      if (res.headersSent) return;
      if (code === 'BUSY') res.setHeader('Retry-After', '10');
      const message = known ? err.message : 'Could not generate the PDF.';
      res.status(known ? known.status : 500).json({
        status: false,
        message,
        error: { code: known ? String(code).toLowerCase() : 'internal_error', message, request_id: requestId, retryable: known ? known.retryable : true }
      });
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
// ENBD EOD REPORT — delegates to existing eod_report service
// ────────────────────────────────────────────────────────────────────────────

const eodReportService = require('../../services/eod_report');

/**
 * GET /api/reports/view/enbd-eod?from_date=&to_date=
 * Uses verifyToken only — no body encryption needed for query-param requests.
 */
router.get(
  '/view/enbd-eod',
  verifyToken,
  async (req, res) => {
    try {
      const result = await eodReportService.getEodReport(req);

      // Record activity log entry for the EOD Settlement Report access
      AdminLogs.addLogs({
        module_name: 'enbd_eod_report',
        module_label: 'End-of-Day Settlement Report',
        action: 'Create',
        action_description: `Accessed End-of-Day Settlement Report (${req.query.from_date || ''} to ${req.query.to_date || ''})`,
        old_data: {},
        new_data: { from_date: req.query.from_date || '', to_date: req.query.to_date || '' },
        created_by: req.user?.id || null,
        created_by_name: req.user?.first_name || '',
        user_role: req.user?.role || '',
        req
      }).catch(logErr => console.error('❌ Failed to write activity log for EOD Settlement Report:', logErr));

      return res.json(result);
    } catch (err) {
      console.error('[EODReport] error:', err.message);
      return res.status(500).json({ status: false, message: err.message });
    }
  }
);

// ────────────────────────────────────────────────────────────────────────────
// SFTP SCHEDULER LOGS — list + journey details
// ────────────────────────────────────────────────────────────────────────────

const CronJob             = require('../../models/cron_job');
const SchedulerJourneyLog = require('../../models/scheduler_journey_log');

/**
 * List cron jobs with filters + pagination
 * POST /api/reports/view/sftp-scheduler-logs/list
 */
router.post(
  '/view/sftp-scheduler-logs/list',
  verifyToken,
  async (req, res) => {
    try {
      const page     = Number(req.body?.page) > 0     ? Number(req.body.page)     : 1;
      const pagesize = Number(req.body?.pagesize) > 0 ? Number(req.body.pagesize) : 10;
      const skip     = (page - 1) * pagesize;
      const filters  = req.body?.filters || {};
      const query    = {};

      if (filters.name && String(filters.name).trim())
        query.name = new RegExp(String(filters.name).trim(), 'i');
      if (filters.status && String(filters.status).trim())
        query.status = String(filters.status).trim();
      if (filters.from_date || filters.to_date) {
        query.job_date = {};
        if (filters.from_date)
          query.job_date.$gte = new Date(moment(filters.from_date).startOf('day').toISOString());
        if (filters.to_date)
          query.job_date.$lte = new Date(moment(filters.to_date).endOf('day').toISOString());
      }

      const [items, total] = await Promise.all([
        CronJob.find(query).sort({ job_date: -1, _id: -1 }).skip(skip).limit(pagesize).lean(),
        CronJob.countDocuments(query)
      ]);

      return res.json({
        status: true,
        data: { items, total, total_pages: Math.ceil(total / pagesize) || 0, current_page: page }
      });
    } catch (err) {
      console.error('[SFTPLogs] list error:', err);
      return res.status(500).json({ status: false, message: err.message });
    }
  }
);

/**
 * Get journey logs for a job (no resEncrypt — plain GET with cookie auth)
 * GET /api/reports/view/sftp-scheduler-logs/journey/:jobId
 */
router.get(
  '/view/sftp-scheduler-logs/journey/:jobId',
  verifyToken,
  async (req, res) => {
    try {
      const { jobId } = req.params;
      const logs = await SchedulerJourneyLog.find({ job_id: jobId }).sort({ started_at: 1 }).lean();
      return res.json({ status: true, data: logs });
    } catch (err) {
      console.error('[SFTPLogs] journey error:', err);
      return res.status(500).json({ status: false, message: err.message });
    }
  }
);

/**
 * Export SFTP Scheduler Logs to CSV — filters failed logs by step_status
 * POST /api/reports/export/sftp-scheduler-logs
 */
router.post(
  '/export/sftp-scheduler-logs',
  verifyToken,
  resEncrypt,
  reqDecrypt,
  async (req, res) => {
    try {
      const { filters = {} } = req.body;
      const query = {};

      // Build filter query
      if (filters.job_id) {
        query.job_id = filters.job_id;
      }
      if (filters.step) {
        query.step = filters.step;
      }
      if (filters.step_status) {
        query.step_status = filters.step_status;
      }
      if (filters.retry !== undefined) {
        query.retry = filters.retry;
      }

      // Fetch all matching logs
      const logs = await SchedulerJourneyLog.find(query).sort({ started_at: 1 }).lean();

      if (!logs || logs.length === 0) {
        return res.json({
          status: true,
          data: [],
          message: 'No logs found matching filters'
        });
      }

      // Build CSV content
      const headers = ['Job ID', 'Step', 'Status', 'Retry', 'Started At', 'Ended At', 'Log Message', 'File Name', 'File Status', 'Result'];
      const rows = logs.map(log => [
        log.job_id || '',
        log.step || '',
        log.step_status || '',
        log.retry || 0,
        log.started_at ? new Date(log.started_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '',
        log.ended_at ? new Date(log.ended_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '',
        log.log_message || '',
        log.file_name || '',
        log.file_status || '',
        log.result ? JSON.stringify(log.result) : ''
      ]);

      // Create CSV string
      const csvContent = [
        headers.map(h => `"${h}"`).join(','),
        ...rows.map(row => row.map(cell => {
          const str = String(cell || '');
          return `"${str.replace(/"/g, '""')}"`;
        }).join(','))
      ].join('\n');

      // Set response headers for CSV download
      const fileName = `sftp-scheduler-logs-${Date.now()}.csv`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(csvContent);

      // Log the export action via activity middleware (asynchronous)
      if (req.user) {
        // Activity will be logged by the audit middleware automatically
      }

    } catch (err) {
      console.error('[SFTPLogs] export error:', err);
      return res.status(500).json({ status: false, message: err.message });
    }
  }
);

// ────────────────────────────────────────────────────────────────────────────
// MIS REPORTS — generate a download file from an MIS Config's column mappings
// ────────────────────────────────────────────────────────────────────────────

const misReportController = require('../controllers/mis-report.controller');

/**
 * Generate & download an MIS report file (CSV/TXT/WRI/RPT/XLSX per the config).
 * GET /api/reports/view/mis-reports/generate?misConfigId=&from_date=&to_date=
 * No resEncrypt/reqDecrypt — response is a raw file, request is plain query params
 * (matches the existing pattern used by /view/recon-transaction/download etc).
 */
router.get(
  '/view/mis-reports/generate',
  verifyToken,
  requireAccess('MIS Configuration'),
  (req, res) => misReportController.generate(req, res)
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
