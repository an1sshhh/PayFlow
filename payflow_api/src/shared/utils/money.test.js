const fc = require('fast-check');

const {
	MAX_AMOUNT,
	allocate,
	assertMinorUnits,
	calcFee,
	effectiveBps,
	formatMinor,
	isMinorUnits,
	isSupportedCurrency,
	percentOf,
	sumMinor,
} = require('./money.js');

const amountArb = fc.integer({ min: 0, max: MAX_AMOUNT });
const bpsArb = fc.integer({ min: 0, max: 10000 });

describe('money', () => {
	it('accepts only non-negative safe integers as amounts', () => {
		expect(isMinorUnits(0)).toBe(true);
		expect(isMinorUnits(500000)).toBe(true);
		for (const bad of [-1, 1.5, NaN, Infinity, '100', null, undefined, Number.MAX_SAFE_INTEGER + 1]) {
			expect(isMinorUnits(bad)).toBe(false);
			expect(() => assertMinorUnits(bad)).toThrow(TypeError);
		}
	});

	it('percentOf rounds half up', () => {
		expect(percentOf(500000, 200)).toBe(10000);
		expect(percentOf(500000, 25)).toBe(1250);
		expect(percentOf(25, 200)).toBe(1); // 0.5 -> 1
		expect(percentOf(24, 200)).toBe(0); // 0.48 -> 0
		expect(percentOf(333, 150)).toBe(5); // 4.995 -> 5
		expect(percentOf(0, 10000)).toBe(0);
	});

	it('calcFee = percent + fixed, never more than the amount', () => {
		expect(calcFee(500000, { percentBps: 200, fixed: 0 })).toBe(10000);
		expect(calcFee(500000, { percentBps: 180, fixed: 300 })).toBe(9300);
		expect(calcFee(100, { percentBps: 200, fixed: 300 })).toBe(100);
		expect(calcFee(500000, null)).toBe(0);
		expect(calcFee(500000, {})).toBe(0);
	});

	it('property: fees are integers within [0, amount] and monotonic in the amount', () => {
		fc.assert(
			fc.property(amountArb, bpsArb, fc.integer({ min: 0, max: 100000 }), (amount, percentBps, fixed) => {
				const fee = calcFee(amount, { percentBps, fixed });
				expect(Number.isSafeInteger(fee)).toBe(true);
				expect(fee).toBeGreaterThanOrEqual(0);
				expect(fee).toBeLessThanOrEqual(amount);
				if (amount < MAX_AMOUNT) {
					expect(calcFee(amount + 1, { percentBps, fixed })).toBeGreaterThanOrEqual(fee);
				}
			})
		);
	});

	it('property: percentOf is within half a minor unit of the exact value', () => {
		fc.assert(
			fc.property(amountArb, bpsArb, (amount, bps) => {
				const exactTimesDenominator = BigInt(amount) * BigInt(bps);
				const diff = BigInt(percentOf(amount, bps)) * 10000n - exactTimesDenominator;
				expect(diff > -5000n && diff <= 5000n).toBe(true);
			})
		);
	});

	it('allocate splits by weight and always adds up to the total', () => {
		expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
		expect(allocate(5, [3, 7])).toEqual([2, 3]);
		expect(allocate(0, [1, 2])).toEqual([0, 0]);
		expect(allocate(10, [0, 1])).toEqual([0, 10]);
		expect(() => allocate(10, [0, 0])).toThrow(RangeError);
		expect(() => allocate(10, [])).toThrow(TypeError);
	});

	it('property: allocate conserves money and never over-allocates a part', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 1_000_000_000 }),
				fc.array(fc.integer({ min: 0, max: 100000 }), { minLength: 1, maxLength: 8 }),
				(total, weights) => {
					fc.pre(weights.some((weight) => weight > 0));
					const parts = allocate(total, weights);
					const weightSum = sumMinor(weights);
					expect(sumMinor(parts)).toBe(total);
					parts.forEach((part, index) => {
						expect(Number.isSafeInteger(part)).toBe(true);
						expect(part).toBeGreaterThanOrEqual(Math.floor((total * weights[index]) / weightSum));
						expect(part).toBeLessThanOrEqual(Math.ceil((total * weights[index]) / weightSum));
					});
				}
			)
		);
	});

	it('sumMinor rejects non-integers and overflow', () => {
		expect(sumMinor([1, 2, 3])).toBe(6);
		expect(sumMinor([100, -40])).toBe(60);
		expect(() => sumMinor([1, 0.5])).toThrow(TypeError);
		expect(() => sumMinor([Number.MAX_SAFE_INTEGER, 1])).toThrow(RangeError);
	});

	it('effectiveBps, formatMinor, isSupportedCurrency', () => {
		expect(effectiveBps(500000, 11250)).toBe(225);
		expect(effectiveBps(0, 0)).toBe(0);
		expect(formatMinor(500000)).toBe('INR 5000.00');
		expect(formatMinor(5, 'USD')).toBe('USD 0.05');
		expect(formatMinor(-1250)).toBe('-INR 12.50');
		expect(isSupportedCurrency('INR')).toBe(true);
		expect(isSupportedCurrency('XXX')).toBe(false);
	});
});
