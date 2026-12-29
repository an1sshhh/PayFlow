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
