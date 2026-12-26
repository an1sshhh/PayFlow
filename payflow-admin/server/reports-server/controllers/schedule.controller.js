/**
 * Schedule Controller
 * Handles CRUD operations for report schedules
 */
const mongoose = require('mongoose');
const ReportScheduleConfig = require('../../models/report-schedule-config');
const ReportScheduleLogs = require('../../models/report-schedule-logs');
const reportScheduler = require('../scheduler/report-scheduler');
const AdminLogs = require('../../models/adminLogs');
const { normalizeFrequency, normalizeRecipients, nextRunAt } = require('../utils/schedule-frequency');

/** Most merchants one schedule can be limited to. */
const MAX_SCHEDULE_MERCHANTS = 500;
/** Largest page the list endpoints return. */
const MAX_PAGE_SIZE = 100;
const SCHEDULE_STATUSES = ['active', 'paused', 'suspended'];
/** Fields a client may set when updating a schedule (ids, counters and run times are server-owned). */
const UPDATABLE_FIELDS = ['name', 'frequency', 'recipients', 'docFormat', 'status', 'emailTemplateCode', 'filters'];

/** Page / limit from a request body, as bounded positive integers. */
function pageParams(body = {}) {
  const page = Math.max(1, Number.parseInt(body.page, 10) || 1);
  const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Number.parseInt(body.limit, 10) || 10));
  return { page, limit, skip: (page - 1) * limit };
}

/** Plain strings only: an object here (e.g. {"$ne": null}) would be a query operator. */
const isPlainString = (value) => typeof value === 'string' && value.length > 0;

class ScheduleController {
  /**
   * Create a new schedule
   * POST /api/reports/schedule/create
   */
  async create(req, res) {
    try {
      const { reportType, name, status, emailTemplateCode, filters } = req.body || {};

      if (!isPlainString(reportType) || !isPlainString(name)) {
        return res.badRequest('Missing required fields: reportType, name');
      }
      if (status !== undefined && !SCHEDULE_STATUSES.includes(status)) {
        return res.badRequest('Status must be active or paused');
      }

      const freq = normalizeFrequency(req.body.frequency);
      if (freq.error) return res.badRequest(freq.error);

      const rcpt = normalizeRecipients(req.body.recipients);
      if (rcpt.error) return res.badRequest(rcpt.error);

      const docFormat = this.normalizeDocFormat(reportType, req.body.docFormat);
      if (!this.hasDocFormat(docFormat)) return res.badRequest('Select at least one document format');

      const merchantIdsError = this.validateMerchantIds(filters);
      if (merchantIdsError) return res.badRequest(merchantIdsError);

      const scheduleConfig = new ReportScheduleConfig({
        scheduleId: this.generateScheduleId(reportType),
        reportId: this.generateReportId(reportType),
        reportType,
        name: name.trim(),
        frequency: freq.frequency,
        recipients: rcpt.recipients,
        docFormat,
        status: status || 'active',
        emailTemplateCode: isPlainString(emailTemplateCode) ? emailTemplateCode : undefined,
        filters: filters && typeof filters === 'object' ? filters : {},
        createdBy: req.user?.userId || req.user?._id,
        lastExecuted: null,
        nextScheduledAt: nextRunAt(freq.frequency),
        executionCount: 0,
      });

      await scheduleConfig.save();

      // Immediately register the new job in the live scheduler
      reportScheduler.addOrUpdateSchedule(scheduleConfig);

      AdminLogs.addLogs({
        module_name: 'report_schedule_config',
        module_label: 'Schedule Report',
        module_id: scheduleConfig._id,
        action: 'Create',
        action_description: `Created schedule report "${scheduleConfig.name}"`,
        old_data: {},
        new_data: {
          scheduleId: scheduleConfig.scheduleId,
          name: scheduleConfig.name,
          reportType: scheduleConfig.reportType,
          status: scheduleConfig.status,
        },
        created_by: req.user?.id || null,
        created_by_name: req.user?.first_name || '',
        user_role: req.user?.role || '',
        req,
      }).catch(logErr => console.error('Failed to write activity log for schedule report creation:', logErr));

      return res.created(scheduleConfig, 'Schedule created successfully');
    } catch (error) {
      console.error('Error creating schedule:', error);
      return res.internalError('Failed to create schedule', { type: 'SCHEDULE_CREATE_ERROR' });
    }
  }

