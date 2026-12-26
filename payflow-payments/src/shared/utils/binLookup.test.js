'use strict';

const { lookupBinRange } = require('./binLookup');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** A valid restrictbinrange entry covering BINs 41000000–41999999 */
const VISA_ENTRY = {
	from: 41000000,
	to: 41999999,
	status: true,
	cardType: 'CREDIT',
	scheme: 'VISA',
	type: 'CONSUMER',
	description: 'Visa Credit',
};

/** A second entry that overlaps a different range */
const MC_ENTRY = {
	from: 51000000,
	to: 51999999,
	status: false,
	cardType: 'DEBIT',
	scheme: 'MASTERCARD',
	type: 'CONSUMER',
	description: 'Mastercard Debit',
};

// ---------------------------------------------------------------------------
// 1. BIN extraction — formatting
// ---------------------------------------------------------------------------

describe('BIN extraction from formatted card numbers', () => {
	test('card number with spaces extracts correct BIN', () => {
		// "4111 1111 1111 1111" → digits "4111111111111111" → BIN "41111111"
		const result = lookupBinRange('4111 1111 1111 1111', [VISA_ENTRY]);
		expect(result).toEqual({
			matched: true,
			entry: {
				from: 41000000,
				to: 41999999,
				status: true,
				cardType: 'CREDIT',
				scheme: 'VISA',
				type: 'CONSUMER',
				description: 'Visa Credit',
			},
		});
	});

	test('card number with dashes extracts correct BIN', () => {
		// "4111-1111-1111-1111" → same digits
		const result = lookupBinRange('4111-1111-1111-1111', [VISA_ENTRY]);
		expect(result.matched).toBe(true);
		expect(result.entry.scheme).toBe('VISA');
	});

	test('card number with tabs extracts correct BIN', () => {
		const result = lookupBinRange('4111\t1111\t1111\t1111', [VISA_ENTRY]);
		expect(result.matched).toBe(true);
	});

	test('card number with mixed spaces and dashes extracts correct BIN', () => {
		const result = lookupBinRange('4111 1111-1111 1111', [VISA_ENTRY]);
		expect(result.matched).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// 2–4. BIN length extraction
// ---------------------------------------------------------------------------

describe('BIN digit extraction by card length', () => {
	test('6-digit card number uses all 6 digits as BIN', () => {
		// Card "450000" → digits "450000" → BIN "450000"
		// Entry covers 00450000–00460000; padded BIN "00450000" should match.
		const entry = {
			from: 450000,
			to: 460000,
			status: true,
			cardType: 'DEBIT',
			scheme: 'VISA',
			type: 'CONSUMER',
			description: 'Test',
		};
		const result = lookupBinRange('450000', [entry]);
		expect(result.matched).toBe(true);
	});

	test('7-digit card number uses all 7 digits as BIN', () => {
		// Card "4100000" → digits "4100000" → BIN "4100000"
		// Entry covers 4000000–4200000; padded "04100000" is in range "04000000"–"04200000".
		const entry = {
			from: 4000000,
			to: 4200000,
			status: true,
			cardType: 'CREDIT',
			scheme: 'VISA',
			type: 'CONSUMER',
			description: 'Test',
		};
		const result = lookupBinRange('4100000', [entry]);
		expect(result.matched).toBe(true);
	});

	test('16-digit card number uses first 8 digits as BIN', () => {
		// Card "4111111111111111" → BIN "41111111"
		const result = lookupBinRange('4111111111111111', [VISA_ENTRY]);
		expect(result.matched).toBe(true);
		// Verify it matched on first 8 digits, not more
		expect(result.entry.from).toBe(41000000);
	});
});

// ---------------------------------------------------------------------------
// 5–8. Invalid input types
// ---------------------------------------------------------------------------

describe('Invalid input types return { matched: false }', () => {
	test('null input returns { matched: false }', () => {
		expect(lookupBinRange(null, [VISA_ENTRY])).toEqual({ matched: false });
	});

	test('undefined input returns { matched: false }', () => {
		expect(lookupBinRange(undefined, [VISA_ENTRY])).toEqual({ matched: false });
	});

	test('number input returns { matched: false }', () => {
		expect(lookupBinRange(4111111111111111, [VISA_ENTRY])).toEqual({ matched: false });
	});

	test('object input returns { matched: false }', () => {
		expect(lookupBinRange({ cardNumber: '4111111111111111' }, [VISA_ENTRY])).toEqual({ matched: false });
	});
});

// ---------------------------------------------------------------------------
// 9–10. Insufficient digits
// ---------------------------------------------------------------------------

describe('Too-short card numbers return { matched: false }', () => {
	test('empty string returns { matched: false }', () => {
		expect(lookupBinRange('', [VISA_ENTRY])).toEqual({ matched: false });
	});

	test('string with fewer than 6 digits after stripping returns { matched: false }', () => {
		// "4111" → only 4 digits
		expect(lookupBinRange('4111', [VISA_ENTRY])).toEqual({ matched: false });
	});

	test('string with only non-digit characters returns { matched: false }', () => {
		expect(lookupBinRange('abc-def', [VISA_ENTRY])).toEqual({ matched: false });
	});

	test('string with exactly 5 digits after stripping returns { matched: false }', () => {
		expect(lookupBinRange('41111', [VISA_ENTRY])).toEqual({ matched: false });
	});
});

// ---------------------------------------------------------------------------
// 11. First-match semantics
// ---------------------------------------------------------------------------

describe('First-match semantics', () => {
	test('first matching entry in array is returned, not a later one', () => {
		// VISA_ENTRY covers 41000000–41999999, placed first
		// Another wider entry that also covers the same BIN comes second
		const widerEntry = {
			from: 40000000,
			to: 49999999,
			status: false,
			cardType: 'PREPAID',
			scheme: 'VISA',
			type: 'COMMERCIAL',
			description: 'Wide Visa',
		};
		const result = lookupBinRange('4111111111111111', [VISA_ENTRY, widerEntry]);
		expect(result.matched).toBe(true);
		// Should be VISA_ENTRY (CREDIT/CONSUMER), not widerEntry (PREPAID/COMMERCIAL)
		expect(result.entry.cardType).toBe('CREDIT');
		expect(result.entry.type).toBe('CONSUMER');
	});

	test('second entry is returned when first entry does not match', () => {
		// MC_ENTRY covers 51000000–51999999
		const result = lookupBinRange('5111111111111111', [VISA_ENTRY, MC_ENTRY]);
		expect(result.matched).toBe(true);
		expect(result.entry.scheme).toBe('MASTERCARD');
	});
});

// ---------------------------------------------------------------------------
// 12. No match
// ---------------------------------------------------------------------------

describe('No match returns { matched: false }', () => {
	test('BIN out of range for all entries returns { matched: false }', () => {
		// Card starts with 55 → out of VISA range 41000000–41999999
		const result = lookupBinRange('5500001234567890', [VISA_ENTRY]);
		expect(result).toEqual({ matched: false });
	});

	test('BIN below all ranges returns { matched: false }', () => {
		const result = lookupBinRange('1000000000000000', [VISA_ENTRY, MC_ENTRY]);
		expect(result).toEqual({ matched: false });
	});
});

// ---------------------------------------------------------------------------
// 13. Missing optional fields returned as null
// ---------------------------------------------------------------------------

describe('Missing optional fields on matched entry are returned as null', () => {
	test('all optional fields missing from entry returns nulls', () => {
		// Entry only has from/to — all other fields are absent
		const minimalEntry = { from: 41000000, to: 41999999 };
		const result = lookupBinRange('4111111111111111', [minimalEntry]);
		expect(result.matched).toBe(true);
		expect(result.entry).toEqual({
			from: 41000000,
			to: 41999999,
			status: null,
			cardType: null,
			scheme: null,
			type: null,
			description: null,
		});
	});

	test('partial optional fields: only scheme present, others null', () => {
		const partialEntry = { from: 41000000, to: 41999999, scheme: 'VISA' };
		const result = lookupBinRange('4111111111111111', [partialEntry]);
		expect(result.matched).toBe(true);
		expect(result.entry.scheme).toBe('VISA');
		expect(result.entry.status).toBeNull();
		expect(result.entry.cardType).toBeNull();
		expect(result.entry.type).toBeNull();
		expect(result.entry.description).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// 14. Corrupt/throwing entry — safe iteration
// ---------------------------------------------------------------------------

describe('Corrupt entries during iteration are handled safely', () => {
	test('entry where entry.from is undefined does not throw and returns { matched: false }', () => {
		// entry.from is undefined → String(undefined).padStart(8,'0') → "undefined".padStart → "undefined"
		// The comparison will fail or throw — either way, result must be { matched: false }
		const corruptEntry = { from: undefined, to: 41999999, status: true };
		expect(() => lookupBinRange('4111111111111111', [corruptEntry])).not.toThrow();
		const result = lookupBinRange('4111111111111111', [corruptEntry]);
		expect(result).toEqual({ matched: false });
	});

	test('entry with a getter that throws does not propagate the error', () => {
		const throwingEntry = {};
		Object.defineProperty(throwingEntry, 'from', {
			get() {
				throw new Error('corrupt!');
			},
			enumerable: true,
		});
		throwingEntry.to = 41999999;

		expect(() => lookupBinRange('4111111111111111', [throwingEntry])).not.toThrow();
		const result = lookupBinRange('4111111111111111', [throwingEntry]);
		expect(result).toEqual({ matched: false });
	});
});

// ---------------------------------------------------------------------------
// 15–17. restrictbinrange edge cases
// ---------------------------------------------------------------------------

describe('restrictbinrange edge cases return { matched: false }', () => {
	test('restrictbinrange as null returns { matched: false }', () => {
		expect(lookupBinRange('4111111111111111', null)).toEqual({ matched: false });
	});

	test('restrictbinrange as undefined returns { matched: false }', () => {
		expect(lookupBinRange('4111111111111111', undefined)).toEqual({ matched: false });
	});

	test('restrictbinrange as empty array [] returns { matched: false }', () => {
		expect(lookupBinRange('4111111111111111', [])).toEqual({ matched: false });
	});

	test('restrictbinrange as a non-array (string) returns { matched: false }', () => {
		expect(lookupBinRange('4111111111111111', 'not-an-array')).toEqual({ matched: false });
	});

	test('restrictbinrange as a non-array (number) returns { matched: false }', () => {
		expect(lookupBinRange('4111111111111111', 42)).toEqual({ matched: false });
	});
});

// ---------------------------------------------------------------------------
// 18. Matched entry contains exactly the 7 specified fields and no extras
// ---------------------------------------------------------------------------

describe('Matched entry shape', () => {
	test('entry contains exactly the 7 fields: from, to, status, cardType, scheme, type, description', () => {
		// Pass an entry with extra fields — those must NOT appear in the result
		const entryWithExtras = {
			...VISA_ENTRY,
			extraField: 'should-not-appear',
			_id: 'some-mongo-id',
			createdAt: new Date(),
		};
		const result = lookupBinRange('4111111111111111', [entryWithExtras]);
		expect(result.matched).toBe(true);

		const keys = Object.keys(result.entry);
		expect(keys.sort()).toEqual(['cardType', 'description', 'from', 'scheme', 'status', 'to', 'type']);
		// Explicitly check no extras
		expect(result.entry).not.toHaveProperty('extraField');
		expect(result.entry).not.toHaveProperty('_id');
		expect(result.entry).not.toHaveProperty('createdAt');
	});

	test('matched entry contains all 7 fields with correct values', () => {
		const result = lookupBinRange('4111111111111111', [VISA_ENTRY]);
		expect(result.matched).toBe(true);
		expect(result.entry).toHaveProperty('from', 41000000);
		expect(result.entry).toHaveProperty('to', 41999999);
		expect(result.entry).toHaveProperty('status', true);
		expect(result.entry).toHaveProperty('cardType', 'CREDIT');
		expect(result.entry).toHaveProperty('scheme', 'VISA');
		expect(result.entry).toHaveProperty('type', 'CONSUMER');
		expect(result.entry).toHaveProperty('description', 'Visa Credit');
	});
});
