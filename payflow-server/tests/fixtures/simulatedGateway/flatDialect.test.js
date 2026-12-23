const fc = require('fast-check');

const FlatDialectClient = require('./flatDialect.js');
const { MAX_AMOUNT } = require('../../../src/shared/utils/money.js');

const { toMajorString, toMinorUnits } = FlatDialectClient;

describe('sim_alpha money format', () => {
	it('minor units -> decimal string -> minor units is the identity (no float anywhere)', () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: MAX_AMOUNT }), (minor) => {
				const text = toMajorString(minor);
				expect(text).toMatch(/^\d+\.\d{2}$/);
				expect(toMinorUnits(text)).toBe(minor);
			}),
			{ numRuns: 2000 }
		);
	});

	it('formats and parses the usual shapes', () => {
		expect(toMajorString(500000)).toBe('5000.00');
		expect(toMajorString(5)).toBe('0.05');
		expect(toMajorString(0)).toBe('0.00');
		expect(toMinorUnits('5000')).toBe(500000);
		expect(toMinorUnits('5000.5')).toBe(500050);
		expect(toMinorUnits('0.07')).toBe(7);
		expect(toMinorUnits('')).toBe(0);
		expect(toMinorUnits(null)).toBe(0);
	});

	it('refuses what is not an amount', () => {
		expect(() => toMajorString(-1)).toThrow(TypeError);
		expect(() => toMajorString(1.5)).toThrow(TypeError);
		expect(() => toMinorUnits('12.345')).toThrow(TypeError);
		expect(() => toMinorUnits('-3.00')).toThrow(TypeError);
		expect(() => toMinorUnits('1e3')).toThrow(TypeError);
	});
});
