/**
 * EOD Report Job Handler
 * 
 * Fully self-contained — NO dependency on scheduler/ folder.
 * Replicates exact logic from scheduler/controller/eod_report_email.js
 * 
 * Uses server/services/eod_report_email.service.js (copied from scheduler/sevices/eod_report_email.js)
 * which contains:
 *   - Full data aggregation (per-terminal breakdown, payment methods, cards)
 *   - Branded HTML report generation (same as admin panel EOD report)
 *   - PDF generation via Puppeteer
 *   - Email with PDF attachment
 * 
 * Flow (same as original scheduler/controller/eod_report_email.js execute()):
 *   - Daily report → always
 *   - Weekly report → only on Monday
 *   - Monthly report → only on 1st of month
 * 
 * Reads merchant MID and recipients from DB (merchant.eod_report_recipients).
 * NO env var dependency.
 */

const merchantModel = require('../../../../models/merchant');
const { generateAndSendReport } = require('../../../../services/eod_report_email.service');

// ─── IST Date Helpers (same as scheduler/controller/eod_report_email.js) ─────
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function nowInIST() {
  return new Date(Date.now() + IST_OFFSET_MS);
}

function istDate(y, m, d, h = 0, min = 0, s = 0, ms = 0) {
  return new Date(y, m, d, h, min, s, ms);
}

function getPreviousDayRange() {
  const ist = nowInIST();
  const yesterday = new Date(ist);
  yesterday.setUTCDate(ist.getUTCDate() - 1);
  const y = yesterday.getUTCFullYear(), m = yesterday.getUTCMonth(), d = yesterday.getUTCDate();
  return { startDate: istDate(y, m, d, 0, 0, 0, 0), endDate: istDate(y, m, d, 23, 59, 59, 999) };
}

function getLastWeekRange() {
  const ist = nowInIST();
  const dayOfWeek = ist.getUTCDay();
  const daysSinceMon = (dayOfWeek + 6) % 7;
  const lastMonday = new Date(ist); lastMonday.setUTCDate(ist.getUTCDate() - daysSinceMon - 7);
  const lastSunday = new Date(lastMonday); lastSunday.setUTCDate(lastMonday.getUTCDate() + 6);
  return {
    startDate: istDate(lastMonday.getUTCFullYear(), lastMonday.getUTCMonth(), lastMonday.getUTCDate(), 0, 0, 0, 0),
    endDate: istDate(lastSunday.getUTCFullYear(), lastSunday.getUTCMonth(), lastSunday.getUTCDate(), 23, 59, 59, 999)
  };
}

function getLastMonthRange() {
  const ist = nowInIST();
  const y = ist.getUTCFullYear(), m = ist.getUTCMonth();
  const lastDay = new Date(y, m, 0).getDate();
  return { startDate: istDate(y, m - 1, 1, 0, 0, 0, 0), endDate: istDate(y, m - 1, lastDay, 23, 59, 59, 999) };
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN HANDLER (mirrors scheduler/controller/eod_report_email.js execute())
// ═══════════════════════════════════════════════════════════════════════════════

async function eodReportJob(payload, step) {

  // ── Load merchant config ──────────────────────────────────────────────────
  let merchant, mid, recipients;
  try {
    const merchantId = payload.merchantId || '';
    if (merchantId) merchant = await merchantModel.findById(merchantId).lean();
    if (!merchant) merchant = await merchantModel.findOne({ 'eod_report_recipients.0': { $exists: true } }).lean();
    if (!merchant) { step.fail('load-config', new Error('No merchant with eod_report_recipients found')); return; }

    mid = merchant.mid;
    recipients = merchant.eod_report_recipients || [];
    if (!recipients.length) { step.fail('load-config', new Error('No EOD report recipients configured')); return; }
    step.success('load-config', { mid, merchantName: merchant.name, recipients: recipients.length });
  } catch (err) { step.fail('load-config', err); return; }

  const ist = nowInIST();
  const isMonday = ist.getUTCDay() === 1;
  const isFirstOfMonth = ist.getUTCDate() === 1;


  // ── Daily Report (always) ─────────────────────────────────────────────────
  try {
    const { startDate, endDate } = getPreviousDayRange();
    const result = await generateAndSendReport('daily', startDate, endDate, mid, recipients);
    step.success('daily-report', { filename: result.filename, dateRange: result.dateRange, mid, from: startDate.toISOString(), to: endDate.toISOString(), recipients: recipients.length });
  } catch (err) {
    step.fail('daily-report', err);
    console.error('[eod-report] ❌ Daily report failed:', err.message);
  }

  // ── Weekly Report (Monday only) ───────────────────────────────────────────
  if (isMonday) {
    try {
      const { startDate, endDate } = getLastWeekRange();
      const result = await generateAndSendReport('weekly', startDate, endDate, mid, recipients);
      step.success('weekly-report', { filename: result.filename, dateRange: result.dateRange, mid, from: startDate.toISOString(), to: endDate.toISOString(), recipients: recipients.length });
    } catch (err) {
      step.fail('weekly-report', err);
      console.error('[eod-report] ❌ Weekly report failed:', err.message);
    }
  } else {
    step.skip('weekly-report', 'Not Monday — weekly report runs only on Mondays');
  }

  // ── Monthly Report (1st of month only) ────────────────────────────────────
  if (isFirstOfMonth) {
    try {
      const { startDate, endDate } = getLastMonthRange();
      const result = await generateAndSendReport('monthly', startDate, endDate, mid, recipients);
      step.success('monthly-report', { filename: result.filename, dateRange: result.dateRange, mid, from: startDate.toISOString(), to: endDate.toISOString(), recipients: recipients.length });
    } catch (err) {
      step.fail('monthly-report', err);
      console.error('[eod-report] ❌ Monthly report failed:', err.message);
    }
  } else {
    step.skip('monthly-report', 'Not 1st of month — monthly report runs only on the 1st');
  }

}

module.exports = eodReportJob;
