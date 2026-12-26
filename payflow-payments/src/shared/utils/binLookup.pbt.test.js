'use strict';

/**
 * Property-Based Tests for binLookup.js
 * Feature: mrt-card-bin-lookup
 *
 * Uses fast-check for property-based testing.
 * Each test runs a minimum of 100 iterations.
 */

const fc = require('fast-check');
const { lookupBinRange } = require('./binLookup');

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/**
 * Arbitrary that generates a string of exactly `len` digit characters.
 */
const digitString = (len) =>
	fc.array(fc.integer({ min: 0, max: 9 }), { minLength: len, maxLength: len }).map((arr) => arr.join(''));

/**
 * Arbitrary that generates an integer BIN value in [10000000, 99999999]
 * (8-digit range, guarantees leading digit > 0 so padded and unpadded are identical).
 */
const binInteger = () => fc.integer({ min: 10000000, max: 99999999 });

/**
 * Build a minimal valid BIN range entry from numeric from/to values.
 */
const makeEntry = (from, to, overrides = {}) => ({
	from,
	to,
	status: true,
	cardType: 'CREDIT',
	scheme: 'VISA',
	type: 'CONSUMER',
	description: 'Test range',
	...overrides,
});

// The full set of fields that must appear in a matched entry.
const REQUIRED_KEYS = ['from', 'to', 'status', 'cardType', 'scheme', 'type', 'description'];

// ---------------------------------------------------------------------------
// Property 1: BIN extraction strips non-digits and takes first 8 digits
// Feature: mrt-card-bin-lookup, Property 1: BIN extraction strips non-digits and takes first 8 digits
// Validates: Requirements 1.1
// ---------------------------------------------------------------------------

describe('Property 1: BIN extraction strips non-digits and takes first 8 digits', () => {
	test('non-digit characters interspersed in a card number are stripped before BIN extraction', () => {
		// Non-digit characters we will intersperse
		const nonDigitChars = [' ', '-', '\t', '.', '/'];

		fc.assert(
			fc.property(
				// Generate an 8–19 digit card number
				fc.integer({ min: 8, max: 19 }).chain((len) => digitString(len)),
				// Generate insertion positions and characters for noise
				fc.array(
					fc.record({
						pos: fc.integer({ min: 0, max: 50 }),
						char: fc.constantFrom(...nonDigitChars),
					}),
					{ minLength: 0, maxLength: 10 }
				),
				(digits, insertions) => {
					// Build a "noisy" version: insert non-digit chars at sorted positions
					let chars = digits.split('');
					// Insert in reverse-position order to preserve earlier positions
					const sorted = [...insertions].sort((a, b) => b.pos - a.pos);
					for (const { pos, char } of sorted) {
						const clampedPos = Math.min(pos, chars.length);
						chars.splice(clampedPos, 0, char);
					}
					const noisyCardNumber = chars.join('');

					// With an empty range array, no match possible — but no throw either
					let result;
					expect(() => {
						result = lookupBinRange(noisyCardNumber, []);
					}).not.toThrow();

					// Must return no-match (empty restrictbinrange)
					expect(result).toEqual({ matched: false });

					// Now verify the BIN extraction itself: build a range that exactly covers
					// the expected 8-digit BIN so we can confirm it matches
					const expectedBin = digits.substring(0, 8); // first 8 of the raw digit string
					const fromNum = parseInt(expectedBin, 10);
					const range = [makeEntry(fromNum, fromNum)];

					const matchResult = lookupBinRange(noisyCardNumber, range);
					expect(matchResult.matched).toBe(true);
					// The entry returned should have from === fromNum (the exact BIN numeric value)
					if (matchResult.matched) {
						expect(matchResult.entry.from).toBe(fromNum);
					}
				}
			),
			{ numRuns: 100 }
		);
	});
});

