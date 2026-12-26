const moment = require("moment");

const WEEK_MAP = {
	SUN: 0, MON: 1, TUE: 2,
	WED: 3, THU: 4, FRI: 5, SAT: 6
};

function buildUsageWindow(rule) {
	// NONE frequency - no time window, lifetime limit
	if (rule.frequency === "NONE") {
		return {
			windowStart: null,
			windowEnd: null
		};
	}

	// DAILY frequency - current day window
	if (rule.frequency === "DAILY") {
		const now = moment();
		// If a date range is provided, ensure today falls inside it
		if (rule.startDate && rule.endDate) {
			const s = moment(rule.startDate).startOf('day');
			const e = moment(rule.endDate).endOf('day');
			if (now.isBefore(s) || now.isAfter(e)) {
				return { windowStart: null, windowEnd: null, isOutOfRange: true };
			}
		}
		return {
			windowStart: moment().startOf("day").toDate(),
			windowEnd: moment().endOf("day").toDate()
		};
	}

	// WEEKLY frequency - week window based on weekStartDay
	if (rule.frequency === "WEEKLY") {
		const weekStartDay = (rule.weekStartDay || 'MON').toString().toUpperCase();
		const weekStartDayNum = WEEK_MAP[weekStartDay] ?? WEEK_MAP['MON'];
		//console.log("[buildUsageWindow] WEEKLY - weekStartDay:", weekStartDay, "mapped to:", weekStartDayNum);

		// Determine the most recent occurrence of weekStartDay (including today)
		const today = moment().startOf('day');
		const todayDayNum = today.day();
		const daysSinceStart = (todayDayNum - weekStartDayNum + 7) % 7;
		let windowStart = today.clone().subtract(daysSinceStart, 'days').startOf('day');
		let windowEnd = windowStart.clone().add(6, 'days').endOf('day');

		// If a custom start/end is provided on the rule, intersect the weekly window
		if (rule.startDate && rule.endDate) {
			const s = moment(rule.startDate).startOf('day');
			const e = moment(rule.endDate).endOf('day');
			// no overlap
			if (windowEnd.isBefore(s) || windowStart.isAfter(e)) {
				return { windowStart: null, windowEnd: null, isOutOfRange: true };
			}
			// clamp
			if (windowStart.isBefore(s)) windowStart = s.clone();
			if (windowEnd.isAfter(e)) windowEnd = e.clone();
		}

		//console.log("[buildUsageWindow] WEEKLY window calculated - Start:", windowStart.toDate(), "End:", windowEnd.toDate());

		return { windowStart: windowStart.toDate(), windowEnd: windowEnd.toDate() };
	}

	// CUSTOM frequency - daily window within custom date range
	if (rule.frequency === "CUSTOM") {
		// CUSTOM is treated as daily windows but bounded by provided start/end
		if (!rule.startDate || !rule.endDate) {
			// invalid rule; mark out of range
			return { windowStart: null, windowEnd: null, isOutOfRange: true };
		}
		const now = moment();
		const customStart = moment(rule.startDate).startOf('day');
		const customEnd = moment(rule.endDate).endOf('day');

		// Check if current date is within custom range
		if (now.isBefore(customStart) || now.isAfter(customEnd)) {
			return { windowStart: null, windowEnd: null, isOutOfRange: true };
		}

		// Return daily window within custom range
		return {
			windowStart: now.startOf('day').toDate(),
			windowEnd: now.endOf('day').toDate(),
			customRangeStart: customStart.toDate(),
			customRangeEnd: customEnd.toDate()
		};
	}

	// Default fallback (should not reach here)
	return {
		windowStart: moment().startOf("day").toDate(),
		windowEnd: moment().endOf("day").toDate()
	};
}

module.exports = { buildUsageWindow };