  /**
   * Update an existing schedule
   * PUT /api/reports/schedule/:id
   */
  async update(req, res) {
    try {
      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) return res.badRequest('Invalid schedule id');

      const body = req.body || {};
      const updateData = {};
      for (const field of UPDATABLE_FIELDS) {
        if (body[field] !== undefined) updateData[field] = body[field];
      }

      if (updateData.name !== undefined) {
        if (!isPlainString(updateData.name) || !updateData.name.trim()) return res.badRequest('Name is required');
        updateData.name = updateData.name.trim();
      }
      if (updateData.status !== undefined && !SCHEDULE_STATUSES.includes(updateData.status)) {
        return res.badRequest('Status must be active or paused');
      }
      if (updateData.emailTemplateCode !== undefined && !isPlainString(updateData.emailTemplateCode)) {
        delete updateData.emailTemplateCode;
      }
      if (updateData.filters !== undefined) {
        if (!updateData.filters || typeof updateData.filters !== 'object') return res.badRequest('Invalid filters');
        const merchantIdsError = this.validateMerchantIds(updateData.filters);
        if (merchantIdsError) return res.badRequest(merchantIdsError);
      }
      if (updateData.frequency !== undefined) {
        const freq = normalizeFrequency(updateData.frequency);
        if (freq.error) return res.badRequest(freq.error);
        updateData.frequency = freq.frequency;
        updateData.nextScheduledAt = nextRunAt(freq.frequency);
      }
      if (updateData.recipients !== undefined) {
        const rcpt = normalizeRecipients(updateData.recipients);
        if (rcpt.error) return res.badRequest(rcpt.error);
        updateData.recipients = rcpt.recipients;
      }

      const previousSchedule = await ReportScheduleConfig.findById(id).lean();
      if (!previousSchedule) return res.notFound('Schedule not found');

      if (updateData.docFormat !== undefined) {
        // The report type can't change on update, so the stored one decides the allowed formats.
        updateData.docFormat = this.normalizeDocFormat(previousSchedule.reportType, updateData.docFormat);
        if (!this.hasDocFormat(updateData.docFormat)) return res.badRequest('Select at least one document format');
      }

      const schedule = await ReportScheduleConfig.findByIdAndUpdate(
        id,
        { $set: updateData },
        { new: true, runValidators: true }
      );
      if (!schedule) return res.notFound('Schedule not found');

      // Immediately apply the update in the live scheduler
      reportScheduler.addOrUpdateSchedule(schedule);

      AdminLogs.addLogs({
        module_name: 'report_schedule_config',
        module_label: 'Schedule Report',
        module_id: schedule._id,
        action: 'Update',
        action_description: `Updated schedule report "${schedule.name}"`,
        old_data: previousSchedule,
        new_data: schedule.toObject ? schedule.toObject() : schedule,
        created_by: req.user?.id || null,
        created_by_name: req.user?.first_name || '',
        user_role: req.user?.role || '',
        req,
      }).catch(logErr => console.error('Failed to write activity log for schedule report update:', logErr));

      return res.success(schedule, 'Schedule updated successfully');
    } catch (error) {
      console.error('Error updating schedule:', error);
      return res.internalError('Failed to update schedule', { type: 'SCHEDULE_UPDATE_ERROR' });
    }
  }

  /**
   * Filter schedules with pagination
   * POST /api/reports/schedule/filter
   */
  async filter(req, res) {
    try {
      const { reportType, status, merchant_id } = req.body || {};
      const { page, limit, skip } = pageParams(req.body);

      const query = {};
      if (isPlainString(reportType)) query.reportType = reportType;
      if (isPlainString(status)) query.status = status;
      if (isPlainString(merchant_id)) {
        // Schedules that cover several merchants keep them in filters.merchant_ids.
        query.$or = [{ 'filters.merchant_id': merchant_id }, { 'filters.merchant_ids': merchant_id }];
      }

      const [items, total] = await Promise.all([
        ReportScheduleConfig.find(query).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
        ReportScheduleConfig.countDocuments(query),
      ]);

      return res.success(
        { items, total, page, limit, totalPages: Math.ceil(total / limit) },
        'Schedules fetched successfully'
      );
    } catch (error) {
      console.error('Error filtering schedules:', error);
      return res.internalError('Failed to filter schedules', { type: 'SCHEDULE_FILTER_ERROR' });
    }
  }

  /**
   * Delete a schedule
   * DELETE /api/reports/schedule/:id
   */
  async delete(req, res) {
    try {
      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) return res.badRequest('Invalid schedule id');

      const schedule = await ReportScheduleConfig.findByIdAndDelete(id);
      if (!schedule) return res.notFound('Schedule not found');

      // Immediately remove the job from the live scheduler
      reportScheduler.removeSchedule(schedule.scheduleId);

      AdminLogs.addLogs({
        module_name: 'report_schedule_config',
        module_label: 'Schedule Report',
        module_id: schedule._id,
        action: 'Delete',
        action_description: `Deleted schedule report "${schedule.name}"`,
        old_data: schedule.toObject ? schedule.toObject() : schedule,
        new_data: {},
        created_by: req.user?.id || null,
        created_by_name: req.user?.first_name || '',
        user_role: req.user?.role || '',
        req,
      }).catch(logErr => console.error('Failed to write activity log for schedule report deletion:', logErr));

      return res.success(schedule, 'Schedule deleted successfully');
    } catch (error) {
      console.error('Error deleting schedule:', error);
      return res.internalError('Failed to delete schedule', { type: 'SCHEDULE_DELETE_ERROR' });
    }
  }

  /**
   * Get schedule by ID
   * GET /api/reports/schedule/:id
   */
  async getById(req, res) {
    try {
      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) return res.badRequest('Invalid schedule id');

      const schedule = await ReportScheduleConfig.findById(id).lean();
      if (!schedule) return res.notFound('Schedule not found');

      return res.success(schedule, 'Schedule fetched successfully');
    } catch (error) {
      console.error('Error getting schedule:', error);
      return res.internalError('Failed to get schedule', { type: 'SCHEDULE_FETCH_ERROR' });
    }
  }

  /**
   * Get execution logs for a schedule
   * POST /api/reports/schedule/:scheduleId/logs
   */
  async getLogs(req, res) {
    try {
      const { scheduleId } = req.params;
      const { page, limit, skip } = pageParams(req.body);

      const [items, total] = await Promise.all([
        ReportScheduleLogs.find({ scheduleId }).sort({ executedAt: -1 }).skip(skip).limit(limit).lean(),
        ReportScheduleLogs.countDocuments({ scheduleId }),
      ]);

      return res.success(
        { items, total, page, limit, totalPages: Math.ceil(total / limit) },
        'Schedule logs fetched successfully'
      );
    } catch (error) {
      console.error('Error getting schedule logs:', error);
      return res.internalError('Failed to get schedule logs', { type: 'SCHEDULE_LOGS_ERROR' });
    }
  }

  /**
   * Toggle schedule status (active/paused)
   * PATCH /api/reports/schedule/:scheduleId/status
   * Accepts either the MongoDB _id or the SCH-xxx schedule id.
   */
  async toggleStatus(req, res) {
    try {
      const { scheduleId } = req.params;
      const { status } = req.body || {};

      if (!['active', 'paused'].includes(status)) {
        return res.badRequest('Invalid status. Must be "active" or "paused"');
      }

      const schedule = await ReportScheduleConfig.findOneAndUpdate(
        this.scheduleLookup(scheduleId),
        { $set: { status } },
        { new: true }
      );
      if (!schedule) return res.notFound('Schedule not found');

      // Immediately apply status change in the live scheduler
      reportScheduler.addOrUpdateSchedule(schedule);

      return res.success(schedule, `Schedule ${status === 'active' ? 'activated' : 'paused'} successfully`);
    } catch (error) {
      console.error('Error toggling schedule status:', error);
      return res.internalError('Failed to toggle schedule status', { type: 'SCHEDULE_STATUS_ERROR' });
    }
  }

  /**
   * Trigger a schedule manually
   * POST /api/reports/schedule/:scheduleId/trigger
   * Accepts either the MongoDB _id or the SCH-xxx schedule id.
   * Body (optional): { "frequency": "daily" | "weekly" | "monthly" } — picks the date range.
   */
  async trigger(req, res) {
    try {
      const { scheduleId } = req.params;
      const { frequency: triggerFrequency } = req.body || {};

      const schedule = await ReportScheduleConfig.findOne(this.scheduleLookup(scheduleId));
      if (!schedule) return res.notFound('Schedule not found');

      if (schedule.status !== 'active') return res.badRequest('Cannot trigger inactive schedule');

      const effectiveFreq = ['weekly', 'monthly'].includes(triggerFrequency) ? triggerFrequency : 'daily';

      // Execute in background (don't wait for completion)
      reportScheduler.executeSchedule(schedule, effectiveFreq).catch(error => {
        console.error(`Manual trigger failed for ${schedule.scheduleId}:`, error);
      });

      return res.success(
        { scheduleId: schedule.scheduleId, name: schedule.name, reportType: schedule.reportType, frequency: effectiveFreq },
        `Schedule triggered successfully (${effectiveFreq}). Report will be generated and sent shortly.`
      );
    } catch (error) {
      console.error('Error triggering schedule:', error);
      return res.internalError('Failed to trigger schedule', { type: 'SCHEDULE_TRIGGER_ERROR' });
    }
  }

  /** Query for a schedule by MongoDB _id or by its SCH-xxx id. */
  scheduleLookup(id) {
    return mongoose.Types.ObjectId.isValid(id) ? { _id: id } : { scheduleId: String(id) };
  }

  /** Next run across every enabled frequency, in the schedule's timezone. */
  calculateNextExecution(frequency) {
    return nextRunAt(frequency);
  }

  generateScheduleId(reportType) {
    const prefix = reportType.toUpperCase().substring(0, 3);
    const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
    return `SCH-${prefix}-${Date.now()}-${random}`;
  }

  generateReportId(reportType) {
    const prefix = reportType.toUpperCase().substring(0, 3);
    const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
    return `RPT-${prefix}-${Date.now()}-${random}`;
  }

  /**
   * Checks the merchants a schedule is limited to (`filters.merchant_ids`).
   * @returns {string} an error message, or '' when the filters are fine
   */
  validateMerchantIds(filters) {
    if (filters?.merchant_ids === undefined) return '';
    const ids = filters.merchant_ids;
    if (!Array.isArray(ids)) return 'merchant_ids must be a list of merchant ids';
    if (ids.length > MAX_SCHEDULE_MERCHANTS) return `A schedule can cover at most ${MAX_SCHEDULE_MERCHANTS} merchants`;
    if (ids.some((id) => typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id))) {
      return 'merchant_ids contains an invalid merchant id';
    }
    return '';
  }

  hasDocFormat(docFormat) {
    return !!(docFormat && (docFormat.pdf || docFormat.csv || docFormat.excel));
  }

  normalizeDocFormat(reportType, docFormat) {
    const pdfOnlyTypes = new Set(['enbd-eod', 'funnel', 'summary']);
    const csvOnlyTypes = new Set(['transactions', 'order-transaction', 'recon-transaction']);

    if (pdfOnlyTypes.has(reportType)) return { pdf: true, csv: false, excel: false };
    if (csvOnlyTypes.has(reportType)) return { pdf: false, csv: true, excel: false };
    if (reportType === 'recon-txn-compare') {
      // CSV and PDF only — Excel is not supported
      const pdf = !!docFormat?.pdf;
      const csv = !!docFormat?.csv || !pdf;
      return { pdf, csv, excel: false };
    }
    if (!docFormat || typeof docFormat !== 'object') return null;
    return { pdf: docFormat.pdf === true, csv: docFormat.csv === true, excel: docFormat.excel === true };
  }
}

module.exports = new ScheduleController();