// ---------------------------------------------------------------------------
// Property 2: Invalid card inputs always produce no-match
// Feature: mrt-card-bin-lookup, Property 2: Invalid card inputs always produce no-match
// Validates: Requirements 1.2, 6.1, 6.2
// ---------------------------------------------------------------------------

describe('Property 2: Invalid card inputs always produce no-match', () => {
	test('null, undefined, non-string types return { matched: false } without throwing', () => {
		// Arbitrary for definitely-invalid inputs: null, undefined, booleans, numbers, objects, arrays
		const invalidInputArb = fc.oneof(
			fc.constant(null),
			fc.constant(undefined),
			fc.boolean(),
			fc.integer(),
			fc.float(),
			fc.record({ foo: fc.string() }),
			fc.array(fc.integer())
		);

		fc.assert(
			fc.property(invalidInputArb, (invalidInput) => {
				let result;
				expect(() => {
					result = lookupBinRange(invalidInput, [makeEntry(10000000, 99999999)]);
				}).not.toThrow();

				expect(result).toEqual({ matched: false });
				expect(result).not.toHaveProperty('entry');
			}),
			{ numRuns: 100 }
		);
	});

	test('strings with fewer than 6 digits after stripping return { matched: false } without throwing', () => {
		// Generate strings that have 0–5 digit characters total (padded with arbitrary non-digit noise)
		const tooFewDigitsArb = fc.integer({ min: 0, max: 5 }).chain((digitCount) =>
			fc
				.tuple(
					// exactly digitCount digits
					fc
						.array(fc.integer({ min: 0, max: 9 }), {
							minLength: digitCount,
							maxLength: digitCount,
						})
						.map((arr) => arr.join('')),
					// some non-digit noise
					fc.string({ unit: 'grapheme', minLength: 0, maxLength: 20 })
				)
				.map(([digits, noise]) => {
					// interleave: digits + noise (non-digits only from noise)
					const noiseOnly = noise.replace(/\d/g, 'x');
					return digits + noiseOnly;
				})
		);

		fc.assert(
			fc.property(tooFewDigitsArb, (shortInput) => {
				let result;
				expect(() => {
					result = lookupBinRange(shortInput, [makeEntry(0, 99999999)]);
				}).not.toThrow();

				expect(result).toEqual({ matched: false });
				expect(result).not.toHaveProperty('entry');
			}),
			{ numRuns: 100 }
		);
	});
});

// ---------------------------------------------------------------------------
// Property 3: Zero-padded lexicographic comparison preserves numeric ordering
// Feature: mrt-card-bin-lookup, Property 3: Zero-padded lexicographic comparison preserves numeric ordering
// Validates: Requirements 1.4
// ---------------------------------------------------------------------------

describe('Property 3: Zero-padded lexicographic comparison preserves numeric ordering', () => {
	test('a BIN numerically inside [from, to] always matches; outside never matches', () => {
		fc.assert(
			fc.property(
				// Generate a BIN value (as 8-digit number, 10000000–99999999)
				binInteger(),
				// Generate from ≤ BIN and to ≥ BIN (so BIN is inside the range)
				fc.integer({ min: 10000000, max: 99999999 }).chain((bin) =>
					fc.tuple(
						fc.integer({ min: 10000000, max: bin }), // from ≤ bin
						fc.integer({ min: bin, max: 99999999 }), // to ≥ bin
						fc.constant(bin)
					)
				),
				(_ignored, [from, to, bin]) => {
					const cardNumber = String(bin); // exact 8-digit card number
					const range = [makeEntry(from, to)];

					const result = lookupBinRange(cardNumber, range);

					// Numeric: bin >= from && bin <= to → must match
					expect(result.matched).toBe(true);
				}
			),
			{ numRuns: 100 }
		);
	});

	test('a BIN numerically outside [from, to] never matches', () => {
		fc.assert(
			fc.property(
				// Generate from and to for a range, then a BIN strictly outside it
				fc
					.integer({ min: 10000000, max: 89999999 })
					.chain((from) =>
						fc.tuple(
							fc.constant(from),
							fc.integer({ min: from, max: from + 9999999 }) // to
						)
					)
					.chain(([from, to]) =>
						fc.tuple(
							fc.constant(from),
							fc.constant(to),
							// BIN strictly above `to` (still 8-digit)
							fc.integer({ min: to + 1, max: 99999999 })
						)
					),
				([from, to, binAbove]) => {
					const cardNumber = String(binAbove);
					const range = [makeEntry(from, to)];
					const result = lookupBinRange(cardNumber, range);
					// BIN > to → must NOT match
					expect(result.matched).toBe(false);
				}
			),
			{ numRuns: 100 }
		);
	});
});

