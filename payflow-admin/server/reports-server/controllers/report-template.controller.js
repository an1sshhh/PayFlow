const reportTemplateService = require('../../services/reportTemplate.service');
const reportSectionsService = require('../../services/reportSections.service');
const reportSummaryService = require('../../services/reportSummary.service');
const reportExportService = require('../../services/transactionsReportExport.service');
const { hasTransactions } = require('../../services/transactionsExport.service');
const moment = require('moment-timezone');
const ApiError = require('../../core/ApiError');

/**
 * Maps a service-level ApiError to its HTTP response; anything else is a 500.
 */
function sendError(res, error, context) {
  if (error instanceof ApiError) {
    return res.error(error.message, error.statusCode, { code: error.statusCode, details: error.message });
  }
  console.error(`${context}:`, error);
  return res.internalError(context, { code: 500, type: 'DATABASE_ERROR', details: error.message });
}

/**
 * List templates of a report. Used by the Report Config screen and by the report's template filter.
 * @route GET /api/reports/templates?reportType=payment-transactions&status=active
 */
module.exports.list = async (req, res) => {
  try {
    const templates = await reportTemplateService.list(req.query.reportType, { status: req.query.status });
    return res.success(templates, 'Templates fetched successfully');
  } catch (error) {
    return sendError(res, error, 'Failed to fetch templates');
  }
};

/**
 * Columns that can be added to a template.
 * @route GET /api/reports/templates/catalog
 */
module.exports.catalog = async (req, res) => {
  try {
    return res.success(reportTemplateService.getCatalog(), 'Column catalog fetched successfully');
  } catch (error) {
    return sendError(res, error, 'Failed to fetch column catalog');
  }
};

/**
 * Column specs only (no sections): lets the report page build its default view with the catalog's
 * masking and formatting even when no template carries a given column. Nothing here is sensitive.
 * @route GET /api/reports/templates/fields
 */
module.exports.fields = async (req, res) => {
  try {
    return res.success(reportTemplateService.getCatalog().fields, 'Report fields fetched successfully');
  } catch (error) {
    return sendError(res, error, 'Failed to fetch report fields');
  }
};

/**
 * @route GET /api/reports/templates/byid/:id
 */
module.exports.getById = async (req, res) => {
  try {
    const template = await reportTemplateService.findById(req.params.id);
    if (!template) return res.notFound('Template not found');
    return res.success(template, 'Template fetched successfully');
  } catch (error) {
    return sendError(res, error, 'Failed to fetch template');
  }
};

/**
 * @route POST /api/reports/templates/create
 */
module.exports.create = async (req, res) => {
  try {
    const created = await reportTemplateService.create(req.body || {}, req.user);
    return res.created(created, 'Template created successfully');
  } catch (error) {
    return sendError(res, error, 'Failed to create template');
  }
};

/**
 * @route PUT /api/reports/templates/update/:id
 */
module.exports.update = async (req, res) => {
  try {
    const updated = await reportTemplateService.update(req.params.id, req.body || {}, req.user);
    if (!updated) return res.notFound('Template not found');
    return res.success(updated, 'Template updated successfully');
  } catch (error) {
    return sendError(res, error, 'Failed to update template');
  }
};

/**
 * Soft delete (status: archived).
 * @route DELETE /api/reports/templates/delete/:id
 */
module.exports.remove = async (req, res) => {
  try {
    const archived = await reportTemplateService.archive(req.params.id, req.user);
    if (!archived) return res.notFound('Template not found');
    return res.success({ _id: archived._id }, 'Template deleted successfully');
  } catch (error) {
    return sendError(res, error, 'Failed to delete template');
  }
};

/**
 * Data for the dashboard-section templates, over the orders matching the report's current filters.
 * @route POST /api/reports/templates/sections
 * @body { filters: Object (Transactions page filter shape), sections: string[] }
 */
module.exports.sections = async (req, res) => {
  try {
    const { filters, sections } = req.body || {};
    if (!Array.isArray(sections) || sections.length === 0) return res.badRequest('Choose at least one section');
    if (sections.length > 20) return res.badRequest('Too many sections requested');
    if (filters !== undefined && (filters === null || typeof filters !== 'object' || Array.isArray(filters))) {
      return res.badRequest('Filters must be an object');
    }

    const data = await reportSectionsService.getSections(filters || {}, sections);
    return res.success(data, 'Report sections fetched successfully');
  } catch (error) {
    return sendError(res, error, 'Failed to load the report sections');
  }
};

