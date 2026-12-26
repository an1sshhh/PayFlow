/**
 * Unit tests for the shared legacy BIN range evaluator.
 *
 * Pure functions — no mocks, no DB.
 */

'use strict';

const { evaluateBinRanges, checkBinRangeRestriction, normaliseRangeStatus } = require('./binRangeEvaluator.js');

/** Convenience: returns 'BLOCK' | 'ALLOW' for a card against a range config. */
const decide = (card, ranges) => {
	const result = evaluateBinRanges(card, ranges);
	return result.matched && result.blocked ? 'BLOCK' : 'ALLOW';
};

describe('normaliseRangeStatus', () => {
	it.each([false, 'false', 0, '0', 'blocked', 'block', 'BLOCKED', 'deny', 'n', 'no'])(
		'treats %p as blocked',
		(status) => {
			expect(normaliseRangeStatus(status)).toBe('blocked');
		}
	);

	it.each(['inactive', 'INACTIVE', 'Inactive', 'disabled', 'paused', 'off'])(
		'treats %p as ignored — a switched-off rule takes no part in the decision',
		(status) => {
			expect(normaliseRangeStatus(status)).toBe('ignored');
		}
	);

	it.each([true, 'true', 1, '1', 'active', 'ACTIVE', 'allow', 'allowed', 'y', 'yes'])(
		'treats %p as an explicit allow exception',
		(status) => {
			expect(normaliseRangeStatus(status)).toBe('allowed');
		}
	);

	it.each([undefined, null, ''])('treats a missing status (%p) as blocked', (status) => {
		// Regression: the old code compared `status === false` / `=== true` only, so a
		// missing status matched neither branch and the whole rule silently did nothing.
		expect(normaliseRangeStatus(status)).toBe('blocked');
	});

	it('fails closed on an unrecognised status value', () => {
		expect(normaliseRangeStatus('maybe')).toBe('blocked');
	});
});

describe('reported scenario: allow-exceptions carved out of a blocked range', () => {
	// 99988833 allow, 99988835 allow, 99988830-99988840 blocked.
	const exceptionsFirst = [
		{ from: 99988833, to: 99988833, status: true },
		{ from: 99988835, to: 99988835, status: true },
		{ from: 99988830, to: 99988840, status: false },
	];

	// Same rules, blocked range listed first. Order must not change the outcome.
	const blockFirst = [
		{ from: 99988830, to: 99988840, status: false },
		{ from: 99988833, to: 99988833, status: true },
		{ from: 99988835, to: 99988835, status: true },
	];

	it.each([
		['99988830', 'BLOCK'],
		['99988831', 'BLOCK'],
		['99988832', 'BLOCK'],
		['99988833', 'ALLOW'],
		['99988834', 'BLOCK'],
		['99988835', 'ALLOW'],
		['99988836', 'BLOCK'],
		['99988840', 'BLOCK'],
		['99988841', 'ALLOW'],
	])('BIN %s resolves to %s regardless of config order', (bin, expected) => {
		const card = `${bin}12345678`;
		expect(decide(card, exceptionsFirst)).toBe(expected);
		expect(decide(card, blockFirst)).toBe(expected);
	});

	it('reports which rule won so the decision is auditable', () => {
		const allowed = evaluateBinRanges('9998883312345678', blockFirst);
		expect(allowed).toMatchObject({
			matched: true,
			blocked: false,
			bin_length: 8,
			rule: { bin_type: 'single', from: 99988833, to: 99988833, status: 'allowed' },
		});

		const blocked = evaluateBinRanges('9998883412345678', blockFirst);
		expect(blocked).toMatchObject({
			matched: true,
			blocked: true,
			bin_length: 8,
			rule: { bin_type: 'range', from: 99988830, to: 99988840, status: 'blocked' },
		});
	});
});

describe('specificity ladder', () => {
	it('prefers the longer BIN prefix (8-digit rule beats 6-digit rule)', () => {
		const ranges = [
			{ from: 999888, to: 999888, status: false },
			{ from: 99988833, to: 99988833, status: true },
		];
		expect(decide('9998883312345678', ranges)).toBe('ALLOW');
		expect(decide('9998889912345678', ranges)).toBe('BLOCK');
	});

	it('prefers an exact single BIN over a spanning range of the same length', () => {
		const ranges = [
			{ from: 99988800, to: 99988899, status: false },
			{ from: 99988833, to: 99988833, status: true },
		];
		expect(decide('9998883312345678', ranges)).toBe('ALLOW');
	});

	it('prefers the narrower range when two ranges of the same length overlap', () => {
		const ranges = [
			{ from: 99988830, to: 99988840, status: false },
			{ from: 99988833, to: 99988835, status: true },
		];
		expect(decide('9998883412345678', ranges)).toBe('ALLOW');
		expect(decide('9998883612345678', ranges)).toBe('BLOCK');
	});

	it('lets a block win only when specificity is otherwise equal', () => {
		const ranges = [
			{ from: 99988833, to: 99988833, status: true },
			{ from: 99988833, to: 99988833, status: false },
		];
		expect(decide('9998883312345678', ranges)).toBe('BLOCK');
	});
});

