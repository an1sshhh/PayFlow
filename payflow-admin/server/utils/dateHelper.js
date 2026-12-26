const moment = require('moment-timezone');

const timezone = 'Asia/Kolkata';

/**
 * Format a date range
 */
function formatDateRange(start, end) {
    return `${moment(start).format('YYYY-MM-DD')} to ${moment(end).format('YYYY-MM-DD')}`;
}

/**
 * Get date range for frequency type
 */
function getDateRangeByFrequency(frequency) {
    const now = moment().subtract(1, 'days');
    let startDate;
    let endDate;
    let dateFormat;

    switch (frequency) {
        case 'daily':
            startDate = now.startOf('day').toDate();
            endDate = now.endOf('day').toDate();
            dateFormat = '%Y-%m-%d';
            break;
        case 'weekly':
            now.subtract(1, 'week');
            startDate = now.startOf('isoWeek').toDate();
            endDate = now.endOf('isoWeek').toDate();
            dateFormat = '%Y-%m-%d';
            break;
        case 'monthly':
            now.subtract(1, 'month');
            startDate = now.startOf('month').toDate();
            endDate = now.endOf('month').toDate();
            dateFormat = '%Y-%m';
            break;
        default:
            throw new Error('Invalid frequency specified');
    }

    return { startDate, endDate, dateFormat };
}

module.exports = {
    timezone,
    formatDateRange,
    getDateRangeByFrequency
};