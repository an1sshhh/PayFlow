jest.mock('../database/models/merchant.js', () => ({ findById: jest.fn() }));
jest.mock('../database/models/order.js', () => ({ findOne: jest.fn() }));
jest.mock('../shared/utils/logger.js', () => ({ enrichLogWithOrder: jest.fn().mockResolvedValue() }));

const { checkRefundAccess } = require('./refundAccess.js');
const Merchant = require('../database/models/merchant.js');
const Order = require('../database/models/order.js');

const lean = (value) => ({ lean: jest.fn().mockResolvedValue(value) });

const run = async ({ merchant, headers = {}, panel, orderAcquirer } = {}) => {
	Merchant.findById.mockReturnValue(lean(panel));
	Order.findOne.mockReturnValue(lean(orderAcquirer ? { acquirer_id: orderAcquirer } : null));
	const req = {
		headers,
		body: { transaction_id: 'TXN1', amount: 100, merchant: { id: 'm1', acquirers: [], ...merchant } },
	};
	const next = jest.fn();
	await checkRefundAccess(req, {}, next);
	return next.mock.calls[0][0];
};

const STORED = 'stored-merchant-hash';

describe('checkRefundAccess — merchant-panel override', () => {
	beforeEach(() => jest.clearAllMocks());

	it('allows the refund when allow_refund is not false, without reading the override', async () => {
		expect(await run({ merchant: { allow_refund: true } })).toBeUndefined();
		expect(Merchant.findById).not.toHaveBeenCalled();
	});

	it('allows when allow_refund is false, the flag is true and the hash matches', async () => {
		const error = await run({
			merchant: { allow_refund: false },
			headers: { merchant_hash: STORED },
			panel: { allow_merchant_refund: true, merchant_hash: STORED },
		});
		expect(error).toBeUndefined();
	});

	it('accepts the hash from the hyphenated merchant-hash header (what the merchant panel sends)', async () => {
		const error = await run({
			merchant: { allow_refund: false },
			headers: { 'merchant-hash': STORED },
			panel: { allow_merchant_refund: true, merchant_hash: STORED },
		});
		expect(error).toBeUndefined();
	});

	it.each([
		['no merchant_hash header', {}, { allow_merchant_refund: true, merchant_hash: STORED }],
		['empty merchant_hash header', { merchant_hash: '' }, { allow_merchant_refund: true, merchant_hash: STORED }],
		['wrong hash', { merchant_hash: 'wrong' }, { allow_merchant_refund: true, merchant_hash: STORED }],
		['flag false', { merchant_hash: STORED }, { allow_merchant_refund: false, merchant_hash: STORED }],
		['flag missing', { merchant_hash: STORED }, { merchant_hash: STORED }],
		['no hash stored', { merchant_hash: '' }, { allow_merchant_refund: true, merchant_hash: '' }],
		['stored hash missing', { merchant_hash: 'undefined' }, { allow_merchant_refund: true }],
		['merchant not found', { merchant_hash: STORED }, null],
	])('blocks with 403 when allow_refund is false and: %s', async (_name, headers, panel) => {
		const error = await run({ merchant: { allow_refund: false }, headers, panel });
		expect(error.statusCode).toBe(403);
		expect(error.message).toMatch(/disabled for this merchant/);
	});

	it('still applies the acquirer-level block after a successful override', async () => {
		const error = await run({
			merchant: { allow_refund: false, acquirers: [{ name: 'ACQ', allow_refund: false }] },
			headers: { merchant_hash: STORED },
			panel: { allow_merchant_refund: true, merchant_hash: STORED },
			orderAcquirer: 'ACQ',
		});
		expect(error.statusCode).toBe(403);
		expect(error.message).toMatch(/disabled for this acquirer/);
	});
});