describe('range matching regressions', () => {
	it('blocks a multi-BIN 8-digit range whose entries carry no status field', () => {
		// The global restrictbinrange collection has no `status` in its schema, so
		// every entry there previously evaluated to "do nothing".
		expect(decide('9998883412345678', [{ from: 99988830, to: 99988840 }])).toBe('BLOCK');
	});

	it('blocks when status arrives as the string "false" rather than a boolean', () => {
		expect(decide('9998883412345678', [{ from: 99988830, to: 99988840, status: 'false' }])).toBe('BLOCK');
	});

	it('honours a 7-digit range, which the 6-or-8-only bucketing could never match', () => {
		expect(decide('4111115999999999', [{ from: 4111110, to: 4111119, status: false }])).toBe('BLOCK');
		expect(decide('4111125999999999', [{ from: 4111110, to: 4111119, status: false }])).toBe('ALLOW');
	});

	it('compares numerically rather than lexicographically', () => {
		// '99988840' <= '9998889' is true as a string compare but false numerically.
		expect(decide('9998884012345678', [{ from: 99988830, to: 99988835, status: false }])).toBe('ALLOW');
	});

	it('accepts bounds stored as strings', () => {
		expect(decide('9998883412345678', [{ from: '99988830', to: '99988840', status: false }])).toBe('BLOCK');
	});

	it('tolerates spaces and dashes in the card number', () => {
		expect(decide('9998 8834 1234 5678', [{ from: 99988830, to: 99988840, status: false }])).toBe('BLOCK');
		expect(decide('9998-8834-1234-5678', [{ from: 99988830, to: 99988840, status: false }])).toBe('BLOCK');
	});
});

describe('malformed configuration is handled without failing open', () => {
	it('reconciles bounds of differing length using prefix semantics', () => {
		// to=9998884 is a 7-digit bound against an 8-digit from; nine-extending it
		// yields 99988849, so 99988834 stays inside the blocked range.
		expect(decide('9998883412345678', [{ from: 99988830, to: 9998884, status: false }])).toBe('BLOCK');
	});

	it('zero-extends a shorter `from` bound', () => {
		expect(decide('4111159999999999', [{ from: 411111, to: 4111160, status: false }])).toBe('BLOCK');
	});

	it('swaps inverted bounds instead of silently never matching', () => {
		expect(decide('9998883412345678', [{ from: 99988840, to: 99988830, status: false }])).toBe('BLOCK');
	});

	it('treats a missing `to` as an exact single-BIN rule', () => {
		expect(decide('9998883412345678', [{ from: 99988834, status: false }])).toBe('BLOCK');
		expect(decide('9998883512345678', [{ from: 99988834, status: false }])).toBe('ALLOW');
	});

	it('skips entries whose `from` is not a digit string', () => {
		expect(decide('9998883412345678', [{ from: 'abc', to: 'def', status: false }])).toBe('ALLOW');
		expect(decide('9998883412345678', [{ from: null, to: null, status: false }])).toBe('ALLOW');
	});

	it('ignores non-object entries', () => {
		expect(decide('9998883412345678', [null, undefined, 'nonsense', 42])).toBe('ALLOW');
	});
});

describe('inputs that cannot produce a decision', () => {
	it.each([null, undefined, '', 'abcd'])('returns no match for card input %p', (card) => {
		expect(evaluateBinRanges(card, [{ from: 999888, to: 999888, status: false }])).toMatchObject({
			matched: false,
			blocked: false,
		});
	});

	it.each([null, undefined, [], 'not-an-array'])('returns no match for range config %p', (ranges) => {
		expect(evaluateBinRanges('9998883412345678', ranges)).toMatchObject({ matched: false, blocked: false });
	});

	it('returns no match when the card is shorter than 6 digits', () => {
		expect(evaluateBinRanges('99988', [{ from: 999888, to: 999888, status: false }]).matched).toBe(false);
	});

	it('skips a rule that needs more BIN digits than the card exposes', () => {
		// A 6-digit card cannot be judged against an 8-digit rule.
		expect(decide('999888', [{ from: 99988830, to: 99988840, status: false }])).toBe('ALLOW');
		expect(decide('999888', [{ from: 999888, to: 999888, status: false }])).toBe('BLOCK');
	});
});

