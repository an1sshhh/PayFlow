const cron = require('node-cron');
const EmailSchedulerConfig = require('../models/email_scheduler_config');
const WeeklyEmailLog = require('../models/weekly_email_log');
const { sendScheduledEmail } = require('../services/scheduler.service');
const logger = require('../services/logger.service');
const { timezone, daysMap } = require('../utils/dateHelper');

const moduleName = 'weekly_scheduler.controller';
const emailFrequency = 'Weekly';
let globalTmpCode = 'SUMMARY_SCHEDULER';
let weeklyJobs = [];

/**
 * Schedule weekly email jobs
 */
async function scheduleWeeklyJobs(tmp_code = null) {
    if (tmp_code) {
        globalTmpCode = tmp_code;
        logger.info(moduleName, `Updated global tmp_code: ${globalTmpCode}`);
    }

    try {
        // Stop existing jobs
        weeklyJobs.forEach(job => job.stop());
        weeklyJobs = [];

        // Fetch active weekly configurations
        const configs = await EmailSchedulerConfig.find({
            status: 'active',
            'frequency.weekly.enabled': true
        });

        if (!configs.length) {
            logger.info(moduleName, 'No active weekly email scheduler configurations found');
            return;
        }

        configs.forEach(config => {
            const weeklyConfig = config.frequency.weekly;
            if (!weeklyConfig.time || !weeklyConfig.day) {
                logger.error(moduleName, `Missing weekly time or day for ${config.name}`, { weeklyConfig });
                return;
            }

            const [hourStr, minuteStr] = weeklyConfig.time.split(':');
            const hour = parseInt(hourStr, 10);
            const minute = parseInt(minuteStr, 10);

            const dayNumber = daysMap[weeklyConfig.day.trim()];
            if (dayNumber === undefined) {
                logger.error(moduleName, `Invalid weekly day for ${config.name}`, { day: weeklyConfig.day });
                return;
            }

            const cronExpression = `${minute} ${hour} * * ${dayNumber}`;

            logger.info(moduleName, `Scheduling weekly job for ${config.name}`, { cronExpression, day: weeklyConfig.day });

            const job = cron.schedule(
                cronExpression,
                () => sendScheduledEmail(config, 'weekly', globalTmpCode, emailFrequency, WeeklyEmailLog),
                { timezone }
            );

            weeklyJobs.push(job);
        });

        logger.info(moduleName, `Scheduled ${weeklyJobs.length} weekly jobs`);

    } catch (err) {
        logger.error(moduleName, 'Error scheduling weekly jobs', { error: err.message });
    }
}

// Initial schedule on module load
scheduleWeeklyJobs();

module.exports = { scheduleWeeklyJobs };
