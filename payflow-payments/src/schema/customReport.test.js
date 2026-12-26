'use strict';

const { validateReportRequest, parseReportDate, normalizeArrayFilter } = require('./customReport.js');

describe('parseReportDate', () => {
	test('parses a valid "YYYY-MM-DD HH:MM:SS" string as IST and converts to UTC', () => {
		const date = parseReportDate('2026-05-02 12:30:00');
		expect(date).toBeInstanceOf(Date);
		// 12:30 IST -> 07:00 UTC
		expect(date.toISOString()).toBe('2026-05-02T07:00:00.000Z');
	});

	test.each([
		['2026/05/02 12:30:00', 'wrong separators'],
		['2026-05-02', 'missing time'],
		['2026-05-02T12:30:00', 'ISO T separator'],
		['26-5-2 1:2:3', 'unpadded components'],
		['', 'empty string'],
	])('returns null for malformed input %p (%s)', (value) => {
		expect(parseReportDate(value)).toBeNull();
	});

	test('returns null for an impossible date that matches the format', () => {
		// Matches the regex but is not a real calendar date.
		expect(parseReportDate('2026-13-40 99:99:99')).toBeNull();
	});

	test('returns null for non-string input', () => {
		expect(parseReportDate(20260502)).toBeNull();
		expect(parseReportDate(null)).toBeNull();
		expect(parseReportDate(undefined)).toBeNull();
	});
});

describe('normalizeArrayFilter', () => {
	test('wraps a single string into an array', () => {
		expect(normalizeArrayFilter('ACQ1')).toEqual(['ACQ1']);
	});

	test('passes an array through, trimming values', () => {
		expect(normalizeArrayFilter([' T1 ', 'T2'])).toEqual(['T1', 'T2']);
	});

	test('drops empty / blank entries', () => {
		expect(normalizeArrayFilter(['T1', '', '   ', 'T2'])).toEqual(['T1', 'T2']);
	});

	test('returns undefined when nothing meaningful remains', () => {
		expect(normalizeArrayFilter(['', '  '])).toBeUndefined();
		expect(normalizeArrayFilter([])).toBeUndefined();
		expect(normalizeArrayFilter(undefined)).toBeUndefined();
		expect(normalizeArrayFilter(null)).toBeUndefined();
		expect(normalizeArrayFilter('')).toBeUndefined();
	});

	test('preserves non-string values as-is', () => {
		expect(normalizeArrayFilter([123, 456])).toEqual([123, 456]);
	});
});

describe('validateReportRequest — date rules', () => {
	test('defaults to the previous full IST day (T-1) as UTC instants when both dates are absent', () => {
		jest.useFakeTimers().setSystemTime(new Date('2026-06-29T10:15:00.000Z'));
		try {
			const result = validateReportRequest({});
			expect(result.success).toBe(true);
			// 2026-06-29 10:15 UTC = 15:45 IST on the 29th, so T-1 = 2026-06-28 IST:
			// 00:00:00 IST -> 2026-06-27T18:30:00Z, 23:59:59 IST -> 2026-06-28T18:29:59Z.
			expect(result.data.fromDate.toISOString()).toBe('2026-06-27T18:30:00.000Z');
			expect(result.data.toDate.toISOString()).toBe('2026-06-28T18:29:59.000Z');
		} finally {
			jest.useRealTimers();
		}
	});

	test('rejects when only fromdate is provided', () => {
		const result = validateReportRequest({ fromdate: '2026-05-02 00:00:00' });
		expect(result).toEqual({
			success: false,
			message: 'Both fromdate and todate are required together',
		});
	});

	test('rejects when only todate is provided', () => {
		const result = validateReportRequest({ todate: '2026-05-02 23:59:59' });
		expect(result).toEqual({
			success: false,
			message: 'Both fromdate and todate are required together',
		});
	});

	test('rejects an invalid date format', () => {
		const result = validateReportRequest({ fromdate: '2026/05/02', todate: '2026-05-03 00:00:00' });
		expect(result).toEqual({
			success: false,
			message: 'Invalid date format. Use YYYY-MM-DD HH:MM:SS',
		});
	});

	test('rejects fromdate greater than todate', () => {
		const result = validateReportRequest({
			fromdate: '2026-05-05 00:00:00',
			todate: '2026-05-02 00:00:00',
		});
		expect(result).toEqual({
			success: false,
			message: 'fromdate cannot be greater than todate',
		});
	});

	test('rejects a range exceeding 31 days', () => {
		const result = validateReportRequest({
			fromdate: '2026-01-01 00:00:00',
			todate: '2026-03-01 00:00:00',
		});
		expect(result).toEqual({
			success: false,
			message: 'Date interval cannot exceed 31 days',
		});
	});

	test('accepts a range of exactly 31 days', () => {
		const result = validateReportRequest({
			fromdate: '2026-01-01 00:00:00',
			todate: '2026-02-01 00:00:00',
		});
		expect(result.success).toBe(true);
	});

	test('accepts equal fromdate and todate', () => {
		const result = validateReportRequest({
			fromdate: '2026-05-02 12:00:00',
			todate: '2026-05-02 12:00:00',
		});
		expect(result.success).toBe(true);
		expect(result.data.fromDate.getTime()).toBe(result.data.toDate.getTime());
	});
});

describe('validateReportRequest — filter normalization', () => {
	const baseDates = { fromdate: '2026-05-02 00:00:00', todate: '2026-05-02 23:59:59' };

	test('coerces single-value filters into arrays and keeps multi-value arrays', () => {
		const result = validateReportRequest({
			...baseDates,
			acq_id: 'ACQ1',
			txn_id: ['T1', 'T2'],
		});
		expect(result.success).toBe(true);
		expect(result.data.filters).toEqual({
			acq_id: ['ACQ1'],
			txn_id: ['T1', 'T2'],
			ref_id: undefined,
		});
	});

	test('omits filters that are absent or blank', () => {
		const result = validateReportRequest({ ...baseDates, ref_id: ['', '  '] });
		expect(result.success).toBe(true);
		expect(result.data.filters).toEqual({
			acq_id: undefined,
			txn_id: undefined,
			ref_id: undefined,
		});
	});

	test('handles a request with no body argument', () => {
		jest.useFakeTimers().setSystemTime(new Date('2026-06-29T10:15:00.000Z'));
		try {
			const result = validateReportRequest();
			expect(result.success).toBe(true);
			expect(result.data.fromDate.toISOString()).toBe('2026-06-27T18:30:00.000Z');
		} finally {
			jest.useRealTimers();
		}
	});
});
