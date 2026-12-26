/* eslint-disable no-console */
'use strict';

/**
 * Entry point for the EOD / Weekly / Monthly settlement report emails.
 *
 * A single daily cron is all that's needed:
 *   node app_eod_report.js
 *
 * The controller automatically decides:
 *   - Daily report  → always generated
 *   - Weekly report → only when run on a Monday   (+ EOD_WEEKLY_REPORT_ENABLED=true)
 *   - Monthly report→ only when run on the 1st    (+ EOD_MONTHLY_REPORT_ENABLED=true)
 *
 * Required env vars (add to scheduler/.env):
 *   EOD_REPORT_MID             – merchant MID for the report
 *   EOD_REPORT_RECIPIENTS      – comma-separated recipient email addresses
 *   EOD_WEEKLY_REPORT_ENABLED  – "true" to enable weekly emails
 *   EOD_MONTHLY_REPORT_ENABLED – "true" to enable monthly emails
 */

const mongoose = require('mongoose');
const config   = require('./config.js');

const mongoDB = config.mongoDB;
mongoose.connect(mongoDB, { useNewUrlParser: true, useUnifiedTopology: true });
mongoose.set('useFindAndModify', false);
mongoose.Promise = global.Promise;
console.log = function () {};
console.error = function () {};

const db = mongoose.connection;

db.on('error', error => {
    console.error('[EOD_REPORT] MongoDB connection error:', error);
    process.exit(1);
});

db.once('open', async function () {
    if (typeof connectionTimeout !== 'undefined') {
        clearTimeout(connectionTimeout);
    }
    try {
        const eodReportController = require('./controller/eod_report_email');
        const result = await eodReportController.execute();

        try {
            await mongoose.connection.close();
        } catch (closeErr) {
            console.error('[EOD_REPORT] Error closing MongoDB connection:', closeErr);
        }

        process.exit(result && result.status !== 'failed' ? 0 : 1);
    } catch (error) {
        console.error('[EOD_REPORT] Fatal error:', error);
        try {
            await mongoose.connection.close();
        } catch (closeErr) {
            console.error('[EOD_REPORT] Error closing MongoDB connection after failure:', closeErr);
        }
        process.exit(1);
    }
});

// 30-minute connection timeout guard
const connectionTimeout = setTimeout(() => {
    console.error('[EOD_REPORT] MongoDB connection timeout after 30 minutes');
    process.exit(1);
}, 1000 * 60 * 30);

process.on('SIGINT', () => {
    mongoose.connection.close(() => { process.exit(0); });
});

process.on('SIGTERM', () => {
    mongoose.connection.close(() => { process.exit(0); });
});
