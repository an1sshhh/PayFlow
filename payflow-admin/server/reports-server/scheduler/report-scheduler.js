/**
 * Report Scheduler
 * Executes scheduled reports based on report-schedule-config
 */

const cron = require('node-cron');
const ReportScheduleConfig = require('../../models/report-schedule-config');
const ReportScheduleLogs = require('../../models/report-schedule-logs');
const reportRegistry = require('../controllers/report-registry.controller');
const moment = require('moment-timezone');
const cronParser = require('cron-parser');
const ExcelJS = require('exceljs');
const { Writable } = require('stream');

class ReportScheduler {
  constructor() {
    this.scheduledJobs = new Map();
    this._runningCronMap = new Map(); // scheduleId → cronExpression currently running
  }

  /**
   * Initialize the scheduler
   */
  async initialize() {
    console.log('🚀 Report Scheduler initializing...');
    await this.loadSchedules();
    this.startScheduleChecker();
    console.log('✅ Report Scheduler initialized');
  }

  /**
   * Load all active schedules from database
   */
  async loadSchedules() {
    try {
      const schedules = await ReportScheduleConfig.find({ status: 'active' });

      console.log(`📋 Found ${schedules.length} active schedules`);

      for (const schedule of schedules) {
        this.scheduleReport(schedule);
      }
    } catch (error) {
      console.error('❌ Error loading schedules:', error);
    }
  }

  /**
   * Get all enabled frequency jobs for a schedule.
   * Returns array of { type: 'daily'|'weekly'|'monthly', cronExpression: string }
   * Handles both old configs (single cronExpression + daily.enabled) and new configs (multiple toggles).
   */
  /**
   * Get all enabled frequency jobs for a schedule.
   * Returns array of { type: 'daily'|'weekly'|'monthly', cronExpression: string }
   * Handles both old configs (single cronExpression + daily.enabled) and new configs (multiple toggles).
   */
  getEnabledFrequencyJobs(frequency) {
    const jobs = [];
    if (!frequency) return [{ type: 'daily', cronExpression: '0 0 * * *' }];

    const parseTime = (timeStr) => {
      const parts = (timeStr || '00:00').split(':').map(Number);
      return { hour: parts[0] || 0, minute: parts[1] || 0 };
    };

    // Daily — prefer frequency.cronExpression for backward compat (old records store the custom time there)
    if (frequency.daily?.enabled) {
      if (frequency.cronExpression && frequency.cronExpression.trim()) {
        // Old style: use the stored cronExpression (which captures the daily time from UI)
        jobs.push({ type: 'daily', cronExpression: frequency.cronExpression.trim() });
      } else {
        // New style: compute from daily config (default 00:00)
        const t = parseTime(frequency.daily.time);
        jobs.push({ type: 'daily', cronExpression: `${t.minute} ${t.hour} * * *` });
      }
    }

    // Weekly
    if (frequency.weekly?.enabled) {
      const dayMap = { 'sunday': '0', 'monday': '1', 'tuesday': '2', 'wednesday': '3', 'thursday': '4', 'friday': '5', 'saturday': '6' };
      const day = dayMap[frequency.weekly.day?.toLowerCase()] || '1';
      const t = parseTime(frequency.weekly.time);
      jobs.push({ type: 'weekly', cronExpression: `${t.minute} ${t.hour} * * ${day}` });
    }

    // Monthly
    if (frequency.monthly?.enabled) {
      const date = frequency.monthly.date || 1;
      const t = parseTime(frequency.monthly.time);
      jobs.push({ type: 'monthly', cronExpression: `${t.minute} ${t.hour} ${date} * *` });
    }

    // Backward compat: if no explicit toggles but cronExpression exists, assume daily
    if (jobs.length === 0 && frequency.cronExpression) {
      jobs.push({ type: 'daily', cronExpression: frequency.cronExpression });
    }

    // Final fallback
    if (jobs.length === 0) {
      jobs.push({ type: 'daily', cronExpression: '0 0 * * *' });
    }

    return jobs;
  }

  /**
   * Schedule a report — creates ONE cron job per enabled frequency.
   * Each job passes its frequency type so executeSchedule picks the correct date range.
   */
  scheduleReport(schedule) {
    try {
      const freqJobs = this.getEnabledFrequencyJobs(schedule.frequency);

      if (freqJobs.length === 0) {
        console.warn(`⚠️  No enabled frequencies for schedule ${schedule.scheduleId}`);
        return;
      }

      // Cancel existing jobs if any
      this._stopJobs(schedule.scheduleId);

      const jobs = [];
      for (const fj of freqJobs) {
        const tz = schedule.frequency?.timezone || 'Asia/Kolkata';
        const fjSchedule = schedule;
        const fjType = fj.type;
        const job = cron.schedule(fj.cronExpression, async () => {
          try {
            console.log(`⏰ Cron fired: ${fjType} job for ${fjSchedule.name} (${fjSchedule.scheduleId}) - "${fj.cronExpression}"`);
            await this.executeSchedule(fjSchedule, fjType);
          } catch (err) {
            console.error(`🔥 Cron job ${fjType}/${fjSchedule.scheduleId} crashed:`, err);
          }
        }, {
          timezone: tz
        });
        jobs.push(job);
        console.log(`✅ Scheduled ${fj.type} job for: ${schedule.name} (${schedule.scheduleId}) - "${fj.cronExpression}"`);
      }

      this.scheduledJobs.set(schedule.scheduleId, jobs);
      this._runningCronMap.set(schedule.scheduleId, freqJobs.map(j => j.cronExpression).sort().join('|'));

    } catch (error) {
      console.error(`❌ Error scheduling report ${schedule.scheduleId}:`, error);
    }
  }

  /**
   * Get the single cron expression for a schedule.
   * Reads frequency.cronExpression first (backward compat);
   * falls back to computing from daily/weekly/monthly config.
   */
  getCronExpression(frequency) {
    if (!frequency) return '0 0 * * *';

    // Use the stored cronExpression if available (backward compat — old records store the daily time here)
    if (frequency.cronExpression && frequency.cronExpression.trim()) {
      return frequency.cronExpression.trim();
    }

    // Helper: parse 'HH:mm' time from frequency. Returns { hour, minute }
    const parseTime = (timeStr) => {
      const parts = (timeStr || '00:00').split(':').map(Number);
      return { hour: parts[0] || 0, minute: parts[1] || 0 };
    };

    if (frequency.daily?.enabled) {
      const t = parseTime(frequency.daily.time);
      return `${t.minute} ${t.hour} * * *`;
    }

    if (frequency.weekly?.enabled) {
      const dayMap = { 'monday': '1', 'tuesday': '2', 'wednesday': '3', 'thursday': '4', 'friday': '5', 'saturday': '6', 'sunday': '0' };
      const day = dayMap[frequency.weekly.day?.toLowerCase()] || '1';
      const t = parseTime(frequency.weekly.time);
      return `${t.minute} ${t.hour} * * ${day}`;
    }

    if (frequency.monthly?.enabled) {
      const date = frequency.monthly.date || 1;
      const t = parseTime(frequency.monthly.time);
      return `${t.minute} ${t.hour} ${date} * *`;
    }

    return '0 0 * * *';
  }

