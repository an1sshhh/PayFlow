const cron = require('node-cron');
const EmailSchedulerConfig = require('../models/email_scheduler_config');
const DailyEmailLog = require('../models/daily_email_log');
const { sendScheduledEmail } = require('../services/scheduler.service');
const logger = require('../services/logger.service');
const { timezone } = require('../utils/dateHelper');

const moduleName = 'daily_scheduler.controller';
const emailFrequency = 'Daily';
let globalTmpCode = 'SUMMARY_SCHEDULER';
let dailyJobs = [];

/**
 * Schedule daily email jobs
 */
async function scheduleDailyJobs(tmp_code = null) {
    if (tmp_code) {
        globalTmpCode = tmp_code;
        logger.info(moduleName, `Updated global tmp_code: ${globalTmpCode}`);
    }

    try {
        // Stop existing jobs
        dailyJobs.forEach(job => job.stop());
        dailyJobs = [];

        // Fetch active daily configurations
        const configs = await EmailSchedulerConfig.find({
            status: 'active',
            'frequency.daily.enabled': true
        });

        if (!configs || configs.length === 0) {
            logger.info(moduleName, 'No active daily email scheduler configurations found');
            return;
        }

        configs.forEach(config => {
            const dailyConfig = config.frequency.daily;
            if (!dailyConfig.time) {
                logger.error(moduleName, `No daily time specified for ${config.name}`);
                return;
            }

            const [hourStr, minuteStr] = dailyConfig.time.split(':');
            const hour = parseInt(hourStr, 10);
            const minute = parseInt(minuteStr, 10);
            const cronExpression = `${minute} ${hour} * * *`;
            

            logger.info(moduleName, `Scheduling daily job for ${config.name}`, { cronExpression });
            

            const job = cron.schedule(
                cronExpression,
                () =>sendScheduledEmail(config, 'daily', globalTmpCode, emailFrequency, DailyEmailLog),
                { timezone }
            );

             dailyJobs.push(job);
        });

        logger.info(moduleName, `Scheduled ${dailyJobs.length} daily jobs`);

    } catch (error) {
        logger.error(moduleName, 'Error scheduling daily jobs', { error: error.message });
    }
}

// Initial schedule on module load
scheduleDailyJobs();

module.exports = { scheduleDailyJobs };
