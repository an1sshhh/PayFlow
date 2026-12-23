const { Currencies, DEFAULT_CURRENCY } = require('../../types/paymentMethods.js');

/**
 * Money is ALWAYS an integer number of minor units (INR 5,000.00 = 500000 paise).
 * Percentages are integers in basis points (200 bps = 2.00 %). No floats ever touch an amount.
 */

const BPS_DENOMINATOR = 10000;
/** Largest amount accepted for one payment (minor units): keeps amount * bps inside safe integers. */
const MAX_AMOUNT = 100_000_000_000;

/** @returns {boolean} true for a safe integer >= 0 */
function isMinorUnits(value) {
	return Number.isSafeInteger(value) && value >= 0;
}

/** Throws a TypeError unless `value` is a non-negative safe integer. @returns {number} value */
function assertMinorUnits(value, name = 'amount') {
	if (!isMinorUnits(value)) {
		throw new TypeError(`${name} must be a non-negative integer number of minor units (received ${value})`);
	}
	return value;
}

/**
 * `bps` basis points of `amount`, rounded half up, in pure integer arithmetic.
 * @param {number} amount minor units
 * @param {number} bps basis points (0-10000)
 * @returns {number} minor units
 */
function percentOf(amount, bps) {
	assertMinorUnits(amount);
	assertMinorUnits(bps, 'bps');
	return Math.floor((amount * bps + BPS_DENOMINATOR / 2) / BPS_DENOMINATOR);
}

/**
 * Fee for an amount under a "percent + fixed" fee model. The fee never exceeds the amount.
 * @param {number} amount minor units
 * @param {{ percentBps?: number, fixed?: number } | null | undefined} feeModel
 * @returns {number} fee in minor units (0 when there is no fee model)
 */
function calcFee(amount, feeModel) {
	assertMinorUnits(amount);
	if (!feeModel) return 0;
	const percentBps = feeModel.percentBps ?? 0;
	const fixed = feeModel.fixed ?? 0;
	const fee = percentOf(amount, percentBps) + assertMinorUnits(fixed, 'fixed');
	return Math.min(fee, amount);
}

/**
 * Fee expressed in basis points of the amount (rounded half up). 0 for a zero amount.
 * @returns {number} basis points
 */
function effectiveBps(amount, fee) {
	assertMinorUnits(amount);
	assertMinorUnits(fee, 'fee');
	if (amount === 0) return 0;
	return Math.floor((fee * BPS_DENOMINATOR + amount / 2) / amount);
}

/** @param {number[]} amounts @returns {number} checked integer sum */
function sumMinor(amounts) {
	let total = 0;
	for (const amount of amounts) {
		if (!Number.isSafeInteger(amount)) throw new TypeError(`sumMinor: ${amount} is not an integer amount`);
		total += amount;
	}
	if (!Number.isSafeInteger(total)) throw new RangeError('sumMinor: total exceeds the safe integer range');
	return total;
}

/**
 * Splits `total` into parts proportional to `weights` so that the parts always add up to
 * exactly `total` (largest remainder method). Use it whenever an amount is divided.
 * @param {number} total minor units
 * @param {number[]} weights non-negative integers, at least one > 0
 * @returns {number[]} one integer part per weight
 */
function allocate(total, weights) {
	assertMinorUnits(total, 'total');
	if (!Array.isArray(weights) || weights.length === 0)
		throw new TypeError('allocate: weights must be a non-empty array');
	weights.forEach((weight) => assertMinorUnits(weight, 'weight'));
	const weightSum = sumMinor(weights);
	if (weightSum === 0) throw new RangeError('allocate: at least one weight must be greater than 0');

	const parts = weights.map((weight) => Math.floor((total * weight) / weightSum));
	const remainders = weights.map((weight, index) => ({ index, remainder: (total * weight) % weightSum }));
	let leftover = total - sumMinor(parts);
	remainders.sort((a, b) => b.remainder - a.remainder || a.index - b.index);
	for (let i = 0; leftover > 0; i++, leftover--) parts[remainders[i % remainders.length].index] += 1;
	return parts;
}

/**
 * Display only (logs, descriptions): 500000 -> "5000.00". Never parse the result back.
 * @returns {string}
 */
function formatMinor(amount, currency = DEFAULT_CURRENCY) {
	const sign = amount < 0 ? '-' : '';
	const absolute = Math.abs(amount);
	const major = Math.floor(absolute / 100);
	const minor = String(absolute % 100).padStart(2, '0');
	return `${sign}${currency} ${major}.${minor}`;
}

/** @returns {boolean} */
function isSupportedCurrency(currency) {
	return Currencies.includes(currency);
}

module.exports = {
	BPS_DENOMINATOR,
	MAX_AMOUNT,
	isMinorUnits,
	assertMinorUnits,
	percentOf,
	calcFee,
	effectiveBps,
	sumMinor,
	allocate,
	formatMinor,
	isSupportedCurrency,
};