  /**
   * Execute a scheduled report
   * @param {Object} schedule - schedule config from DB
   * @param {string} triggerFrequency - 'daily' | 'weekly' | 'monthly' — determines date range
   */
  async executeSchedule(schedule, triggerFrequency = 'daily') { //NOSONAR
    const startTime = Date.now();
    const logId = `LOG-${schedule.reportType.toUpperCase().substring(0, 3)}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    const logEntry = new ReportScheduleLogs({
      logId,
      scheduleId: schedule.scheduleId,
      scheduleConfigId: schedule._id,
      reportId: schedule.reportId,
      reportType: schedule.reportType,
      scheduleName: schedule.name,
      executedAt: new Date(),
      status: 'in_progress',
      triggerType: 'scheduled',
      recordCount: 0,
      retryCount: 0
    });

    try {
      console.log(`⚡ Executing schedule: ${schedule.name} (${schedule.scheduleId}) - ${triggerFrequency}`);

      await logEntry.save();

      // ── Build date-scoped filters ──────────────────────────────────────
      const tz = schedule.frequency?.timezone || 'Asia/Kolkata';

      let reportFrom, reportTo;
      if (triggerFrequency === 'weekly') {
        // Previous full calendar week: Sunday → Saturday
        const lastWeek = moment().tz(tz).subtract(1, 'week');
        reportFrom = lastWeek.clone().day(0).format('YYYY-MM-DD');  // Sunday
        reportTo = lastWeek.clone().day(6).format('YYYY-MM-DD');  // Saturday
      } else if (triggerFrequency === 'monthly') {
        // Previous full calendar month: 1st → last day
        const lastMonth = moment().tz(tz).subtract(1, 'month');
        reportFrom = lastMonth.clone().startOf('month').format('YYYY-MM-DD');
        reportTo = lastMonth.clone().endOf('month').format('YYYY-MM-DD');
      } else {
        reportFrom = moment().tz(tz).startOf('day').format('YYYY-MM-DD');
        reportTo = moment().tz(tz).endOf('day').format('YYYY-MM-DD');

      }

      const runtimeFilters = { ...schedule.filters, from_date: reportFrom, to_date: reportTo };
      const pdfOnlyTypes = new Set(['enbd-eod', 'funnel', 'summary']);
      const csvOnlyTypes = new Set(['transactions', 'order-transaction', 'recon-transaction']);
      // Reports whose files come straight from the page's export services, in any of CSV / PDF / Excel.
      const exportServiceTypes = new Set(['payment-transactions']);
      if (pdfOnlyTypes.has(schedule.reportType)) {
        schedule.docFormat = { pdf: true, csv: false, excel: false };
      } else if (csvOnlyTypes.has(schedule.reportType)) {
        schedule.docFormat = { pdf: false, csv: true, excel: false };
      }

      // ── CSV/Excel reports: use VIEW-FLOW service directly ──────────────
      let reportData = [];
      let totalCount = 0;

      if (csvOnlyTypes.has(schedule.reportType) || exportServiceTypes.has(schedule.reportType)) {
        // Generate the file directly using the same service as the view flow
        const csvResult = exportServiceTypes.has(schedule.reportType)
          ? await this.generateTransactionReportFiles(runtimeFilters, schedule.docFormat)
          : await this.generateCSVUsingViewService(schedule.reportType, runtimeFilters);
        logEntry.recordCount = csvResult.recordCount || 0;

        const attachments = [];
        let dateStr;
        if (triggerFrequency === 'monthly') {
          const lastMonth = moment().tz(tz).subtract(1, 'month');
          dateStr = lastMonth.clone().endOf('month').format('YYYY-MM-DD');
        } else if (triggerFrequency === 'weekly') {
          const lastWeek = moment().tz(tz).subtract(1, 'week');
          dateStr = lastWeek.clone().day(6).format('YYYY-MM-DD');
        } else {
          dateStr = moment().tz(tz).subtract(1, 'day').format('YYYY-MM-DD');
        }

        if (schedule.docFormat.csv && csvResult.csvContent) {
          attachments.push({
            filename: `${schedule.reportType}_${dateStr}.csv`,
            content: csvResult.csvContent,
            contentType: 'text/csv'
          });
          logEntry.format = 'csv';
          logEntry.fileName = `${schedule.reportType}_${dateStr}.csv`;
          logEntry.fileSize = Buffer.byteLength(csvResult.csvContent);
        }

        if (schedule.docFormat.excel && csvResult.excelContent) {
          attachments.push({
            filename: `${schedule.reportType}_${dateStr}.xlsx`,
            content:  csvResult.excelContent,
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          });
          logEntry.format   = 'excel';
          logEntry.fileName = `${schedule.reportType}_${dateStr}.xlsx`;
          logEntry.fileSize = csvResult.excelContent.length;
        }

        if (schedule.docFormat.pdf && csvResult.pdfContent) {
          attachments.push({
            filename: `${schedule.reportType}_${dateStr}.pdf`,
            content:  csvResult.pdfContent,
            contentType: 'application/pdf'
          });
          logEntry.format   = 'pdf';
          logEntry.fileName = `${schedule.reportType}_${dateStr}.pdf`;
          logEntry.fileSize = csvResult.pdfContent.length;
        }

        const emailResults = await this.sendReportEmails(schedule, attachments, csvResult.summary || {}, runtimeFilters);
        logEntry.emailsSent = emailResults.sent || [];
        logEntry.emailStatus = emailResults.sent.length > 0 ? 'sent' : 'failed';
        if (emailResults.errors.length > 0) {
          logEntry.emailError = emailResults.errors.join('; ');
          logEntry.status = 'failed';
        } else {
          logEntry.status = 'success';
        }
        logEntry.executionTime = Date.now() - startTime;

        await ReportScheduleConfig.findByIdAndUpdate(schedule._id, {
          lastExecuted: new Date(),
          nextScheduledAt: this.calculateNextExecution(schedule.frequency),
          executionCount: (schedule.executionCount || 0) + 1
        });
        console.log(`✅ Schedule executed successfully: ${schedule.name} (${logEntry.executionTime}ms)`);
        return;
      }

      // ── For other report types (funnel etc.) use registry → fetchData ──
      const report = reportRegistry.getReport(schedule.reportType);
      if (!report) throw new Error(`Report type "${schedule.reportType}" not found in registry`);

      const reportResult = await report.fetchData(runtimeFilters);
      reportData = reportResult.records;
      totalCount = reportResult.totalCount || 0;
      logEntry.recordCount = totalCount;

      // Generate documents in requested formats
      const attachments = [];
      // Use frequency-aware date string for the filename
      let dateStr;
      if (triggerFrequency === 'monthly') {
        // Last day of previous month
        const lastMonth = moment().tz(tz).subtract(1, 'month');
        dateStr = lastMonth.clone().endOf('month').format('YYYY-MM-DD');
      } else if (triggerFrequency === 'weekly') {
        // Last day of previous week (Saturday)
        const lastWeek = moment().tz(tz).subtract(1, 'week');
        dateStr = lastWeek.clone().day(6).format('YYYY-MM-DD');
      } else {
        // Yesterday for daily
        dateStr = moment().tz(tz).subtract(1, 'day').format('YYYY-MM-DD');
      }
      if (schedule.docFormat.pdf) {
        console.log(`📄 Generating PDF...`);
        const pdfBuffer = await this.generatePDF(schedule.reportType, reportData, runtimeFilters);
        attachments.push({
          filename: `${schedule.reportType}_${dateStr}.pdf`,
          content: pdfBuffer,
          contentType: 'application/pdf'
        });
        logEntry.format = 'pdf';
        logEntry.fileName = `${schedule.reportType}_${dateStr}.pdf`;
        logEntry.fileSize = pdfBuffer.length;
      }

      if (schedule.docFormat.csv) {
        console.log(`📄 Generating CSV...`);
        const csvContent = await this.generateCSV(schedule.reportType, reportData);
        attachments.push({
          filename: `${schedule.reportType}_${dateStr}.csv`,
          content: csvContent,
          contentType: 'text/csv'
        });
        logEntry.format = 'csv';
        logEntry.fileName = `${schedule.reportType}_${dateStr}.csv`;
        logEntry.fileSize = Buffer.byteLength(csvContent);
      }

      if (schedule.docFormat.excel) {
        console.log(`📄 Generating Excel...`);
        const excelBuffer = await this.generateExcel(schedule.reportType, reportData);
        attachments.push({
          filename: `${schedule.reportType}_${dateStr}.xlsx`,
          content: excelBuffer,
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        logEntry.format = 'excel';
        logEntry.fileName = `${schedule.reportType}_${dateStr}.xlsx`;
        logEntry.fileSize = excelBuffer.length;
      }

      // Send emails — pass runtimeFilters so sendReportEmails has the correct dates
      const emailResults = await this.sendReportEmails(schedule, attachments, reportData, runtimeFilters);

      logEntry.emailsSent = emailResults.sent || [];
      logEntry.emailStatus = emailResults.sent.length > 0 ? 'sent' : 'failed';

      if (emailResults.errors.length > 0) {
        logEntry.emailError = emailResults.errors.join('; ');
        logEntry.status = 'failed';
      } else {
        logEntry.status = 'success';
      }

      const executionTime = Date.now() - startTime;
      logEntry.executionTime = executionTime;

      // Update schedule's last executed time and execution count
      await ReportScheduleConfig.findByIdAndUpdate(schedule._id, {
        lastExecuted: new Date(),
        nextScheduledAt: this.calculateNextExecution(schedule.frequency),
        executionCount: (schedule.executionCount || 0) + 1
      });

      console.log(`✅ Schedule executed successfully: ${schedule.name} (${executionTime}ms)`);

    } catch (error) {
      console.error(`❌ Error executing schedule ${schedule.scheduleId}:`, error);

      logEntry.status = 'failed';
      logEntry.errorMessage = error.message;
      logEntry.errorStack = error.stack;
      logEntry.executionTime = Date.now() - startTime;

      // Retry logic (max 3 retries)
      if (logEntry.retryCount < 3) {
        logEntry.retryCount += 1;
        logEntry.isRetry = true;

        setTimeout(() => {
          console.log(`🔄 Retrying schedule ${schedule.scheduleId} (attempt ${logEntry.retryCount + 1}/3)`);
          this.executeSchedule(schedule, triggerFrequency).catch(err => {
            console.error(`🔥 Retry failed for ${schedule.scheduleId}:`, err);
          });
        }, 5 * 60 * 1000); // Retry after 5 minutes
      }
    } finally {
      await logEntry.save();
    }
  }

  /**
   * Payment Transaction Report files, in the formats the schedule asks for, built by the same services
   * as the report page (Excel: transactionsExport, CSV / PDF: transactionsReportExport).
   * Report Config templates picked on the schedule apply to all three; report-section templates
   * (Key insights, Transaction trend ...) only to the PDF. With none picked, Excel is the
   * full transactions export and CSV / PDF use the report's Default template, like the page does.
   * Returns { excelContent?, csvContent?, pdfContent?, recordCount, summary }
   */
  async generateTransactionReportFiles(filters, docFormat = {}) {
    try {
      const transactionsExportService = require('../../services/transactionsExport.service');
      const files = { recordCount: 0, summary: {} };

      if (docFormat.excel) {
        const excel = await this.generateExcelUsingViewService('payment-transactions', filters);
        files.excelContent = excel.excelContent;
        files.recordCount = excel.recordCount;
      }

      if (docFormat.csv || docFormat.pdf) {
        const reportExportService = require('../../services/transactionsReportExport.service');
        const pageFilters = transactionsExportService.buildScheduleFilters(filters);
        const templates = await reportExportService.resolveTemplates({ templateCodes: filters.templateCodes });

        if (docFormat.csv) {
          const chunks = [];
          const sink = new Writable({
            write(chunk, encoding, done) {
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
              done();
            }
          });
          await reportExportService.writeCsv(pageFilters, templates, sink);
          files.csvContent = Buffer.concat(chunks);
        }
        if (docFormat.pdf) {
          // The PDF can also carry report sections (Key insights, Transaction trend ...); CSV and Excel cannot.
          const pdf = await reportExportService.resolvePdfTemplates({ templateCodes: filters.templateCodes });
          const { buffer } = await reportExportService.buildPdf(pageFilters, pdf.templates, 'createdAt', -1, pdf.sections);
          files.pdfContent = buffer;
        }
        if (!docFormat.excel) files.recordCount = await transactionsExportService.countTransactions(pageFilters);
      }
      return files;
    } catch (error) {
      console.error('Error generating Payment Transaction Report files:', error);
      throw new Error(`Failed to generate the Payment Transaction Report files: ${error.message}`);
    }
  }

  /**
   * Generate Excel using the SAME service as the Payments > Transactions page export.
   * Returns { excelContent: Buffer, recordCount: number, summary: object }
   */
  async generateExcelUsingViewService(reportType, filters) {
    switch (reportType) {
      case 'payment-transactions': {
        const transactionsExportService = require('../../services/transactionsExport.service');
        const pageFilters = transactionsExportService.buildScheduleFilters(filters);

        // Report Config templates picked on the schedule: one sheet per column set / summary, exactly
        // like the page's Excel export. None picked (or all since removed): the full transactions export.
        const codes = Array.isArray(filters.templateCodes) ? filters.templateCodes.slice(0, 20) : [];
        if (codes.length > 0) {
          const reportTemplateService = require('../../services/reportTemplate.service');
          const templates = (await reportTemplateService.findActiveByCodes('payment-transactions', codes))
            .filter(t => t.kind !== 'section');
          if (templates.length > 0) {
            const { buffer, recordCount } = await transactionsExportService.buildTemplatedWorkbookBuffer(pageFilters, templates);
            return { excelContent: buffer, recordCount, summary: {} };
          }
          console.warn(`⚠️ Schedule templates ${codes.join(', ')} are no longer active; sending the full export`);
        }

        const { buffer, recordCount } = await transactionsExportService.buildTransactionsWorkbookBuffer(pageFilters);
        return { excelContent: buffer, recordCount, summary: {} };
      }

      default:
        throw new Error(`generateExcelUsingViewService not implemented for ${reportType}`);
    }
  }

  /**
   * Generate CSV using the SAME service as the view flow.
   * Returns { csvContent: string, recordCount: number, summary: object }
   */
  async generateCSVUsingViewService(reportType, filters) {
    const moment_csv = require('moment-timezone');
    const TZ = 'Asia/Kolkata';

    switch (reportType) {

      // ── Transactions — same as transactions-report.service.js ───────────
      case 'transactions': {
        const mongoose_t = require('mongoose');
        const orders_model = require('../../models/order_model');

        const matchQuery = {};
        if (filters.from_date) matchQuery.createdAt = { ...matchQuery.createdAt, $gte: new Date(moment_csv(filters.from_date).tz(TZ).startOf('day').toISOString()) };
        if (filters.to_date) matchQuery.createdAt = { ...matchQuery.createdAt, $lte: new Date(moment_csv(filters.to_date).tz(TZ).endOf('day').toISOString()) };
        if (filters.status) matchQuery.status = filters.status;
        if (filters.curr_code) matchQuery.curr_code = filters.curr_code;
        if (filters.merchant_id && mongoose_t.Types.ObjectId.isValid(filters.merchant_id))
          matchQuery['merchant.id'] = new mongoose_t.Types.ObjectId(filters.merchant_id);

        const orders_data = await orders_model.aggregate([
          { $match: matchQuery },
          { $addFields: { amount: { $divide: ['$amount', 100] } } },
          { $sort: { _id: -1 } },
          {
            $project: {
              status: 1, curr_code: 1, amount: 1, merchant_order_token: 1,
              customer_first_name: 1, customer_last_name: 1,
              merchant_name: '$merchant.name', createdAt: 1, trans_id: 1, acquirer_name: 1,
              coupon_code: 1,
              payment_method_details_type: '$payment_method_details.type',
              payment_method_details_provider: '$payment_method_details.provider',
              payment_method_details_pay_id: '$payment_method_details.pay_id',
              payment_method_details_mask_vpa_id: '$payment_method_details.upi.mask_vpa',
              fees_details_percent_fees: '$fees_details.percent_fees', fees_details_fixed_fees: '$fees_details.fixed_fees',
              fees_details_total_tdr: '$fees_details.total_tdr', fees_details_tax: '$fees_details.tax',
              acq_fees_details_percent_fees: '$acq_fees_details.percent_fees', acq_fees_details_fixed_fees: '$acq_fees_details.fixed_fees',
              acq_fees_details_total_tdr: '$acq_fees_details.total_tdr', acq_fees_details_tax: '$acq_fees_details.tax',
              message: 1, supplier_message: 1,
              failure_reason_message: { $ifNull: ['$failure_reason.message', '$message'] },
              failure_step: { $ifNull: ['$failure_reason.step', ''] },
              failure_source: { $ifNull: ['$failure_reason.source', ''] },
              mask_email: 1, mask_mobile: 1
            }
          }
        ]).allowDiskUse(true);

        orders_data.forEach(o => {
          o.createdAt = new Date(o.createdAt).toLocaleString('en-IN', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(/\//g, '-').replace(',', '');
        });

        const reports_model = require('../../models/reports');
        const fs = require('fs'), path = require('path');
        const { createObjectCsvWriter } = require('csv-writer');
        const UPLOAD_DIR = path.resolve(__dirname, '../../../uploads');
        if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

        const todayDate = moment_csv().tz(TZ).format('YYYYMMDD');
        const baseName = `${todayDate}${Date.now()}`;
        const filePath = path.join(UPLOAD_DIR, `${baseName}.csv`);

        const csvWriter = createObjectCsvWriter({
          path: filePath, header: [
            { id: 'status', title: 'Status' }, { id: 'curr_code', title: 'Currency' },
            { id: 'amount', title: 'Amount' }, { id: 'merchant_order_token', title: 'Order_ID' },
            { id: 'mask_email', title: 'Customer_Email' }, { id: 'mask_mobile', title: 'Customer_Mobile' },
            { id: 'customer_first_name', title: 'Customer_First_Name' }, { id: 'customer_last_name', title: 'Customer_Last_Name' },
            { id: 'merchant_name', title: 'Merchant_Name' }, { id: 'createdAt', title: 'Created_At' },
            { id: 'trans_id', title: 'Transaction_ID' }, { id: 'acquirer_name', title: 'Acquirer_Name' },
            { id: 'coupon_code', title: 'Coupon_Code' },
            { id: 'payment_method_details_type', title: 'Payment_Method_Details_Type' },
            { id: 'payment_method_details_provider', title: 'Payment_Method_Details_Provider' },
            { id: 'payment_method_details_pay_id', title: 'Acquirer_ID' },
            { id: 'payment_method_details_mask_vpa_id', title: 'UPI_ID' },
            { id: 'fees_details_percent_fees', title: 'Fees_Details_Percent_Fees' },
            { id: 'fees_details_fixed_fees', title: 'Fees_Details_Fixed_Fees' },
            { id: 'fees_details_total_tdr', title: 'Fees_Details_Total_TDR' },
            { id: 'fees_details_tax', title: 'Fees_Details_Tax' },
            { id: 'acq_fees_details_percent_fees', title: 'Acq_Fees_Details_Percent_Fees' },
            { id: 'acq_fees_details_fixed_fees', title: 'Acq_Fees_Details_Fixed_Fees' },
            { id: 'acq_fees_details_total_tdr', title: 'Acq_Fees_Details_Total_TDR' },
            { id: 'acq_fees_details_tax', title: 'Acq_Fees_Details_Tax' },
            { id: 'message', title: 'Message' }, { id: 'supplier_message', title: 'Supplier_Message' },
            { id: 'failure_reason_message', title: 'Failure_Reason' },
            { id: 'failure_step', title: 'Failure_Step' }, { id: 'failure_source', title: 'Failure_Source' }
          ]
        });

        await csvWriter.writeRecords(JSON.parse(JSON.stringify(orders_data)));

        // Save to reports collection (same as view flow)
        const reportRecord = await new reports_model({ filter: JSON.stringify(filters), channel: 'ADMIN' }).save();
        await reports_model.updateOne({ _id: reportRecord._id }, { $set: { fileName: `${baseName}.csv`, status: 'COMPLETED' } });

        const csvContent = fs.readFileSync(filePath);
        return { csvContent, recordCount: orders_data.length, summary: {} };
      }

      // ── Order Transaction — same as order-transaction-report.service.js ─
      case 'order-transaction': {
        const orderTxnService = require('../services/order-transaction-report.service');
        const orderTxnModel = require('../../models/order_transaction_reports');
        const fs_o = require('fs');
        const path_o = require('path');
        const UPLOAD_DIR_O = path_o.resolve(__dirname, '../../../uploads');

        // Create a DB record and wait for the service to complete synchronously
        const reportRecord = await new orderTxnModel({ filter: JSON.stringify(filters), channel: 'ADMIN' }).save();

        // Run generation synchronously (it writes file + updates DB record)
        await orderTxnService.generateOrderTransactionReport({ ...filters, id: reportRecord._id });

        // Read back the updated record to get fileName
        const savedRecord = await orderTxnModel.findById(reportRecord._id).lean();
        if (!savedRecord?.fileName || savedRecord.status !== 'COMPLETED') {
          throw new Error('Order transaction CSV generation failed');
        }
        const genFilePath = path_o.join(UPLOAD_DIR_O, savedRecord.fileName);
        const csvContent = fs_o.existsSync(genFilePath) ? fs_o.readFileSync(genFilePath) : Buffer.from('');
        return { csvContent, recordCount: 0, summary: {} };
      }

      // ── Recon Transaction — same as /api/reports/view/recon-transaction/download ─
      case 'recon-transaction': {
        const mongoose_r = require('mongoose');
        const reconModel = require('../../models/recon_mrt_transactions');

        const q = {};
        if (filters.transaction_id) q.transaction_id = new RegExp(String(filters.transaction_id).trim(), 'i');
        if (filters.mid) q.mid = new RegExp(String(filters.mid).trim(), 'i');
        if (filters.terminal_id) q.terminal_id = new RegExp(String(filters.terminal_id).trim(), 'i');
        if (filters.merchant_token) q.merchant_token = new RegExp(String(filters.merchant_token).trim(), 'i');
        if (filters.from_date || filters.to_date) {
          q.createdAt = {};
          if (filters.from_date) q.createdAt.$gte = new Date(moment_csv(filters.from_date).tz(TZ).startOf('day').toISOString());
          if (filters.to_date) q.createdAt.$lte = new Date(moment_csv(filters.to_date).tz(TZ).endOf('day').toISOString());
        }

        const items = await reconModel.find(q).sort({ createdAt: -1, _id: -1 }).lean();

        const headers = ['Transaction ID', 'MID', 'Terminal ID', 'Merchant Token', 'Amount', 'Currency', 'Redeem Points', 'Redeem Amount', 'Status Code', 'Status', 'Transaction DateTime', 'Created Date'];
        const esc = v => { if (v == null || String(v).trim() === '') return '-'; const s = String(v); return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s; };

        const csvRows = [headers.join(',')];
        items.forEach(row => csvRows.push([
          esc(row.transaction_id), esc(row.mid), esc(row.terminal_id), esc(row.merchant_token),
          esc(row.amount != null ? row.amount / 100 : 0), esc(row.currency),
          esc(row.redeem_point ?? 0), esc(row.redeem_amount != null ? row.redeem_amount / 100 : 0),
          esc(row.status_code), esc(row.status),
          esc(row.txn_datetime ? moment_csv(row.txn_datetime).tz(TZ).format('DD/MM/YYYY HH:mm:ss') : '-'),
          esc(row.createdAt ? moment_csv(row.createdAt).tz(TZ).format('DD/MM/YYYY HH:mm:ss') : '-')
        ].join(',')));

        return { csvContent: csvRows.join('\n'), recordCount: items.length, summary: {} };
      }

      default:
        throw new Error(`generateCSVUsingViewService not implemented for ${reportType}`);
    }
  }


  async generatePDF(reportType, reportData, filters) {
    try {
      console.log(`📄 Generating ${reportType} PDF...`);

      switch (reportType) {
        case 'funnel':
          return await this.generateFunnelReportPDF(reportData, filters);

        case 'enbd-eod':
          return await this.generateEnbdEodReportPDF(reportData, filters);

        case 'recon-txn-compare':
          return await this.generateReconTxnComparePDF(reportData, filters);

        case 'summary':
          return await this.generateSummaryReportPDF(reportData, filters);

        default:
          throw new Error(`PDF generation not implemented for report type: ${reportType}`);
      }
    } catch (error) {
      console.error(`❌ PDF generation failed for ${reportType}:`, error);
      throw error;
    }
  }

  /**
   * Generate Funnel Report PDF — uses the SAME branded design as the
   * manual export (exportFunnelReportPdf in base.controller.js).
   * Calls funnelReportPdfHelper which proxies to that controller.
   */
  async generateFunnelReportPDF(reportData, filters) {
    try {
      const { generateFunnelReportPdfBuffer } = require('../../utils/funnelReportPdfHelper');

      // Build the query the same way exportFunnelReportPdf expects it
      const query = {
        from_date: filters.from_date || reportData?.from_date || '',
        to_date: filters.to_date || reportData?.to_date || '',
        merchant_id: filters.merchant_id || '',
        acquirer_id: filters.acquirer_id || '',
        payment_type: filters.payment_type || '',
        curr_code: filters.curr_code || ''
      };

      const { buffer } = await generateFunnelReportPdfBuffer(query);
      return buffer;

    } catch (error) {
      console.error('Error generating funnel report PDF:', error);
      throw new Error(`Funnel PDF generation failed: ${error.message}`);
    }
  }

  computeEnbdGrandTotal(rows) {
    if (!rows.length) return null;

    const grandTotal = {
      terminal_name: 'Grand Total',
      totalAmount: 0,
      capturedAmount: 0,
      successPercent: 0,
      totalTxn: 0,
      capturedTxn: 0
    };

    for (const row of rows) {
      grandTotal.totalAmount += Number(row.totalAmount || 0);
      grandTotal.capturedAmount += Number(row.capturedAmount || 0);
      grandTotal.totalTxn += Number(row.totalTxn || 0);
      grandTotal.capturedTxn += Number(row.capturedTxn || 0);
    }

    grandTotal.successPercent = grandTotal.totalTxn > 0
      ? +((grandTotal.capturedTxn / grandTotal.totalTxn) * 100).toFixed(1)
      : 0;

    return grandTotal;
  }

  escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  formatEnbdAmount(value) {
    return Number(value || 0).toLocaleString('en-AE', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    });
  }

  enbdRateColor(percent) {
    if (percent >= 95) return '#16a34a';
    if (percent >= 85) return '#d97706';
    return '#dc2626';
  }

  enbdPaymentLabel(paymentType) {
    const labels = {
      CARD: 'Cash',
      'Points + CARD': 'Cash+Points',
      Points: 'Points',
      EMI: 'EMI',
      POINT_TO_POINT: 'Point to Point',
      Unknown: 'Unknown'
    };
    return labels[paymentType] || paymentType || 'Unknown';
  }

  enbdPaymentColor(paymentType) {
    const colors = {
      CARD: '#2563eb',
      'Points + CARD': '#059669',
      Points: '#7c3aed',
      EMI: '#d97706',
      POINT_TO_POINT: '#0891b2',
      Unknown: '#9ca3af'
    };
    return colors[paymentType] || '#9ca3af';
  }

  formatEnbdDateRange(filters) {
    const from = filters.from_date || moment().tz('Asia/Kolkata').format('YYYY-MM-DD');
    const to = filters.to_date || from;
    const fromLabel = moment(from, 'YYYY-MM-DD').format('DD MMM YYYY');
    const toLabel = moment(to, 'YYYY-MM-DD').format('DD MMM YYYY');
    return fromLabel === toLabel ? fromLabel : `${fromLabel} - ${toLabel}`;
  }

  buildEnbdEodHtml(data, filters) {
    const cards = data?.cards || {};
    const rows = Array.isArray(data?.rows) ? data.rows : [];
    const paymentMethods = Array.isArray(data?.paymentMethods) ? data.paymentMethods : [];
    const grandTotal = this.computeEnbdGrandTotal(rows);
    const esc = value => this.escapeHtml(value);
    const fmt = value => this.formatEnbdAmount(value);
    const dateRange = this.formatEnbdDateRange(filters);
    const volByValue = cards.totalAmount > 0 ? ((cards.capturedAmount / cards.totalAmount) * 100).toFixed(1) : '0.0';

    const dataRows = rows.map(row => {
      const rate = Number(row.successPercent || 0);
      const rateColor = this.enbdRateColor(rate);
      const rateCell = row.totalTxn > 0
        ? `<div class="rate-wrap"><div class="bar-track"><div class="bar-fill" style="width:${rate}%;background:${rateColor}"></div></div><span style="color:${rateColor};font-weight:700">${rate}%</span></div>`
        : '<span style="color:#d1d5db">0%</span>';

      return `<tr>
        <td class="terminal">${esc(row.terminal_name)}</td>
        <td class="num">${Number(row.totalTxn || 0).toLocaleString()}</td>
        <td class="num captured">${Number(row.capturedTxn || 0).toLocaleString()}</td>
        <td class="amount">${row.capturedAmount > 0 ? `AED ${esc(fmt(row.capturedAmount))}` : '&mdash;'}</td>
        <td class="rate">${rateCell}</td>
      </tr>`;
    }).join('');

    const grandTotalRow = grandTotal ? `<tr class="grand-total">
      <td>Grand Total</td>
      <td class="num muted">${grandTotal.totalTxn.toLocaleString()}</td>
      <td class="num gold">${grandTotal.capturedTxn.toLocaleString()}</td>
      <td class="amount gold">AED ${esc(fmt(grandTotal.capturedAmount))}</td>
      <td class="rate"><span>${grandTotal.successPercent}%</span></td>
    </tr>` : '';

    const paymentMethodItems = paymentMethods.map(method => {
      const color = this.enbdPaymentColor(method.payment_type);
      const rate = Number(method.captureRate || 0);
      const rateColor = this.enbdRateColor(rate);

      return `<div class="pm-item">
        <div class="pm-line">
          <span class="pm-dot" style="background:${esc(color)}"></span>
          <span class="pm-label">${esc(this.enbdPaymentLabel(method.payment_type))}</span>
          <span class="pm-frac">${Number(method.capturedTxn || 0)}/${Number(method.totalTxn || 0)}</span>
          <span class="pm-rate" style="color:${rateColor}">${rate}%</span>
        </div>
        <div class="pm-track"><div class="pm-fill" style="width:${rate}%;background:${rate === 0 ? '#e5e7eb' : esc(color)}"></div></div>
        <div class="pm-sub">AED ${esc(fmt(method.totalAmount))} attempted &middot; AED ${esc(fmt(method.capturedAmount))} captured</div>
      </div>`;
    }).join('');

    const emptyRow = rows.length ? '' : '<tr><td colspan="5" class="empty">No transactions found for this period.</td></tr>';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <title>ENBD EOD Report - ${esc(dateRange)}</title>
  <style>
    @page { size: A4 landscape; margin: 12mm 14mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: Arial, sans-serif; font-size: 10px; color: #111827; background: #fff; }
    .header { display: flex; justify-content: space-between; align-items: center; padding-bottom: 10px; border-bottom: 2px solid #1d8de8; margin-bottom: 12px; }
    .brand { font-size: 22px; font-weight: 800; color: #1d8de8; }
    .brand span { color: #2db44b; }
    .meta { text-align: right; }
    .title { font-size: 14px; font-weight: 700; color: #1d8de8; }
    .sub { font-size: 9px; color: #6b7280; margin-top: 3px; }
    .cards { display: flex; gap: 8px; margin-bottom: 12px; }
    .card { flex: 1; border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px 12px; border-top-width: 3px; }
    .volume { border-top-color: #1a2b4a; }
    .success { border-top-color: #16a34a; }
    .cancel { border-top-color: #d97706; }
    .refund { border-top-color: #dc2626; }
    .label { font-size: 7.5px; font-weight: 700; color: #6b7280; letter-spacing: .7px; text-transform: uppercase; margin-bottom: 4px; }
    .value { font-size: 16px; font-weight: 800; margin-bottom: 3px; line-height: 1.1; }
    .value.navy { color: #1a2b4a; font-size: 14px; }
    .value.green { color: #16a34a; }
    .value.amber { color: #d97706; }
    .value.red { color: #dc2626; }
    .card-sub { font-size: 8px; color: #6b7280; margin-top: 2px; }
    .card-sub2 { font-size: 7.5px; color: #9ca3af; margin-top: 2px; }
    .content { display: flex; gap: 12px; align-items: flex-start; }
    .main { flex: 1; min-width: 0; }
    .side { width: 248px; flex-shrink: 0; }
    .section-title { font-size: 9px; font-weight: 700; color: #6b7280; letter-spacing: .5px; text-transform: uppercase; margin-bottom: 6px; padding-bottom: 4px; border-bottom: 1px solid #e5e7eb; }
    table { width: 100%; border-collapse: collapse; }
    th { background: #1a2b4a; color: white; font-size: 8.5px; font-weight: 700; padding: 7px 8px; text-align: left; }
    th.right { text-align: right; }
    td { padding: 7px 8px; font-size: 9px; border-bottom: 1px solid #f3f4f6; vertical-align: middle; }
    tr:nth-child(even) td { background: #f9fafb; }
    td.terminal { font-weight: 600; }
    td.num, td.amount, td.rate { text-align: right; }
    td.captured { color: #16a34a; font-weight: 700; }
    td.amount { color: #1a2b4a; font-weight: 600; }
    .rate-wrap { display: flex; align-items: center; gap: 5px; justify-content: flex-end; }
    .bar-track { flex: 1; max-width: 65px; height: 5px; background: #e5e7eb; border-radius: 3px; overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 3px; }
    .grand-total td { background: #1a2b4a !important; color: white !important; font-weight: 700; }
    .grand-total .muted { color: rgba(255,255,255,.65) !important; }
    .grand-total .gold { color: #fbbf24 !important; }
    .pm-panel { border: 1px solid #e5e7eb; border-radius: 6px; overflow: hidden; }
    .pm-head { background: #f9fafb; padding: 7px 10px; font-size: 8.5px; font-weight: 700; color: #6b7280; letter-spacing: .5px; text-transform: uppercase; border-bottom: 1px solid #e5e7eb; }
    .pm-list { padding: 8px 10px; display: flex; flex-direction: column; gap: 10px; }
    .pm-line { display: flex; align-items: center; gap: 5px; margin-bottom: 4px; }
    .pm-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
    .pm-label { flex: 1; font-size: 9px; font-weight: 600; }
    .pm-frac { font-size: 8px; color: #6b7280; }
    .pm-rate { font-size: 9px; font-weight: 700; min-width: 30px; text-align: right; }
    .pm-track { height: 4px; background: #f3f4f6; border-radius: 2px; overflow: hidden; margin-bottom: 3px; }
    .pm-fill { height: 100%; border-radius: 2px; }
    .pm-sub { font-size: 7.5px; color: #9ca3af; }
    .empty { text-align: center; color: #9ca3af; padding: 20px; }
    @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand">Ve<span>Pay</span></div>
    <div class="meta">
      <div class="title">ENBD EOD Report</div>
      <div class="sub">${esc(dateRange)} &middot; Currency: AED &middot; ${esc(cards.totalTxn || 0)} total requests</div>
    </div>
  </div>
  <div class="cards">
    <div class="card volume"><div class="label">Captured Volume</div><div class="value navy">AED ${esc(fmt(cards.capturedAmount))}</div><div class="card-sub">of AED ${esc(fmt(cards.totalAmount))} attempted</div><div class="card-sub2">${volByValue}% by value &middot; ${esc(cards.successPercent || 0)}% by txn count</div></div>
    <div class="card success"><div class="label">Success Rate</div><div class="value green">${esc(cards.successPercent || 0)}%</div><div class="card-sub">${esc(cards.capturedTxn || 0)} of ${esc(cards.totalTxn || 0)} transactions</div></div>
    <div class="card cancel"><div class="label">Cancellations</div><div class="value amber">${esc(cards.droppedTxn || 0)}</div><div class="card-sub">${esc(cards.droppedPercent || 0)}% of requests</div></div>
    <div class="card refund"><div class="label">Refunds</div><div class="value red">${esc(cards.refundedTxn || 0)}</div><div class="card-sub">${esc(cards.refundedPercent || 0)}% of requests</div></div>
  </div>
  <div class="content">
    <div class="main">
      <div class="section-title">Merchant Capture Breakdown - Attempted vs Captured</div>
      <table>
        <thead><tr><th>Terminal</th><th class="right">ATM Txns</th><th class="right">Cap Txns</th><th class="right">AED Captured</th><th class="right">Capture Rate</th></tr></thead>
        <tbody>${dataRows}${grandTotalRow}${emptyRow}</tbody>
      </table>
    </div>
    <div class="side">
      <div class="section-title">Payment Method - Capture Rate</div>
      <div class="pm-panel"><div class="pm-head">Payment Method - Capture Rate</div><div class="pm-list">${paymentMethodItems}</div></div>
    </div>
  </div>
</body>
</html>`;
  }

