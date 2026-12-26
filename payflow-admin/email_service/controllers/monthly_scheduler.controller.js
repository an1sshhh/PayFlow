const cron = require('node-cron');
const EmailSchedulerConfig = require('../models/email_scheduler_config');
const MonthlyEmailLog = require('../models/monthly_email_log');
const { sendScheduledEmail } = require('../services/scheduler.service');
const logger = require('../services/logger.service');
const { timezone } = require('../utils/dateHelper');

const moduleName = 'monthly_scheduler.controller';
const emailFrequency = 'Monthly';
let globalTmpCode = 'SUMMARY_SCHEDULER';
let monthlyJobs = [];

/**
 * Schedule monthly email jobs
 */
async function scheduleMonthlyJobs(tmp_code = null) {
    if (tmp_code) {
        globalTmpCode = tmp_code;
        logger.info(moduleName, `Updated global tmp_code: ${globalTmpCode}`);
    }

    try {
        // Stop existing jobs
        monthlyJobs.forEach(job => job.stop());
        monthlyJobs = [];

        // Fetch active monthly configurations
        const configs = await EmailSchedulerConfig.find({
            status: 'active',
            'frequency.monthly.enabled': true
        });

        if (!configs.length) {
            logger.info(moduleName, 'No active monthly scheduler configs found');
            return;
        }

        configs.forEach(config => {
            const monthlyConfig = config.frequency.monthly;
            if (!monthlyConfig.time || !monthlyConfig.date) {
                logger.error(moduleName, `Missing time or date for ${config.name}`, { monthlyConfig });
                return;
            }

            const [hourStr, minStr] = monthlyConfig.time.split(':');
            const hour = parseInt(hourStr, 10);
            const minute = parseInt(minStr, 10);
            const dayOfMonth = monthlyConfig.date;
            const cronExpression = `${minute} ${hour} ${dayOfMonth} * *`;

            logger.info(moduleName, `Scheduling monthly job for ${config.name}`, { cronExpression, date: dayOfMonth });

            const job = cron.schedule(
                cronExpression,
                () => sendScheduledEmail(config, 'monthly', globalTmpCode, emailFrequency, MonthlyEmailLog),
                { timezone }
            );

            monthlyJobs.push(job);
        });

        logger.info(moduleName, `Scheduled ${monthlyJobs.length} monthly jobs`);

    } catch (err) {
        logger.error(moduleName, 'Error scheduling monthly jobs', { error: err.message });
    }
}

// Initial schedule on module load
scheduleMonthlyJobs();

module.exports = { scheduleMonthlyJobs };
