const { convertRefundAmount } = require('./common.js');
const { AcqName, Type } = require('../../modules/payment/acquirers/acqNames.js');

// The acquirer clients mock `convertRefundAmount` in their own suites, so the
// unit mapping itself is only covered here. Getting an entry wrong moves real
// money by 100x, so each case asserts the concrete converted value.
describe('convertRefundAmount', () => {
	// System refund amounts are held in minor units; Airwallex `/pa/refunds/create`
	// takes major units, matching the amount on the payment intent.
	describe('Airwallex (major units)', () => {
		it.each([
			[Type.nonseamless, 'NSL'],
			[Type.seamless, 'SL'],
		])('converts minor units to major for %s', (type) => {
			expect(convertRefundAmount(888, AcqName.airwallex, type)).toBe(8.88);
			expect(convertRefundAmount(1000, AcqName.airwallex, type)).toBe(10);
			expect(convertRefundAmount(8, AcqName.airwallex, type)).toBe(0.08);
		});

		it('accepts lower-cased and padded acquirer/type input', () => {
			expect(convertRefundAmount(888, ' airwallex ', 'nsl')).toBe(8.88);
		});
	});

	// CCAvenue's `refundOrder` takes major units, the same trap as Airwallex.
	// Observed live 2026-08-07: a request for `amount: 100` (₹1.00 in minor units)
	// reached CCAvenue as `refund_amount: "100"` and was accepted as ₹100.
	describe('CCAvenue (major units)', () => {
		it.each([
			[Type.nonseamless, 'NSL'],
			[Type.seamless, 'SL'],
		])('converts minor units to major for %s', (type) => {
			// The exact case that over-refunded: ₹1.00 must reach CCAvenue as 1, not 100.
			expect(convertRefundAmount(100, AcqName.ccavenue, type)).toBe(1);
			expect(convertRefundAmount(10200, AcqName.ccavenue, type)).toBe(102);
			expect(convertRefundAmount(50, AcqName.ccavenue, type)).toBe(0.5);
		});

		it('is NOT on the raw pass-through path', () => {
			// Guards the regression directly: if CCAvenue is ever moved back to
			// rawFormatCombinations these become equal and every refund is 100x.
			expect(convertRefundAmount(10200, AcqName.ccavenue, Type.nonseamless)).not.toBe(10200);
			expect(convertRefundAmount(10200, AcqName.ccavenue, Type.seamless)).not.toBe(10200);
		});
	});

	describe('neighbouring acquirers are unaffected', () => {
		it('keeps minor-unit acquirers in minor units', () => {
			expect(convertRefundAmount(888, AcqName.adyen, Type.nonseamless)).toBe(88800);
		});

		it('passes Stripe minor-unit refunds through unchanged (no 100x)', () => {
			expect(convertRefundAmount(100, AcqName.stripe, Type.seamless)).toBe(100);
			expect(convertRefundAmount(100, AcqName.stripe, Type.nonseamless)).toBe(100);
			expect(convertRefundAmount(888, AcqName.stripe, Type.seamless)).toBe(888);
		});

		it('passes raw-format acquirers through untouched', () => {
			expect(convertRefundAmount(888, AcqName.razorpay, Type.nonseamless)).toBe(888);
		});

		it('still divides the pre-existing decimal-format acquirers', () => {
			expect(convertRefundAmount(888, AcqName.ngenius, Type.nonseamless)).toBe(8.88);
		});
	});

	it('rejects a missing acquirer name', () => {
		expect(() => convertRefundAmount(888, undefined, Type.nonseamless)).toThrow(
			'Acquirer name is required and must be a string.'
		);
	});
});