  async generateEnbdEodReportPDF(reportData, filters) {
    try {
      const puppeteer = require('puppeteer');
      const html = this.buildEnbdEodHtml(reportData, filters);
      const launchOptions = {
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu']
      };

      if (process.env.CHROMIUM_PATH) {
        launchOptions.executablePath = process.env.CHROMIUM_PATH;
      }

      const browser = await puppeteer.launch(launchOptions);
      try {
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: 'networkidle0' });
        return await page.pdf({
          format: 'A4',
          landscape: true,
          printBackground: true,
          margin: { top: '12mm', right: '14mm', bottom: '12mm', left: '14mm' }
        });
      } finally {
        await browser.close();
      }
    } catch (error) {
      console.error('Error generating ENBD EOD report PDF:', error);
      throw new Error(`ENBD EOD PDF generation failed: ${error.message}`);
    }
  }

  /**
   * ENBD Recon Transaction Compare PDF — the same branded report as the on-screen
   * Download PDF (see utils/reconCompareReportPdfHelper.js).
   */
  async generateReconTxnComparePDF(reportData, filters) {
    try {
      const { generateReconCompareReportPdfBuffer } = require('../utils/reconCompareReportPdfHelper');
      const rows = Array.isArray(reportData) ? reportData : (reportData.records || []);

      return await generateReconCompareReportPdfBuffer(rows, {
        fromDate: filters.from_date,
        toDate: filters.to_date
      });
    } catch (error) {
      console.error('Error generating ENBD Recon Transaction Compare PDF:', error);
      throw new Error(`ENBD Recon Transaction Compare PDF generation failed: ${error.message}`);
    }
  }

  /**
   * Generate CSV based on report type - All CSV generation handled here
   */
  async generateCSV(reportType, reportData) {
    try {
      console.log(`📄 Generating ${reportType} CSV...`);

      switch (reportType) {
        case 'funnel':
          return this.generateFunnelReportCSV(reportData);

        case 'recon-txn-compare': {
          const { buildReconTxnCompareCsv } = require('../../controllers/base.controller');
          const rows = Array.isArray(reportData) ? reportData : (reportData.records || []);
          return buildReconTxnCompareCsv(rows);
        }

        case 'transactions': {
          // Use the existing transactions-report service for consistent output
          const txnService = require('../services/transactions-report.service');
          const moment_txn = require('moment-timezone');
          const TZ = 'Asia/Kolkata';

          const records = Array.isArray(reportData) ? reportData : (reportData.records || []);
          if (!records.length) return '';

          const headers = [
            'Status', 'Currency', 'Amount', 'Order_ID', 'Customer_Email', 'Customer_Mobile',
            'Customer_First_Name', 'Customer_Last_Name', 'Merchant_Name', 'Created_At',
            'Transaction_ID', 'Acquirer_Name', 'Coupon_Code', 'Payment_Method_Details_Type',
            'Payment_Method_Details_Provider', 'Acquirer_ID', 'UPI_ID',
            'Fees_Details_Percent_Fees', 'Fees_Details_Fixed_Fees', 'Fees_Details_Total_TDR', 'Fees_Details_Tax',
            'Acq_Fees_Details_Percent_Fees', 'Acq_Fees_Details_Fixed_Fees', 'Acq_Fees_Details_Total_TDR', 'Acq_Fees_Details_Tax',
            'Message', 'Supplier_Message', 'Failure_Reason', 'Failure_Step', 'Failure_Source'
          ];

          const csvRows = [headers.join(',')];
          const esc = v => { if (v == null) return ''; const s = String(v); return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s; };

          records.forEach(r => {
            const createdAt = r.createdAt ? new Date(r.createdAt).toLocaleString('en-IN', { timeZone: TZ }).replace(/\//g, '-').replace(',', '') : '';
            csvRows.push([
              esc(r.status), esc(r.curr_code), esc(r.amount != null ? r.amount / 100 : 0),
              esc(r.merchant_order_token), esc(r.mask_email || r.customer_email),
              esc(r.mask_mobile || r.customer_mobile), esc(r.customer_first_name), esc(r.customer_last_name),
              esc(r.merchant?.name || ''), esc(createdAt), esc(r.trans_id), esc(r.acquirer_name),
              esc(r.coupon_code), esc(r.payment_method_details?.type), esc(r.payment_method_details?.provider),
              esc(r.payment_method_details?.pay_id), esc(r.payment_method_details?.upi?.mask_vpa),
              esc(r.fees_details?.percent_fees), esc(r.fees_details?.fixed_fees), esc(r.fees_details?.total_tdr), esc(r.fees_details?.tax),
              esc(r.acq_fees_details?.percent_fees), esc(r.acq_fees_details?.fixed_fees), esc(r.acq_fees_details?.total_tdr), esc(r.acq_fees_details?.tax),
              esc(r.message), esc(r.supplier_message),
              esc(r.failure_reason?.message || r.message), esc(r.failure_reason?.step || ''), esc(r.failure_reason?.source || '')
            ].join(','));
          });
          return csvRows.join('\n');
        }

        case 'order-transaction': {
          // reportData is the records array from fetchData
          const moment = require('moment-timezone');
          const TIMEZONE = 'Asia/Kolkata';
          const SKIP_KEYS = new Set(['__v']);
          const DIVIDE_BY_100 = new Set(['amount', 'prev_amount']);

          function isObjectId(v) {
            return v != null && typeof v === 'object' && (v._bsontype === 'ObjectId' || (v.constructor && v.constructor.name === 'ObjectId'));
          }
          function flattenArr(arr) {
            if (!arr || !arr.length) return '';
            return arr.map(item => {
              if (item === null || item === undefined) return '';
              if (item instanceof Date) return moment(item).tz(TIMEZONE).format('DD/MM/YYYY HH:mm:ss');
              if (Array.isArray(item)) return JSON.stringify(item);
              if (typeof item === 'object') return JSON.stringify(flattenDoc(item));
              return String(item);
            }).join(' | ');
          }
          function flattenDoc(doc, prefix = '', result = {}) {
            if (!doc || typeof doc !== 'object') return result;
            for (const [key, value] of Object.entries(doc)) {
              if (SKIP_KEYS.has(key)) continue;
              const fullKey = prefix ? `${prefix}.${key}` : key;
              if (value === null || value === undefined) { result[fullKey] = ''; }
              else if (value instanceof Date) { result[fullKey] = moment(value).tz(TIMEZONE).format('DD/MM/YYYY HH:mm:ss'); }
              else if (Buffer.isBuffer(value)) { result[fullKey] = value.toString('hex'); }
              else if (Array.isArray(value)) { result[fullKey] = flattenArr(value); }
              else if (isObjectId(value)) { result[fullKey] = String(value); }
              else if (typeof value === 'object') { flattenDoc(value, fullKey, result); }
              else { result[fullKey] = (DIVIDE_BY_100.has(key) && typeof value === 'number') ? value / 100 : value; }
            }
            return result;
          }

          const records = Array.isArray(reportData) ? reportData : (reportData.records || []);
          if (!records.length) return '';

          const flattenedRows = records.map(r => flattenDoc(r));
          const keySet = new Set();
          for (const row of flattenedRows) for (const k of Object.keys(row)) keySet.add(k);
          ['trans_id', 'merchant_order_token'].forEach(k => keySet.delete(k));
          const allKeys = ['trans_id', 'merchant_order_token', ...keySet];

          const toHeader = k => k.replace(/\./g, ' ').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
          const csvRows = [allKeys.map(toHeader).join(',')];
          for (const row of flattenedRows) {
            csvRows.push(allKeys.map(k => {
              const v = row[k] !== undefined ? row[k] : '';
              const s = String(v);
              return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
            }).join(','));
          }
          return csvRows.join('\n');
        }

        case 'recon-transaction': {
          const items = Array.isArray(reportData) ? reportData : (reportData.records || []);
          if (!items.length) return '';
          const headers = [
            'Transaction ID', 'MID', 'Terminal ID', 'Merchant Token', 'Amount', 'Currency',
            'Redeem Points', 'Redeem Amount', 'Status Code', 'Status', 'Transaction DateTime', 'Created Date'
          ];

          const esc = (v) => {
            if (v == null || String(v).trim() === '') return '-';
            const s = String(v);
            return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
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
              esc(row.txn_datetime ? row.txn_datetime : ''),
              esc(row.createdAt ? row.createdAt : '')
            ].join(','));
          });

          return csvRows.join('\n');
        }

        // Add other report types here as needed
        default:
          throw new Error(`CSV generation not implemented for report type: ${reportType}`);
      }
    } catch (error) {
      console.error(`❌ CSV generation failed for ${reportType}:`, error);
      throw error;
    }
  }

  /**
   * Generate Funnel Report CSV
   */
  generateFunnelReportCSV(reportData) {
    try {
      const lines = [];

      // CSV Headers
      lines.push('Report Type,Funnel Report');
      lines.push(`Date Range,${reportData.from_date} to ${reportData.to_date}`);
      lines.push(`Generated,${moment().format('DD MMM YYYY HH:mm:ss')}`);
      lines.push('');

      // Summary Section
      lines.push('SUMMARY');
      if (reportData.summary) {
        lines.push(`Total Transactions,${reportData.summary.totalTransactions || 0}`);
        lines.push(`Total Transaction Amount,${reportData.summary.totalTransactionAmount || 0}`);
        lines.push(`Settled Transaction Count,${reportData.summary.settledTransactionCount || 0}`);
        lines.push(`Settled Transaction Amount,${reportData.summary.settledTransactionAmount || 0}`);
      }
      lines.push('');

      // Status Metrics Section
      lines.push('STATUS METRICS');
      lines.push('Status,Status Name,Transaction Count,Transaction Amount');

      if (reportData.statusMetrics && Array.isArray(reportData.statusMetrics)) {
        reportData.statusMetrics.forEach(metric => {
          const status = metric.status || '';
          const statusName = metric.statusName || metric.status || '';
          const count = metric.totalTransactionCount || 0;
          const amount = metric.totalTransactionAmount || 0;
          lines.push(`${status},${statusName},${count},${amount}`);
        });
      }

      lines.push('');

      // Failure Reason Metrics Section
      if (reportData.failureReasonMetrics && reportData.failureReasonMetrics.length > 0) {
        lines.push('FAILURE REASON METRICS');
        lines.push('Failure Reason,Transaction Count,Transaction Amount');

        reportData.failureReasonMetrics.forEach(metric => {
          const reason = (metric.failureReason || 'UNKNOWN').replace(/,/g, ';'); // Escape commas
          const count = metric.totalTransactionCount || 0;
          const amount = metric.totalTransactionAmount || 0;
          lines.push(`"${reason}",${count},${amount}`);
        });
      }

      return lines.join('\n');

    } catch (error) {
      console.error('Error generating funnel CSV:', error);
      throw new Error(`CSV generation failed: ${error.message}`);
    }
  }

  /**
   * Generate Excel based on report type - All Excel generation handled here
   */
  async generateExcel(reportType, reportData) {
    try {
      console.log(`📄 Generating ${reportType} Excel...`);

      switch (reportType) {
        case 'funnel':
          return await this.generateFunnelReportExcel(reportData);

        // Add other report types here as needed
        default:
          throw new Error(`Excel generation not implemented for report type: ${reportType}`);
      }
    } catch (error) {
      console.error(`❌ Excel generation failed for ${reportType}:`, error);
      throw error;
    }
  }

  /**
   * Generate Funnel Report Excel using ExcelJS
   */
  async generateFunnelReportExcel(reportData) {
    try {
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Funnel Report');

      // Title
      worksheet.mergeCells('A1:D1');
      worksheet.getCell('A1').value = 'Funnel Report';
      worksheet.getCell('A1').font = { size: 16, bold: true, color: { argb: 'FF667eea' } };
      worksheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(1).height = 30;

      // Date Range
      worksheet.mergeCells('A2:D2');
      worksheet.getCell('A2').value = `Date Range: ${reportData.from_date} to ${reportData.to_date}`;
      worksheet.getCell('A2').alignment = { horizontal: 'center' };
      worksheet.getCell('A2').font = { size: 12 };

      // Generated timestamp
      worksheet.mergeCells('A3:D3');
      worksheet.getCell('A3').value = `Generated: ${moment().format('DD MMM YYYY, HH:mm:ss')}`;
      worksheet.getCell('A3').alignment = { horizontal: 'center' };
      worksheet.getCell('A3').font = { size: 10, italic: true };

      worksheet.addRow([]);

      // Summary Section
      worksheet.addRow(['SUMMARY']).font = { bold: true, size: 14, color: { argb: 'FF667eea' } };

      if (reportData.summary) {
        worksheet.addRow(['Metric', 'Value']);
        const summaryHeaderRow = worksheet.lastRow;
        summaryHeaderRow.font = { bold: true };
        summaryHeaderRow.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFE0E7FF' }
        };

        worksheet.addRow(['Total Transactions', reportData.summary.totalTransactions || 0]);
        worksheet.addRow(['Total Transaction Amount', reportData.summary.totalTransactionAmount || 0]);
        worksheet.addRow(['Settled Transaction Count', reportData.summary.settledTransactionCount || 0]);
        worksheet.addRow(['Settled Transaction Amount', reportData.summary.settledTransactionAmount || 0]);
      }

      worksheet.addRow([]);

      // Status Metrics Section
      worksheet.addRow(['STATUS METRICS']).font = { bold: true, size: 14, color: { argb: 'FF667eea' } };

      const statusHeaders = ['Status', 'Status Name', 'Transaction Count', 'Transaction Amount'];
      worksheet.addRow(statusHeaders);
      const statusHeaderRow = worksheet.lastRow;
      statusHeaderRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      statusHeaderRow.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF667eea' }
      };

      if (reportData.statusMetrics && Array.isArray(reportData.statusMetrics)) {
        reportData.statusMetrics.forEach(metric => {
          worksheet.addRow([
            metric.status,
            metric.statusName,
            metric.totalTransactionCount,
            metric.totalTransactionAmount
          ]);
        });
      }

      worksheet.addRow([]);

      // Failure Reason Metrics Section
      if (reportData.failureReasonMetrics && reportData.failureReasonMetrics.length > 0) {
        worksheet.addRow(['FAILURE REASON METRICS']).font = { bold: true, size: 14, color: { argb: 'FF667eea' } };

        const failureHeaders = ['Failure Reason', 'Transaction Count', 'Transaction Amount'];
        worksheet.addRow(failureHeaders);
        const failureHeaderRow = worksheet.lastRow;
        failureHeaderRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        failureHeaderRow.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FF667eea' }
        };

        reportData.failureReasonMetrics.forEach(metric => {
          worksheet.addRow([
            metric.failureReason,
            metric.totalTransactionCount,
            metric.totalTransactionAmount
          ]);
        });
      }

      // Auto-fit columns
      worksheet.columns.forEach(column => {
        let maxLength = 0;
        column.eachCell({ includeEmpty: true }, cell => {
          const columnLength = cell.value ? cell.value.toString().length : 10;
          if (columnLength > maxLength) {
            maxLength = columnLength;
          }
        });
        column.width = maxLength < 10 ? 10 : (maxLength > 50 ? 50 : maxLength + 2);
      });

      // Add borders to all cells with data
      worksheet.eachRow((row, rowNumber) => {
        row.eachCell((cell) => {
          if (cell.value) {
            cell.border = {
              top: { style: 'thin' },
              left: { style: 'thin' },
              bottom: { style: 'thin' },
              right: { style: 'thin' }
            };
          }
        });
      });

      // Generate buffer
      const buffer = await workbook.xlsx.writeBuffer();
      return buffer;

    } catch (error) {
      console.error('Error generating funnel Excel:', error);
      throw new Error(`Excel generation failed: ${error.message}`);
    }
  }

  /**
   * Earliest next run across every enabled frequency job (the same jobs scheduleReport starts),
   * in the schedule's timezone. cron-parser handles steps, ranges and lists (e.g. "0 *\/6 * * *").
   */
  calculateNextExecution(frequency) {
    const tz = frequency?.timezone || 'Asia/Kolkata';
    const now = new Date();
    const times = this.getEnabledFrequencyJobs(frequency)
      .map(job => {
        try {
          return cronParser.parseExpression(job.cronExpression, { tz, currentDate: now }).next().getTime();
        } catch {
          return null;
        }
      })
      .filter(t => t !== null);
    return times.length ? new Date(Math.min(...times)) : moment().tz(tz).add(1, 'day').toDate();
  }

  /**
   * Send report emails directly via nodemailer using:
   * - SMTP config from the database (smtp_config collection)
   * - Email template from the database (tmp_code = schedule.emailTemplateCode || 'FUNNEL_REPORT_SCHEDULER')
   * No external email service is involved.
   */
  async sendReportEmails(schedule, attachments, reportData, runtimeFilters = {}) {
    const results = { sent: [], failed: 0, errors: [] };

    const recipients = schedule.recipients?.emailIds || [];
    if (recipients.length === 0) {
      results.errors.push('No email recipients configured');
      console.warn('⚠️  No email recipients configured for schedule');
      return results;
    }

    // ── Load SMTP config from DB ─────────────────────────────────────────
    const SMTPConfig = require('../../models/smtp_config');
    const nodemailer = require('nodemailer');
    const smtpConfig = await SMTPConfig.findOne().lean();

    if (!smtpConfig) {
      results.errors.push('No SMTP configuration found in database');
      console.warn('⚠️  No SMTP config in DB. Cannot send emails.');
      return results;
    }

    // ── Load email template from DB ──────────────────────────────────────
    const EmailTemplate = require('../../models/email_template');
    const SiteConfig = require('../../models/site_config');
    const templateCode = schedule.emailTemplateCode || 'FUNNEL_REPORT_SCHEDULER';
    const tpl = await EmailTemplate.findOne({ tmp_code: templateCode }).lean();

    if (!tpl) {
      results.errors.push(`Email template '${templateCode}' not found in database`);
      console.warn(`⚠️  Template ${templateCode} not found.`);
      return results;
    }

    // ── Build template variables — use runtime dates, not stored filters ──
    const summary = reportData?.summary || {};
    const merchantName = schedule.filters?.merchant_name || schedule.name || 'All Merchants';
    const reportDate = moment().format('DD MMM YYYY');
    const from_date = runtimeFilters.from_date || reportData?.from_date || reportDate;
    const to_date = runtimeFilters.to_date || reportData?.to_date || reportDate;
    const dateRange = from_date === to_date ? from_date : `${from_date} to ${to_date}`;

    const templateVars = {
      // camelCase keys (for old templates using {{merchantName}} etc.)
      merchantName,
      reportDate,
      dateRange,
      scheduleId: schedule.scheduleId || '',
      scheduleConfigId: schedule._id ? schedule._id.toString() : '',
      reportType: (schedule.reportType || 'funnel').toUpperCase(),
      scheduleName: schedule.name,
      totalTransactions: (summary.totalTransactions || 0).toLocaleString(),
      totalTransactionAmount: (summary.totalTransactionAmount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      settledTransactionCount: (summary.settledTransactionCount || 0).toLocaleString(),
      settledTransactionAmount: (summary.settledTransactionAmount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      generatedAt: moment().format('YYYY-MM-DD HH:mm:ss'),
      timezone: schedule.frequency?.timezone || 'Asia/Kolkata',
      // UPPER_SNAKE_CASE keys (for templates using {{MERCHANT_NAME}} etc.)
      MERCHANT_NAME: merchantName,
      REPORT_DATE: dateRange,
      DATE_RANGE: dateRange,
      REPORT_TYPE: (schedule.reportType || 'funnel').toUpperCase(),
      SCHEDULE_ID: schedule.scheduleId || '',
      SCHEDULE_NAME: schedule.name,
      TOTAL_TRANSACTIONS: (summary.totalTransactions || 0).toLocaleString(),
      TOTAL_TRANSACTION_AMOUNT: (summary.totalTransactionAmount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      SETTLED_COUNT: (summary.settledTransactionCount || 0).toLocaleString(),
      SETTLED_AMOUNT: (summary.settledTransactionAmount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      GENERATED_AT: moment().format('YYYY-MM-DD HH:mm:ss'),
      TIMEZONE: schedule.frequency?.timezone || 'Asia/Kolkata'
    };

    // Replace {{key}} placeholders in template
    let htmlBody = tpl.tmp_template || '';
    let subject = tpl.subject || `${merchantName} - Funnel Report - ${reportDate}`;

    try {
      const site = await SiteConfig.findOne({}, { name: 1 }).lean();
      if (site?.name) {
        htmlBody = htmlBody.replace(/{{APPLICATION_NAME}}/ig, site.name);
        subject = subject.replace(/{{APPLICATION_NAME}}/ig, site.name);
      }
    } catch (_) { /* non-fatal */ }

    for (const [key, val] of Object.entries(templateVars)) {
      const re = new RegExp(`{{${key}}}`, 'ig');
      htmlBody = htmlBody.replace(re, val);
      subject = subject.replace(re, val);
    }

    // ── Build transporter ────────────────────────────────────────────────
    const transporter = nodemailer.createTransport({
      host: smtpConfig.Server,
      port: parseInt(smtpConfig.PORT) || 587,
      secure: false,
      auth: { user: smtpConfig.User, pass: smtpConfig.Password },
      tls: { rejectUnauthorized: false }
    });

    // ── Send one email to all recipients ─────────────────────────────────
    const mailOptions = {
      from: smtpConfig.from_email || smtpConfig.User,
      to: recipients.join(','),
      bcc: smtpConfig.Bcc || undefined,
      subject,
      html: htmlBody,
      attachments: attachments.map(att => ({
        filename: att.filename,
        content: att.content,      // Buffer from generatePDF/Excel/CSV
        contentType: att.contentType
      }))
    };

    try {
      await transporter.sendMail(mailOptions);
      results.sent = [...recipients];
      console.log(`✉️  Report email sent to: ${recipients.join(', ')}`);
    } catch (error) {
      results.failed = recipients.length;
      results.errors.push(`SMTP send error: ${error.message}`);
      console.error(`❌ Failed to send report email:`, error.message);
    }

    return results;
  }

  /**
   * Public API: immediately register or re-register a schedule.
   * Call this from the schedule controller after create/update/toggle.
   */
  addOrUpdateSchedule(scheduleDoc) {
    if (scheduleDoc.status === 'active') {
      this.scheduleReport(scheduleDoc);
    } else {
      this._stopJobs(scheduleDoc.scheduleId);
    }
  }

  /**
   * Public API: immediately remove a schedule.
   * Call this from the schedule controller after delete.
   */
  removeSchedule(scheduleId) {
    this._stopJobs(scheduleId);
  }



  /**
   * Start the schedule checker (runs every minute).
   * Picks up new schedules, reschedules updated ones, removes paused/deleted ones.
   */
  startScheduleChecker() {
    cron.schedule('* * * * *', async () => {
      try {
        const activeSchedules = await ReportScheduleConfig.find({ status: 'active' });
        const activeIds = new Set(activeSchedules.map(s => s.scheduleId));

        // Add new schedules / reschedule updated ones
        for (const schedule of activeSchedules) {
          const newJobs = this.getEnabledFrequencyJobs(schedule.frequency);
          const newCronStr = newJobs.map(j => j.cronExpression).sort().join('|');
          const existing = this.scheduledJobs.get(schedule.scheduleId);

          if (!existing || existing.length === 0) {
            // Brand new — schedule it
            console.log(`📝 New schedule detected: ${schedule.name}`);
            this.scheduleReport(schedule);
          } else {
            // Already running — check if any cron expression changed
            const runningCron = this._runningCronMap.get(schedule.scheduleId);
            if (runningCron && runningCron !== newCronStr) {
              console.log(`🔄 Schedule updated, rescheduling: ${schedule.name}`);
              this._stopJobs(schedule.scheduleId);
              this.scheduleReport(schedule);
            }
          }
        }

        // Stop jobs for deleted or paused schedules
        for (const scheduleId of this.scheduledJobs.keys()) {
          if (!activeIds.has(scheduleId)) {
            console.log(`🗑️  Removing inactive schedule: ${scheduleId}`);
            this._stopJobs(scheduleId);
          }
        }
      } catch (error) {
        console.error('❌ Error in schedule checker:', error);
      }
    });
  }

  /**
   * Internal helper — stop and remove jobs for a scheduleId
   */
  _stopJobs(scheduleId) {
    const jobs = this.scheduledJobs.get(scheduleId);
    if (Array.isArray(jobs)) {
      jobs.forEach(j => j.stop());
    } else if (jobs) {
      jobs.stop();
    }
    this.scheduledJobs.delete(scheduleId);
    this._runningCronMap.delete(scheduleId);
  }

  /**
   * Generate Summary Report PDF using the shared summaryPdfHelper.
   * reportData is already fetched by executeSchedule with correct date-scoped filters.
   * We just format it and render the PDF — no second DB query needed.
   */
  async generateSummaryReportPDF(reportData, filters) {
    try {
      const SummaryReport = require('../reports/summary/summary.report');
      const fs = require('fs');
      const os = require('os');
      const path = require('path');
      const { generateSummaryPDF } = require('../utils/summaryPdfHelper');

      // reportData.records is the full transformed summary object from fetchData
      const records = reportData?.records ?? reportData;
      const summaryReport = new SummaryReport();
      const pdfData = summaryReport._formatPDF(records);

      // Write to temp file and return as buffer
      const tmpFile = path.join(os.tmpdir(), `summary_sched_${Date.now()}.pdf`);
      await generateSummaryPDF(pdfData, tmpFile);
      const buffer = fs.readFileSync(tmpFile);
      try { fs.unlinkSync(tmpFile); } catch (_) { }

      return buffer;
    } catch (err) {
      console.error('❌ generateSummaryReportPDF error:', err);
      throw err;
    }
  }

  /**
   * Stop all scheduled jobs
   */
  stopAll() {
    for (const scheduleId of [...this.scheduledJobs.keys()]) {
      this._stopJobs(scheduleId);
    }
    console.log('🛑 All scheduled jobs stopped');
  }
}

// Export singleton instance
const reportScheduler = new ReportScheduler();
module.exports = reportScheduler;
