const cron    = require('node-cron');
const moment  = require('moment-timezone');
const path    = require('path');
const fs      = require('fs');

const { createTransporter, sendMail } = require('../services/smtp.service');
const { timezone }     = require('../utils/dateHelper');
const { ensureReportsDirectory, getReportsDirectory } = require('../utils/fileHelper');
const { generateFunnelReportPdfBuffer } = require('../utils/funnelReportPdfHelper');
const FunnelReportConfig = require('../models/funnel_report_config');
const FunnelEmailLog   = require('../models/funnel_email_log');
const smtp_config      = require('../models/smtp_config');
const EmailTemplate    = require('../models/email_template');

const moduleName = 'funnel_report_scheduler';
const FUNNEL_TEMPLATE_CODE = 'FUNNEL_REPORT_SCHEDULER';
const MAX_PARALLEL_MERCHANTS = 5;
const scheduledJobs = new Map();

// Retry delays in ms: 1 min, 3 min, 10 min, 30 min, 60 min
const RETRY_DELAYS = [1, 3, 10, 30, 60].map(m => m * 60 * 1000);
const MAX_ATTEMPTS = RETRY_DELAYS.length + 1; // 6 total attempts

/**
 * Attempt to generate PDF and send email for one config.
 * Throws on failure so the caller can decide to retry.
 */
async function attemptFunnelEmail(config_doc, fromDate, toDate) {
    const { merchant_id, merchant_name, recipient_emails } = config_doc;

    const params = new URLSearchParams({ from_date: fromDate, to_date: toDate });
    if (merchant_id) params.set('merchant_id', merchant_id.toString());
    if (config_doc.curr_code) params.set('curr_code', config_doc.curr_code);

    const { buffer } = await generateFunnelReportPdfBuffer(Object.fromEntries(params.entries()));

    ensureReportsDirectory();
    const fileName = `Funnel_Report_${merchant_name.replace(/\s+/g, '_')}_${fromDate}_to_${toDate}.pdf`;
    const filePath = path.join(getReportsDirectory(), fileName);
    fs.writeFileSync(filePath, buffer);

    const smtpSettings = await smtp_config.findOne();
    if (!smtpSettings) throw new Error('SMTP configuration not found');

    // Fetch email template from DB
    const tmpl = await EmailTemplate.findOne({ tmp_code: FUNNEL_TEMPLATE_CODE }, { tmp_template: 1, subject: 1 }).lean();
    if (!tmpl) throw new Error(`Email template '${FUNNEL_TEMPLATE_CODE}' not found in DB`);

    const placeholders = {
        MERCHANT_NAME:   merchant_name,
        REPORT_DATE:     fromDate,
        ATTACHMENT_NAME: fileName
    };

    let htmlBody = tmpl.tmp_template;
    let subject  = tmpl.subject;
    for (const [key, val] of Object.entries(placeholders)) {
        const re = new RegExp(`{{${key}}}`, 'ig');
        htmlBody = htmlBody.replace(re, val);
        subject  = subject.replace(re, val);
    }

    const transporter = createTransporter(smtpSettings);
    await sendMail(transporter, {
        from:        smtpSettings.from_email,
        to:          recipient_emails.join(','),
        subject,
        html:        htmlBody,
        attachments: [{ filename: fileName, path: filePath }]
    });

    try { fs.unlinkSync(filePath); } catch (_) {}
    return fileName;
}

/**
 * Process a single config with exponential-backoff retries until success or exhaustion.
 * startAttempt defaults to 1 but can be set higher to resume after a restart.
 * Every attempt (success or failure) is logged to DB.
 */
async function processFunnelConfig(config_doc, fromDate, toDate, startAttempt = 1) {
    const { _id, merchant_name, recipient_emails } = config_doc;

    for (let attempt = startAttempt; attempt <= MAX_ATTEMPTS; attempt++) {

        try {
            const fileName = await attemptFunnelEmail(config_doc, fromDate, toDate);

            await FunnelEmailLog.create({
                funnel_config_id: _id,
                merchant_name,
                from_date:        fromDate,
                to_date:          toDate,
                recipient_emails,
                status:           'success',
                attachment_name:  fileName,
                attempt,
                sent_at:          new Date()
            });
            return; // success — stop retrying

        } catch (error) {
            console.error(`[funnel_scheduler] ${merchant_name} — attempt ${attempt} FAILED:`, error.message);

            // Log every failed attempt to DB
            await FunnelEmailLog.create({
                funnel_config_id: _id,
                merchant_name,
                from_date:        fromDate,
                to_date:          toDate,
                recipient_emails,
                status:           'failed',
                error_message:    `Attempt ${attempt}/${MAX_ATTEMPTS}: ${error.message}`,
                attempt,
                sent_at:          new Date()
            });

            if (attempt < MAX_ATTEMPTS) {
                const delay = RETRY_DELAYS[attempt - 1];
                await new Promise(resolve => setTimeout(resolve, delay));
            } else {
                console.error(`[funnel_scheduler] ${merchant_name} — all ${MAX_ATTEMPTS} attempts exhausted, giving up`);
            }
        }
    }
}

/**
 * Main scheduler — runs at 12:01 AM daily.
 * Generates and emails funnel report for each active config (previous full day data).
 */
