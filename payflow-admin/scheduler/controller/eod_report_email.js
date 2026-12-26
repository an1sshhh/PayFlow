/* eslint-disable no-console */
'use strict';

const config                       = require('../config');
const { generateAndSendReport }    = require('../sevices/eod_report_email');
const merchantModel = require('../models/merchant');

// ---------------------------------------------------------------------------
// Date range helpers (all boundaries computed in IST — Asia/Kolkata, UTC+5:30)
// Since createdAt in the orders table is stored as IST directly,
// we pass IST boundaries as-is (no conversion to UTC).
// ---------------------------------------------------------------------------

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000; // +5:30 in milliseconds

/**
 * Get the current date/time in IST.
 * Returns a Date whose UTC fields represent IST calendar values.
 */
function nowInIST() {
    return new Date(Date.now() + IST_OFFSET_MS);
}

/**
 * Build a Date object representing IST local time directly.
 * Since data is stored in IST, we use these values as-is for MongoDB queries.
 */
function istDate(y, m, d, h = 0, min = 0, s = 0, ms = 0) {
    return new Date(y, m, d, h, min, s, ms);
}

/**
 * Returns IST start-of-day and end-of-day for yesterday.
 * Data is stored in IST so we just use IST boundaries directly.
 */
function getPreviousDayRange() {
    const ist       = nowInIST();
    const yesterday = new Date(ist);
    yesterday.setUTCDate(ist.getUTCDate() - 1);

    const y = yesterday.getUTCFullYear();
    const m = yesterday.getUTCMonth();
    const d = yesterday.getUTCDate();

    const startDate = istDate(y, m, d, 0, 0, 0, 0);
    const endDate   = istDate(y, m, d, 23, 59, 59, 999);

    return { startDate, endDate };
}

/**
 * Returns the IST range for last calendar week (Mon 00:00:00 – Sun 23:59:59).
 * Called on Mondays.
 */
function getLastWeekRange() {
    const ist        = nowInIST();
    const dayOfWeek  = ist.getUTCDay(); // 0=Sun … 6=Sat
    const daysSinceMon = (dayOfWeek + 6) % 7; // Mon=0, Tue=1, … Sun=6

    // Last Monday in IST
    const lastMonday = new Date(ist);
    lastMonday.setUTCDate(ist.getUTCDate() - daysSinceMon - 7);

    // Last Sunday in IST
    const lastSunday = new Date(lastMonday);
    lastSunday.setUTCDate(lastMonday.getUTCDate() + 6);

    const startDate = istDate(lastMonday.getUTCFullYear(), lastMonday.getUTCMonth(), lastMonday.getUTCDate(), 0, 0, 0, 0);
    const endDate   = istDate(lastSunday.getUTCFullYear(), lastSunday.getUTCMonth(), lastSunday.getUTCDate(), 23, 59, 59, 999);

    return { startDate, endDate };
}

/**
 * Returns the IST range for last calendar month (1st 00:00:00 – last day 23:59:59).
 * Called on the 1st of every month.
 */
function getLastMonthRange() {
    const ist = nowInIST();
    const y   = ist.getUTCFullYear();
    const m   = ist.getUTCMonth(); // 0-based current month in IST

    // First day of last month in IST
    const startDate = istDate(y, m - 1, 1, 0, 0, 0, 0);

    // Last day of last month (day 0 of current month = last day of prev month)
    const lastDay = new Date(y, m, 0).getDate();
    const endDate = istDate(y, m - 1, lastDay, 23, 59, 59, 999);

    return { startDate, endDate };
}

// ---------------------------------------------------------------------------
// Individual report runners
// ---------------------------------------------------------------------------


/**
 * Fetch EOD report recipients from the merchant's DB config.
 * Falls back to env-configured recipients if DB has none.
 */
async function getRecipients(mid) {
    const merchant = await merchantModel.findOne({ mid }, { eod_report_recipients: 1 }).lean();
    const dbRecipients = merchant?.eod_report_recipients || [];

    if (dbRecipients.length > 0) {
        return dbRecipients;
    }

    // Fallback to env-configured recipients
    return config.eodReportRecipients || [];
}

async function runDailyReport() {
    const mid = config.enbdMid;
    if (!mid) throw new Error('EOD_REPORT_MID (or ENBD_EOD_REPORT_MID) is not configured');

    const recipients = await getRecipients(mid);
    if (!recipients || recipients.length === 0) {
        throw new Error('No EOD report recipients configured (neither in DB nor in env)');
    }

    const { startDate, endDate } = getPreviousDayRange();
    return generateAndSendReport('daily', startDate, endDate, mid, recipients);
}

async function runWeeklyReport() {
    if (!config.eodWeeklyReportEnabled) {
        return { success: true, skipped: true, reason: 'disabled' };
    }

    const mid = config.enbdMid;
    if (!mid) throw new Error('EOD_REPORT_MID (or ENBD_EOD_REPORT_MID) is not configured');

    const recipients = await getRecipients(mid);
    if (!recipients || recipients.length === 0) {
        throw new Error('No EOD report recipients configured (neither in DB nor in env)');
    }

    const { startDate, endDate } = getLastWeekRange();
    return generateAndSendReport('weekly', startDate, endDate, mid, recipients);
}

async function runMonthlyReport() {
    if (!config.eodMonthlyReportEnabled) {
        return { success: true, skipped: true, reason: 'disabled' };
    }

    const mid = config.enbdMid;
    if (!mid) throw new Error('EOD_REPORT_MID (or ENBD_EOD_REPORT_MID) is not configured');

    const recipients = await getRecipients(mid);
    if (!recipients || recipients.length === 0) {
        throw new Error('No EOD report recipients configured (neither in DB nor in env)');
    }

    const { startDate, endDate } = getLastMonthRange();
    return generateAndSendReport('monthly', startDate, endDate, mid, recipients);
}

// ---------------------------------------------------------------------------
// Main execute — always runs daily; adds weekly on Monday, monthly on 1st
// ---------------------------------------------------------------------------

/**
 * Called once per day by the single cron job.
 * - Daily report  : always
 * - Weekly report : only when today (UTC) is Monday  (getUTCDay() === 1)
 * - Monthly report: only when today (UTC) is the 1st of the month
 *
 * @returns {Promise<{ status: 'success'|'partial'|'failed', results: object }>}
 */
module.exports.execute = async function execute() {
    const ist            = nowInIST();
    const isMonday       = ist.getUTCDay() === 1;      // Monday in IST
    const isFirstOfMonth = ist.getUTCDate() === 1;     // 1st of month in IST


    const results  = {};
    let anyFailed  = false;

    // --- Daily (always) ---
    try {
        results.daily = await runDailyReport();
    } catch (err) {
        anyFailed    = true;
        results.daily = { success: false, error: err.message };
        console.error('[EOD_REPORT] Daily report failed:', err.message);
    }

    // --- Weekly (only on Monday) ---
    if (isMonday) {
        try {
            results.weekly = await runWeeklyReport();
        } catch (err) {
            anyFailed      = true;
            results.weekly = { success: false, error: err.message };
            console.error('[EOD_REPORT] Weekly report failed:', err.message);
        }
    }

    // --- Monthly (only on 1st of month) ---
    if (isFirstOfMonth) {
        try {
            results.monthly = await runMonthlyReport();
        } catch (err) {
            anyFailed       = true;
            results.monthly = { success: false, error: err.message };
            console.error('[EOD_REPORT] Monthly report failed:', err.message);
        }
    }

    const status = anyFailed
        ? (results.daily?.success === false ? 'failed' : 'partial')
        : 'success';

    return { status, results };
};
