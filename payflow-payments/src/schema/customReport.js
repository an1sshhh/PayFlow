const DATE_FORMAT_REGEX = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 31;

// Incoming fromdate/todate are wall-clock IST (UTC+05:30). We convert to UTC
// instants so they can be compared against the UTC createdAt timestamps.
const IST_OFFSET = '+05:30';
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/**
 * Parse a "YYYY-MM-DD HH:MM:SS" string (interpreted as IST) into a UTC Date.
 * @returns {Date|null} parsed Date, or null when the value is malformed.
 */
function parseReportDate(value) {
	if (typeof value !== 'string' || !DATE_FORMAT_REGEX.test(value)) {
		return null;
	}
	const parsed = new Date(`${value.replace(' ', 'T')}${IST_OFFSET}`);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Normalize an array filter that may arrive as a single value, an array, or be absent.
 * Returns undefined when there is nothing meaningful to filter on.
 */
function normalizeArrayFilter(value) {
	if (value === undefined || value === null) {
		return undefined;
	}
	const values = (Array.isArray(value) ? value : [value])
		.map((item) => (typeof item === 'string' ? item.trim() : item))
		.filter((item) => item !== undefined && item !== null && item !== '');
	return values.length > 0 ? values : undefined;
}

/**
 * Validate and normalize a custom report / custom refund report request body.
 *
 * Applies the shared validation rules:
 *  - dates must be "YYYY-MM-DD HH:MM:SS"
 *  - both dates absent  -> default to T-1 (previous full day, UTC)
 *  - only one date      -> error
 *  - fromdate <= todate
 *  - range <= 31 days
 *  - array filters accept a single value or multiple values
 *
 * @returns {{ success: true, data: { fromDate: Date, toDate: Date, filters: object } }
 *          | { success: false, message: string }}
 */
function validateReportRequest(body = {}) {
	const { fromdate, todate } = body;
	const hasFrom = fromdate !== undefined && fromdate !== null && fromdate !== '';
	const hasTo = todate !== undefined && todate !== null && todate !== '';

	let fromDate;
	let toDate;

	if (!hasFrom && !hasTo) {
		// Default report period = T-1 (the previous full IST day), returned as UTC instants.
		const istNow = new Date(Date.now() + IST_OFFSET_MS);
		const istStartOfToday = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate());
		fromDate = new Date(istStartOfToday - ONE_DAY_MS - IST_OFFSET_MS);
		toDate = new Date(istStartOfToday - IST_OFFSET_MS - 1000);
	} else if (hasFrom !== hasTo) {
		return { success: false, message: 'Both fromdate and todate are required together' };
	} else {
		fromDate = parseReportDate(fromdate);
		toDate = parseReportDate(todate);
		if (!fromDate || !toDate) {
			return { success: false, message: 'Invalid date format. Use YYYY-MM-DD HH:MM:SS' };
		}
		if (fromDate.getTime() > toDate.getTime()) {
			return { success: false, message: 'fromdate cannot be greater than todate' };
		}
		if (toDate.getTime() - fromDate.getTime() > MAX_RANGE_DAYS * ONE_DAY_MS) {
			return { success: false, message: 'Date interval cannot exceed 31 days' };
		}
	}

	return {
		success: true,
		data: {
			fromDate,
			toDate,
			filters: {
				acq_id: normalizeArrayFilter(body.acq_id),
				txn_id: normalizeArrayFilter(body.txn_id),
				ref_id: normalizeArrayFilter(body.ref_id),
				status: normalizeArrayFilter(body.status),
				payment_method_type: normalizeArrayFilter(body.payment_method_type),
			},
		},
	};
}

module.exports = { validateReportRequest, parseReportDate, normalizeArrayFilter };
