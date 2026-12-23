/**
 * Calendar windows of the velocity limits in Asia/Kolkata (docs/CONTRACT.md 8.9). India Standard
 * Time is a fixed UTC+05:30 without daylight saving, so the windows are computed with a fixed
 * offset: shift to IST wall-clock time, take the calendar boundaries there, shift back.
 */

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/** @returns {Date} the instant of IST midnight at the start of (year, month, day); overflow allowed */
function istMidnight(year, month, day) {
	return new Date(Date.UTC(year, month, day) - IST_OFFSET_MS);
}

/**
 * The windows that contain `now`: start inclusive, end exclusive.
 *   daily       the IST calendar day
 *   weekly      the ISO week (Monday 00:00 IST to the next Monday)
 *   monthly     the calendar month
 *   quarterly   Jan-Mar, Apr-Jun, Jul-Sep, Oct-Dec
 *   halfYearly  Jan-Jun, Jul-Dec
 *   yearly      the calendar year
 * @param {Date} [now]
 * @returns {Record<'daily'|'weekly'|'monthly'|'quarterly'|'halfYearly'|'yearly', { start: Date, end: Date }>}
 */
function periodWindows(now = new Date()) {
	const local = new Date(now.getTime() + IST_OFFSET_MS);
	const year = local.getUTCFullYear();
	const month = local.getUTCMonth();
	const day = local.getUTCDate();
	const sinceMonday = (local.getUTCDay() + 6) % 7;
	const quarter = month - (month % 3);
	const half = month < 6 ? 0 : 6;
	return {
		daily: { start: istMidnight(year, month, day), end: istMidnight(year, month, day + 1) },
		weekly: {
			start: istMidnight(year, month, day - sinceMonday),
			end: istMidnight(year, month, day - sinceMonday + 7),
		},
		monthly: { start: istMidnight(year, month, 1), end: istMidnight(year, month + 1, 1) },
		quarterly: { start: istMidnight(year, quarter, 1), end: istMidnight(year, quarter + 3, 1) },
		halfYearly: { start: istMidnight(year, half, 1), end: istMidnight(year, half + 6, 1) },
		yearly: { start: istMidnight(year, 0, 1), end: istMidnight(year + 1, 0, 1) },
	};
}

module.exports = { periodWindows, IST_OFFSET_MS };