async function runFunnelReportScheduler() {

    try {
        const activeConfigs = await FunnelReportConfig.find({ status: 'active' });

        if (!activeConfigs || activeConfigs.length === 0) {
            return;
        }

        const yesterday = moment().tz(timezone).subtract(1, 'days');
        const fromDate  = yesterday.format('YYYY-MM-DD');
        const toDate    = fromDate;


        // Process merchants independently with a small concurrency cap so one retry loop
        // does not block the rest of the merchant list.
        let nextIndex = 0;
        const workerCount = Math.min(MAX_PARALLEL_MERCHANTS, activeConfigs.length);

        const workers = Array.from({ length: workerCount }, async () => {
            while (nextIndex < activeConfigs.length) {
                const cfg = activeConfigs[nextIndex++];
                await processFunnelConfig(cfg, fromDate, toDate);
            }
        });

        await Promise.all(workers);

    } catch (error) {
        console.error(moduleName, 'Funnel report scheduler error', { error: error.message });
    }
}

function getCronExpression(configDoc) {
    return (configDoc && configDoc.cron_expression && String(configDoc.cron_expression).trim()) || '0 0 * * *';
}

function getScheduleKey(configDoc) {
    return String(configDoc._id);
}

function registerFunnelJob(configDoc) {
    const scheduleKey = getScheduleKey(configDoc);
    const cronExpression = getCronExpression(configDoc);

    if (scheduledJobs.has(scheduleKey)) {
        try {
            scheduledJobs.get(scheduleKey).stop();
        } catch (_) {}
        scheduledJobs.delete(scheduleKey);
    }

    if (configDoc.status !== 'active') {
        return;
    }

    if (!cron.validate(cronExpression)) {
        console.error(moduleName, `Invalid cron expression for ${configDoc.merchant_name}`, { cronExpression });
        return;
    }

    const job = cron.schedule(cronExpression, async () => {
        const latestConfig = await FunnelReportConfig.findById(configDoc._id).lean();
        if (!latestConfig || latestConfig.status !== 'active') return;

        const yesterday = moment().tz(timezone).subtract(1, 'days');
        const fromDate = yesterday.format('YYYY-MM-DD');
        const toDate = fromDate;

        await processFunnelConfig(latestConfig, fromDate, toDate);
    }, { timezone });

    scheduledJobs.set(scheduleKey, job);
}

async function refreshFunnelSchedules() {
    const activeConfigs = await FunnelReportConfig.find({ status: 'active' }).lean();
    const activeKeys = new Set(activeConfigs.map(cfg => getScheduleKey(cfg)));

    for (const [scheduleKey, job] of scheduledJobs.entries()) {
        if (!activeKeys.has(scheduleKey)) {
            try {
                job.stop();
            } catch (_) {}
            scheduledJobs.delete(scheduleKey);
        }
    }

    for (const configDoc of activeConfigs) {
        registerFunnelJob(configDoc);
    }

    return activeConfigs.length;
}

// Dynamic per-merchant cron schedules come from FunnelReportConfig.cron_expression.
// Fallback sweep keeps the registry aligned with DB changes even if an update path misses refresh.
refreshFunnelSchedules().catch(error => {
    console.error(moduleName, 'Initial funnel schedule refresh failed', { error: error.message });
});

setInterval(() => {
    refreshFunnelSchedules().catch(error => {
        console.error(moduleName, 'Periodic funnel schedule refresh failed', { error: error.message });
    });
}, 5 * 60 * 1000);

/**
 * On startup: check today's FunnelEmailLog for configs that have failed attempts
 * but no success yet (i.e. the retry loop was killed mid-flight by a restart).
 * Resume each one from the next attempt with a short 30s warm-up delay.
 */
async function resumePendingRetries() {
    try {
        const yesterday = moment().tz(timezone).subtract(1, 'days');
        const reportDate = yesterday.format('YYYY-MM-DD');

        // Get all logs for yesterday's report date
        const todayLogs = await FunnelEmailLog.find({ from_date: reportDate }).lean();
        if (!todayLogs.length) return;

        // Group by config id
        const byConfig = {};
        for (const log of todayLogs) {
            const key = log.funnel_config_id.toString();
            if (!byConfig[key]) byConfig[key] = [];
            byConfig[key].push(log);
        }

        for (const [configId, logs] of Object.entries(byConfig)) {

            // Sort all logs by sent_at ascending to find the latest run
            logs.sort((a, b) => new Date(a.sent_at) - new Date(b.sent_at));

            // Find the start of the latest run (last occurrence of attempt === 1)
            let latestRunStart = 0;
            for (let i = logs.length - 1; i >= 0; i--) {
                if (logs[i].attempt === 1) { latestRunStart = i; break; }
            }
            const latestRunLogs = logs.slice(latestRunStart);

            const hasSuccess = latestRunLogs.some(l => l.status === 'success');
            if (hasSuccess) { continue; }

            const lastAttempt = Math.max(...latestRunLogs.map(l => l.attempt));
            if (lastAttempt >= MAX_ATTEMPTS) { continue; }

            const config_doc = await FunnelReportConfig.findById(configId).lean();
            if (!config_doc || config_doc.status !== 'active') continue;

            const nextAttempt = lastAttempt + 1;
            const fromDate = latestRunLogs[0].from_date;
            const toDate   = latestRunLogs[0].to_date;

            // Small delay so DB/SMTP connections are ready, then resume in background
            setTimeout(() => {
                processFunnelConfig(config_doc, fromDate, toDate, nextAttempt).catch(err => {
                    console.error(`[funnel_scheduler] Resume failed for ${config_doc.merchant_name}:`, err.message);
                });
            }, 30000); // 30s warm-up
        }
    } catch (error) {
        console.error(`[funnel_scheduler] resumePendingRetries error:`, error.message);
    }
}

// Run resume check on startup (after a short delay to let DB connect)
setTimeout(resumePendingRetries, 5000);

module.exports = { runFunnelReportScheduler, refreshFunnelSchedules };