describe('INACTIVE rules are excluded from evaluation', () => {
	it('does not block via an inactive range', () => {
		expect(decide('9998883412345678', [{ from: 99988830, to: 99988840, status: 'INACTIVE' }])).toBe('ALLOW');
	});

	it('does not allow via an inactive range either', () => {
		const result = evaluateBinRanges('9998883412345678', [{ from: 99988830, to: 99988840, status: 'INACTIVE' }]);
		expect(result.matched).toBe(false);
		expect(result.explicitlyAllowed).toBe(false);
	});

	it('leaves the remaining active rules to decide', () => {
		const ranges = [
			{ from: 99988830, to: 99988840, status: 'INACTIVE' },
			{ from: 99988834, to: 99988834, status: 'BLOCK' },
		];
		expect(decide('9998883412345678', ranges)).toBe('BLOCK');
		expect(decide('9998883512345678', ranges)).toBe('ALLOW');
	});

	it('does not let a disabled wide rule shadow an active narrow rule on a short prefix', () => {
		// Regression: a disabled 6-digit range used to block its whole prefix
		// whenever the typed card was too short for the 8-digit rule to apply.
		const ranges = [
			{ from: 999888, to: 999898, status: 'INACTIVE' },
			{ from: 99988840, to: 99988850, status: 'ALLOW' },
		];
		expect(decide('999888', ranges)).toBe('ALLOW'); // no match → not blocked
		expect(decide('9998884', ranges)).toBe('ALLOW');
		expect(evaluateBinRanges('999888', ranges).matched).toBe(false);
	});
});

describe('reported merchant configuration (Manage Bin Range, 6 rules)', () => {
	// Verbatim from the admin screen:
	//   999888   - 999898   CASH INACTIVE
	//   99988812 - 99988812 CASH BLOCK
	//   99988833 - 99988833 CASH ALLOW
	//   99988835 - 99988835 CASH ALLOW
	//   99988840 - 99988850 CASH ALLOW
	//   99988830 - 99988836 CASH INACTIVE
	const CONFIG = [
		{ from: 999888, to: 999898, status: 'INACTIVE', cardType: 'CASH', description: 'tet' },
		{ from: 99988812, to: 99988812, status: 'BLOCK', cardType: 'CASH', description: 'edf' },
		{ from: 99988833, to: 99988833, status: 'ALLOW', cardType: 'CASH', description: 'fd' },
		{ from: 99988835, to: 99988835, status: 'ALLOW', cardType: 'CASH', description: 'tesy' },
		{ from: 99988840, to: 99988850, status: 'ALLOW', cardType: 'CASH', description: 'test' },
		{ from: 99988830, to: 99988836, status: 'INACTIVE', cardType: 'CASH', description: 'test' },
	];

	it.each([
		['99988840', 'ALLOW'],
		['99988841', 'ALLOW'],
		['99988842', 'ALLOW'],
		['99988845', 'ALLOW'],
		['99988849', 'ALLOW'],
		['99988850', 'ALLOW'],
	])('every BIN in the 99988840-99988850 ALLOW range resolves ALLOW: %s', (bin, expected) => {
		expect(decide(`${bin}12345678`, CONFIG)).toBe(expected);
	});

	it('grants explicitly (not merely "not blocked") across the whole allow range', () => {
		for (let n = 40; n <= 50; n++) {
			const result = evaluateBinRanges(`999888${n}12345678`, CONFIG);
			expect(result.explicitlyAllowed).toBe(true);
			expect(result.rule).toMatchObject({ from: 99988840, to: 99988850, bin_length: 8 });
		}
	});

	it('honours the single-BIN ALLOW exceptions', () => {
		expect(decide('9998883312345678', CONFIG)).toBe('ALLOW');
		expect(decide('9998883512345678', CONFIG)).toBe('ALLOW');
	});

	it('honours the single-BIN BLOCK rule', () => {
		expect(decide('9998881212345678', CONFIG)).toBe('BLOCK');
	});

	it('treats BINs covered only by the INACTIVE rules as unmatched', () => {
		// 99988830-99988836 is inactive, and 99988834 is in no active rule.
		const result = evaluateBinRanges('9998883412345678', CONFIG);
		expect(result.matched).toBe(false);
	});

	it('does not block on a partially typed card number', () => {
		// The checkout calls the API at 6 digits and again at 7; neither may block.
		for (const partial of ['999888', '9998884', '9998883']) {
			expect(decide(partial, CONFIG)).toBe('ALLOW');
			expect(evaluateBinRanges(partial, CONFIG).matched).toBe(false);
		}
	});

	it('leaves BINs outside every active rule unmatched rather than blocked', () => {
		expect(evaluateBinRanges('9998885112345678', CONFIG).matched).toBe(false);
	});
});

describe('checkBinRangeRestriction envelope', () => {
	it('returns the blocked message when a block rule wins', () => {
		const result = checkBinRangeRestriction(
			'9998883412345678',
			[{ from: 99988830, to: 99988840, status: false }],
			'BIN not allowed'
		);
		expect(result.status).toBe(false);
		expect(result.message).toBe('BIN not allowed');
	});

	it('returns status true with no message when nothing blocks', () => {
		const result = checkBinRangeRestriction('4111111111111111', [{ from: 999888, to: 999888 }], 'BIN not allowed');
		expect(result.status).toBe(true);
		expect(result.message).toBeUndefined();
	});
});
