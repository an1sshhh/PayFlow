const { isValidMongoId } = require('./index.js');

describe('isValidMongoId()', () => {
	test('returns true for a valid 24-hex string', () => {
		expect(isValidMongoId('507f1f77bcf86cd799439011')).toBe(true);
	});

	test('returns false for too short or too long strings', () => {
		expect(isValidMongoId('507f1f77bcf86cd79943901')).toBe(false); // 23 chars
		expect(isValidMongoId('507f1f77bcf86cd79943901122')).toBe(false); // 26 chars
	});

	test('returns false for non-hex characters', () => {
		expect(isValidMongoId('zzzzzzzzzzzzzzzzzzzzzzzz')).toBe(false);
		expect(isValidMongoId('507f1f77bcf86cd79943901G')).toBe(false); // 'G' invalid
	});

	test('returns false for an empty or non-string value', () => {
		expect(isValidMongoId('')).toBe(false);
		expect(isValidMongoId(null)).toBe(false);
		expect(isValidMongoId('123456789012345678901234')).toBe(false);
	});
});
