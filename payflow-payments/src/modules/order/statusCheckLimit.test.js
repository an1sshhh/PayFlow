/**
 * Per-merchant skip of the status-check rate limit — the decision and its log record.
 *
 * Only a strict boolean `true` skips the limit. Anything else (a missing field, 'true', 1) leaves the limit on,
 * so a value the admin panel writes in the wrong type can never switch the limit off by accident.
 */

'use strict';

const { evaluateStatusCheckLimit, recordLimitSkip } = require('./statusCheckLimit.js');

const LIMIT = 5;

describe('evaluateStatusCheckLimit', () => {
	it('allows exactly the limit without a skip', () => {
		expect(evaluateStatusCheckLimit({ count: 5, limit: LIMIT, skipRateLimit: false })).toEqual({
			blocked: false,
			skipped: false,
		});
	});

	it('blocks the first call over the limit when the skip is off', () => {
		expect(evaluateStatusCheckLimit({ count: 6, limit: LIMIT, skipRateLimit: false })).toEqual({
			blocked: true,
			skipped: false,
		});
	});

	it('lets a call over the limit through and reports it as skipped when the skip is on', () => {
		expect(evaluateStatusCheckLimit({ count: 6, limit: LIMIT, skipRateLimit: true })).toEqual({
			blocked: false,
			skipped: true,
		});
	});

	it('reports nothing as skipped while the count is still within the limit', () => {
		expect(evaluateStatusCheckLimit({ count: 5, limit: LIMIT, skipRateLimit: true })).toEqual({
			blocked: false,
			skipped: false,
		});
	});

	it('blocks again once the skip is switched off for a transaction already over the limit', () => {
		expect(evaluateStatusCheckLimit({ count: 40, limit: LIMIT, skipRateLimit: true }).skipped).toBe(true);
		expect(evaluateStatusCheckLimit({ count: 41, limit: LIMIT, skipRateLimit: false })).toEqual({
			blocked: true,
			skipped: false,
		});
	});

	it.each([undefined, null, 'true', 1, 'yes'])('does not skip the limit for the non-boolean value %p', (value) => {
		expect(evaluateStatusCheckLimit({ count: 6, limit: LIMIT, skipRateLimit: value })).toEqual({
			blocked: true,
			skipped: false,
		});
	});
});

describe('recordLimitSkip', () => {
	it('adds the skip to the request log and keeps the keys already there', () => {
		const res = { locals: { __payflowLog: { req: { extraData: { method: 'POST', headers: { a: 'b' } } } } } };

		recordLimitSkip(res, 7);

		expect(res.locals.__payflowLog.req.extraData).toEqual({
			method: 'POST',
			headers: { a: 'b' },
			statusCheckRateLimitSkipped: true,
			statusCheckCount: 7,
		});
	});

	it('creates extraData when the request log has none', () => {
		const res = { locals: { __payflowLog: { req: {} } } };

		recordLimitSkip(res, 7);

		expect(res.locals.__payflowLog.req.extraData).toEqual({
			statusCheckRateLimitSkipped: true,
			statusCheckCount: 7,
		});
	});

	it.each([
		['an empty res', {}],
		['a res without a request log', { locals: {} }],
		['no res at all', undefined],
	])('does not throw for %s', (_name, res) => {
		expect(() => recordLimitSkip(res, 7)).not.toThrow();
	});
});