// ---------------------------------------------------------------------------
// Property 4: First-match semantics on valid array
// Feature: mrt-card-bin-lookup, Property 4: First-match semantics on valid array
// Validates: Requirements 2.1, 2.4
// ---------------------------------------------------------------------------

describe('Property 4: First-match semantics on valid array', () => {
	test('when multiple entries cover the BIN, the first one in the array is returned', () => {
		fc.assert(
			fc.property(
				// Pick a BIN that fits in 8 digits
				binInteger(),
				// Generate extra entries (some matching, some not) to fill positions after index 0
				fc.array(fc.integer({ min: 1, max: 5 }), { minLength: 1, maxLength: 5 }),
				(bin, extras) => {
					const cardNumber = String(bin);

					// Entry at index 0 — always covers the BIN exactly
					const firstEntry = makeEntry(bin, bin, {
						cardType: 'DEBIT',
						description: 'FIRST_ENTRY',
					});

					// Additional entries — also covering the BIN (overlapping)
					const subsequentEntries = extras.map((_, i) =>
						makeEntry(bin, bin, {
							cardType: 'CREDIT',
							description: `ENTRY_${i + 1}`,
						})
					);

					const range = [firstEntry, ...subsequentEntries];
					const result = lookupBinRange(cardNumber, range);

					expect(result.matched).toBe(true);
					if (result.matched) {
						// The returned entry must be the first one
						expect(result.entry.description).toBe('FIRST_ENTRY');
						expect(result.entry.cardType).toBe('DEBIT');
					}
				}
			),
			{ numRuns: 100 }
		);
	});

	test('when only later entries cover the BIN (index > 0 is first match), that entry is returned', () => {
		fc.assert(
			fc.property(binInteger(), fc.integer({ min: 1, max: 4 }), (bin, offset) => {
				const cardNumber = String(bin);

				// Entries before the match: ranges that DON'T cover bin
				// Use a range entirely above bin to guarantee no overlap
				const nonMatchingEntry = makeEntry(Math.min(bin + 1, 99999999), 99999999, { description: 'NO_MATCH' });

				// Matching entry at position `offset`
				const matchingEntry = makeEntry(bin, bin, { description: 'MATCH' });

				// Build array: [nonMatch * offset, match, ...]
				const range = [...Array(offset).fill(nonMatchingEntry), matchingEntry];

				const result = lookupBinRange(cardNumber, range);

				// If bin === 99999999, nonMatchingEntry from = 99999999+1 overflows — skip
				if (bin < 99999999) {
					expect(result.matched).toBe(true);
					if (result.matched) {
						expect(result.entry.description).toBe('MATCH');
					}
				}
			}),
			{ numRuns: 100 }
		);
	});
});

// ---------------------------------------------------------------------------
// Property 5: No-match on empty or absent config
// Feature: mrt-card-bin-lookup, Property 5: No-match on empty or absent config
// Validates: Requirements 2.2, 2.3
// ---------------------------------------------------------------------------

