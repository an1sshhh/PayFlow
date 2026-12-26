jest.mock('../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('./logger.js', () => ({ extraLogger: jest.fn().mockResolvedValue(undefined) }));

const fc = require('fast-check');

const { detectCardBrand, extractCardBin, recordCardBin } = require('./cardBin.js');
const { extraLogger } = require('./logger.js');
const Order = require('../../database/models/order.js');

const orderWithCard = (cardNumber, cardType) => ({
	_id: '665f1b2c3d4e5f6a7b8c9d0e',
	trans_id: 'abc123',
	payment_method_details: { type: 'CARD', card_details: { card_number: cardNumber, card_type: cardType } },
});

describe('extractCardBin', () => {
	it.each([
		['4111111111111111', '41111111'], // Visa 16
		['378282246310005', '37828224'], // Amex 15
		['6011111111111117', '60111111'], // Discover
		['4111 1111 1111 1111', '41111111'], // spaced
		['4111-1111-1111-1111', '41111111'], // dashed
		['6759649826438453123', '67596498'], // 19 digits
		['411111111111', '41111111'], // 12 digits
		[4111111111111111, '41111111'], // number
	])('%s → %s', (pan, bin) => {
		expect(extractCardBin(pan)).toBe(bin);
	});

	it.each([
		[undefined],
		[null],
		[''],
		['41111111111'], // 11 digits
		['41111111111111111111'], // 20 digits
		['************1111'], // masked
		['q83kd9+/aa==:Zm9vYmFy'], // encrypted iv:data
		['4111abcd11111111'],
	])('returns null for %p', (value) => {
		expect(extractCardBin(value)).toBeNull();
	});

	it('always returns the first 8 digits of any 12–19 digit PAN', () => {
		expect(() =>
			fc.assert(fc.property(fc.stringMatching(/^\d{12,19}$/), (pan) => extractCardBin(pan) === pan.slice(0, 8)))
		).not.toThrow();
	});
});

describe('detectCardBrand', () => {
	it.each([
		['4111111111111111', 'VISA'],
		['4572690000000046', 'VISA'],
		['5123450000000008', 'MASTERCARD'],
		['2303770000000408', 'MASTERCARD'], // 2-series
		['2720990000000000', 'MASTERCARD'],
		['378282246310005', 'AMEX'],
		['341111111111111', 'AMEX'],
		['6011111111111117', 'DISCOVER'],
		['6445000000000000', 'DISCOVER'],
		['6511000000000000', 'DISCOVER'],
		['6521500000000000', 'RUPAY'], // carved out of Discover's 65
		['6529000000000000', 'RUPAY'],
		['6070000000000000', 'RUPAY'],
		['5085000000000000', 'RUPAY'],
		['6200000000000000', 'UNIONPAY'],
		['3530111333300000', 'JCB'],
		['30569309025904', 'DINERS'],
		['36000000000008', 'DINERS'],
		['4111 1111 1111 1111', 'VISA'], // spaced
	])('%s → %s', (pan, brand) => {
		expect(detectCardBrand(pan)).toBe(brand);
	});

	it.each([['2210000000000000'], ['9999999999999999'], [''], [null], [undefined]])('returns null for %p', (pan) => {
		expect(detectCardBrand(pan)).toBeNull();
	});
});

describe('recordCardBin', () => {
	beforeEach(() => jest.clearAllMocks());

	it('writes card_details with the 8-digit BIN and the detected brand (page sent CC)', async () => {
		Order.updateOne.mockResolvedValue({ modifiedCount: 1 });

		const result = await recordCardBin('req-1', orderWithCard('2303770000000408', 'CC'));

		expect(result).toEqual({ card_bin: '23037700', card_type: 'MASTERCARD' });
		expect(Order.updateOne).toHaveBeenCalledWith(
			{ _id: '665f1b2c3d4e5f6a7b8c9d0e' },
			{ $set: { card_details: { card_bin: '23037700', card_type: 'MASTERCARD' } } }
		);
	});

	it('detects the brand even when the page sent no card_type', async () => {
		Order.updateOne.mockResolvedValue({ modifiedCount: 1 });

		expect(await recordCardBin('req-1', orderWithCard('4111111111111111'))).toEqual({
			card_bin: '41111111',
			card_type: 'VISA',
		});
	});

	it('keeps MADA / JAYWAN sent by the page (co-badged on Visa/Mastercard ranges)', async () => {
		Order.updateOne.mockResolvedValue({ modifiedCount: 1 });

		expect(await recordCardBin('req-1', orderWithCard('4406470000000000', 'MADA'))).toEqual({
			card_bin: '44064700',
			card_type: 'MADA',
		});
		expect(await recordCardBin('req-1', orderWithCard('6690000000000000', 'jaywan'))).toEqual({
			card_bin: '66900000',
			card_type: 'JAYWAN',
		});
	});

	it('ignores a non-MADA brand the page sent and uses the detected one', async () => {
		Order.updateOne.mockResolvedValue({ modifiedCount: 1 });

		// page claims VISA, card is a Mastercard
		expect((await recordCardBin('req-1', orderWithCard('5123450000000008', 'VISA'))).card_type).toBe('MASTERCARD');
	});

	it('stores card_type as null for an unknown brand', async () => {
		Order.updateOne.mockResolvedValue({ modifiedCount: 1 });

		expect((await recordCardBin('req-1', orderWithCard('9999990000000000', 'CC'))).card_type).toBeNull();
	});

	it('does nothing when the order has no plain card number', async () => {
		expect(await recordCardBin('req-1', { _id: 'x', payment_method_details: { type: 'UPI' } })).toBeNull();
		expect(await recordCardBin('req-1', orderWithCard('****1111'))).toBeNull();
		expect(await recordCardBin('req-1', undefined)).toBeNull();
		expect(Order.updateOne).not.toHaveBeenCalled();
	});

	it('does nothing when the order has no _id', async () => {
		const order = orderWithCard('4111111111111111');
		delete order._id;
		expect(await recordCardBin('req-1', order)).toBeNull();
		expect(Order.updateOne).not.toHaveBeenCalled();
	});

	it('never throws on a DB failure and logs without the PAN', async () => {
		Order.updateOne.mockRejectedValue(new Error('db down'));

		await expect(recordCardBin('req-1', orderWithCard('4111111111111111'))).resolves.toBeNull();

		expect(extraLogger).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(extraLogger.mock.calls[0])).not.toContain('4111111111111111');
	});
});
