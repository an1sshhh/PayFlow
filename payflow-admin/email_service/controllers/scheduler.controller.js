const { scheduleDailyJobs } = require('./daily_scheduler.controller');
const { scheduleWeeklyJobs } = require('./weekly_scheduler.controller');
const { scheduleMonthlyJobs } = require('./monthly_scheduler.controller');
const logger = require('../services/logger.service');

const moduleName = 'scheduler.controller';

/**
 * Trigger scheduler based on frequency configuration
 */
async function triggerScheduler(req, res) {
    try {
        await logger.info(moduleName, 'Trigger scheduler request received', { body: req.body });

        const { frequency, tmp_code } = req.body;

        if (!frequency) {
            return res.status(400).json({
                status: false,
                message: 'Frequency configuration is required'
            });
        }

        if (frequency.daily?.enabled) {
            await scheduleDailyJobs(tmp_code);
            await logger.info(moduleName, 'Daily scheduler triggered', { frequency: 'daily' });
        }

        if (frequency.weekly?.enabled) {
            await scheduleWeeklyJobs(tmp_code);
            await logger.info(moduleName, 'Weekly scheduler triggered', { frequency: 'weekly' });
        }

        if (frequency.monthly?.enabled) {
            await scheduleMonthlyJobs(tmp_code);
            await logger.info(moduleName, 'Monthly scheduler triggered', { frequency: 'monthly' });
        }

        res.status(200).json({
            status: true,
            message: 'Scheduler triggered successfully'
        });

    } catch (error) {
        logger.error(moduleName, 'Error triggering scheduler', { error: error.message });
        res.status(500).json({
            status: false,
            message: 'Failed to trigger scheduler',
            error: error.message
        });
    }
}

module.exports = {
    triggerScheduler
};