const MAX_SUMMARIES = 10;

/**
 * Rows of the selected summary templates (group-by + totals), over the orders matching the report's
 * current filters. Unknown, inactive and non-summary codes are skipped.
 * @route POST /api/reports/templates/summaries
 * @body { filters: Object (Transactions page filter shape), templates: string[] (template codes) }
 */
module.exports.summaries = async (req, res) => {
  try {
    const { filters, templates } = req.body || {};
    if (!Array.isArray(templates) || templates.length === 0) return res.badRequest('Choose at least one summary');
    if (templates.length > MAX_SUMMARIES) return res.badRequest('Too many summaries requested');
    if (templates.some((code) => typeof code !== 'string')) return res.badRequest('Summary codes must be strings');
    if (filters !== undefined && (filters === null || typeof filters !== 'object' || Array.isArray(filters))) {
      return res.badRequest('Filters must be an object');
    }

    const found = await reportTemplateService.findActiveByCodes('payment-transactions', templates);
    const data = await reportSummaryService.getSummaries(filters || {}, found, { limit: reportSummaryService.SCREEN_ROW_LIMIT });
    return res.success(data, 'Report summaries fetched successfully');
  } catch (error) {
    return sendError(res, error, 'Failed to load the report summaries');
  }
};

const EXPORT_SORT_FIELDS = new Set(['createdAt', 'amount', 'status', 'trans_id', 'merchant_order_token']);
const EXPORT_CONTENT_TYPES = { csv: 'text/csv; charset=utf-8', pdf: 'application/pdf' };

/**
 * Exports the report as CSV or PDF, the way it is on screen: the selected column sets and summaries,
 * or the default view's columns (`columnKeys`). Excel stays on /api/base/transactions/export-excel.
 * @route POST /api/reports/templates/export
 * @body { format: 'csv'|'pdf', filters, sortby, sortdirection, templateCodes?: string[], columnKeys?: string[] }
 */
module.exports.exportReport = async (req, res) => {
  try {
    const body = req.body || {};
    const format = body.format;
    if (!EXPORT_CONTENT_TYPES[format]) return res.badRequest("Format must be 'csv' or 'pdf'");
    if (body.filters !== undefined && (body.filters === null || typeof body.filters !== 'object' || Array.isArray(body.filters))) {
      return res.badRequest('Filters must be an object');
    }
    const filters = body.filters || {};
    const sortby = EXPORT_SORT_FIELDS.has(body.sortby) ? body.sortby : 'createdAt';
    const sortdirection = Number(body.sortdirection) === 1 ? 1 : -1;

    const templates = await reportExportService.resolveTemplates(body);
    if (templates.length === 0) return res.badRequest('Choose at least one column set or summary to export');
    if (!(await hasTransactions(filters))) return res.notFound('No transactions found for the selected filters');

    const fileName = `payment-transactions_${moment().tz('Asia/Kolkata').format('YYYY-MM-DD')}.${format}`;
    const setDownloadHeaders = () => {
      res.setHeader('Content-Type', EXPORT_CONTENT_TYPES[format]);
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    };

    if (format === 'csv') {
      setDownloadHeaders();
      await reportExportService.writeCsv(filters, templates, res, sortby, sortdirection);
      return res.end();
    }
    // Built before any header is sent, so a rendering failure still answers with a normal JSON error.
    const { buffer, truncated } = await reportExportService.buildPdf(filters, templates, sortby, sortdirection);
    setDownloadHeaders();
    res.setHeader('X-Export-Truncated', String(truncated));
    res.setHeader('Content-Length', buffer.length);
    return res.end(buffer);
  } catch (error) {
    console.error('Error exporting the Payment Transaction Report:', error);
    // Once the file has started streaming the status line is gone; cut the connection so the browser
    // reports a failed download instead of saving a truncated file.
    if (res.headersSent) return res.destroy(error);
    return sendError(res, error, 'Failed to export the report');
  }
};
