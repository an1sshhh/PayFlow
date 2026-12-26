/**
 * List of available scheduler handlers
 */
const AVAILABLE_HANDLERS = [
    {
        id: 'STATUS_CHECK',
        name: 'Status Check',
        description: 'Polls status of PENDING/INPROGRESS transactions via the hosted page API every 5 minutes',
        icon: 'hourglass-split'
    }
];

/**
 * Get all available handlers
 */
exports.getHandlers = async (req, res) => {
    try {
        return res.status(200).json({
            status: true,
            message: 'Handlers retrieved successfully',
            data: AVAILABLE_HANDLERS
        });
    } catch (error) {
        return res.status(500).json({
            status: false,
            message: error.message || 'Failed to fetch handlers'
        });
    }
};

/**
 * Route handler for executing a specific scheduler configuration
 * No handler can be run this way now: Status Check runs from Scheduler Configuration jobs.
 */
exports.executeScheduler = async (req, res) => {
    try {
        const { configId } = req.params;

        if (!configId) {
            return res.status(400).json({
                status: false,
                message: 'Configuration ID is required'
            });
        }

        const SchedulerConfig = require('../models/scheduler_configuration');
        const config = await SchedulerConfig.findById(configId);

        if (!config) {
            return res.status(404).json({
                status: false,
                message: 'Scheduler configuration not found'
            });
        }


        if (!config.enabled) {
            return res.status(400).json({
                status: false,
                message: 'Scheduler is disabled'
            });
        }

        return res.status(400).json({
            status: false,
            message: `Unknown handler: ${config.handler}`
        });

    } catch (error) {
        console.error('Error executing scheduler:', error);
        return res.status(500).json({
            status: false,
            message: error.message || 'Failed to execute scheduler'
        });
    }
};

module.exports = exports;