describe('Property 5: No-match on empty or absent config', () => {
	test('null, undefined, empty array, and non-array restrictbinrange always return { matched: false }', () => {
		// Generate a valid 16-digit card number
		const validCardArb = digitString(16);

		// Arbitrary for invalid/empty configs
		const invalidConfigArb = fc.oneof(
			fc.constant(null),
			fc.constant(undefined),
			fc.constant([]),
			fc.boolean(),
			fc.integer(),
			fc.string(),
			fc.record({ from: fc.integer(), to: fc.integer() }) // object, not array
		);

		fc.assert(
			fc.property(validCardArb, invalidConfigArb, (cardNumber, config) => {
				let result;
				expect(() => {
					result = lookupBinRange(cardNumber, config);
				}).not.toThrow();

				expect(result).toEqual({ matched: false });
			}),
			{ numRuns: 100 }
		);
	});
});

// ---------------------------------------------------------------------------
// Property 6: Persist field set is exactly the 7 specified fields
// Feature: mrt-card-bin-lookup, Property 6: Persist field set is exactly the 7 specified fields
// Validates: Requirements 3.1
// ---------------------------------------------------------------------------

describe('Property 6: Persist field set is exactly the 7 specified fields', () => {
	test('matched entry always has exactly the 7 required keys, with null for absent source fields', () => {
		// Fixed anchor BIN — the card number will always match this range
		const bin = 41234567;
		const cardNumber = String(bin);

		// For the 5 non-range fields (status, cardType, scheme, type, description),
		// optionally include each one. from/to are always set to the anchor bin to ensure a match.
		const optionalNonRangeFieldsArb = fc.record({
			status: fc.option(fc.boolean(), { nil: undefined }),
			cardType: fc.option(fc.string({ minLength: 1, maxLength: 10 }), { nil: undefined }),
			scheme: fc.option(fc.string({ minLength: 1, maxLength: 10 }), { nil: undefined }),
			type: fc.option(fc.string({ minLength: 1, maxLength: 10 }), { nil: undefined }),
			description: fc.option(fc.string({ minLength: 1, maxLength: 30 }), { nil: undefined }),
		});

		// Arbitrary for extra fields (keys not in REQUIRED_KEYS and not prototype-conflicting)
		// that should NOT leak into the result entry
		const protoKeys = new Set(Object.getOwnPropertyNames(Object.prototype));
		const extraFieldsArb = fc.dictionary(
			fc.string({ minLength: 1, maxLength: 8 }).filter((s) => !REQUIRED_KEYS.includes(s) && !protoKeys.has(s)),
			fc.string()
		);

		fc.assert(
			fc.property(optionalNonRangeFieldsArb, extraFieldsArb, (optFields, extraFields) => {
				// Build the source entry:
				//   - from/to are always the anchor BIN (guarantees a match)
				//   - other 5 fields are optional (some may be absent)
				//   - extra fields should never appear in the output
				const sourceEntry = {
					from: bin,
					to: bin,
					...extraFields, // extra noise fields
				};

				// Add each optional field only if it is not undefined
				for (const key of ['status', 'cardType', 'scheme', 'type', 'description']) {
					if (optFields[key] !== undefined) {
						sourceEntry[key] = optFields[key];
					}
				}

				const result = lookupBinRange(cardNumber, [sourceEntry]);

				// The anchor ensures from=bin, to=bin → always a match
				expect(result.matched).toBe(true);

				if (result.matched) {
					const entryKeys = Object.keys(result.entry);

					// Must have exactly these 7 keys — no more, no fewer
					expect(entryKeys.sort()).toEqual([...REQUIRED_KEYS].sort());

					// For each required key: if absent in source, must be null in result
					for (const key of REQUIRED_KEYS) {
						if (!(key in sourceEntry)) {
							expect(result.entry[key]).toBeNull();
						}
					}

					// Extra fields must NOT be present in the result (own property check)
					for (const extraKey of Object.keys(extraFields)) {
						if (!REQUIRED_KEYS.includes(extraKey)) {
							expect(Object.prototype.hasOwnProperty.call(result.entry, extraKey)).toBe(false);
						}
					}
				}
			}),
			{ numRuns: 100 }
		);
	});
});
