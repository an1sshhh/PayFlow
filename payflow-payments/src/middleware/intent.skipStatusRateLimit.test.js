/**
 * simpleValidateMerchant and the per-merchant skip of the status-check rate limit.
 *
 * The status route reads `skip_status_check_rate_limit` from the merchant on every call (no cache), and hands the
 * controller a strict boolean: only a stored `true` is `true`.
 */

jest.mock('../../geoip/lib/geoip.js', () => ({ lookup: jest.fn() }));
jest.mock('../cache/index.js', () => ({ getCache: jest.fn(), setCache: jest.fn(), deleteCache: jest.fn() }));
jest.mock('./txnIpAudit.js', () => ({ startTxnIpAudit: jest.fn() }));
jest.mock('../database/models/merchant.js', () => ({ findOne: jest.fn() }));
jest.mock('../database/models/order.js', () => ({ findOne: jest.fn() }));
jest.mock('../database/models/txnIpAudit.js', () => ({
	TXN_IP_AUDIT_TYPES: { BALANCE_INQUIRY: 'balance_inquiry', INTENT: 'intent' },
	TXN_IP_AUDIT_COMMENTS: {
		IP_WHITELISTED: 'IP whitelisted',
		IP_NOT_WHITELISTED: 'IP not whitelisted',
		IP_WHITELIST_NOT_CONFIGURED: 'IP whitelisting not configured',
	},
}));
jest.mock('../shared/utils/logger.js', () => ({ enrichLogWithOrder: jest.fn(), extraLogger: jest.fn() }));

const { simpleValidateMerchant } = require('./intent.js');
const Merchant = require('../database/models/merchant.js');

// No monitoring block, so the IP whitelist check is skipped and only the merchant lookup matters here.
const merchantRecord = {
	_id: '68ca60aa63b1be09011c0b1d',
	mid: 'MID001',
	name: 'Test Merchant',
	status: 'A',
};

const mockMerchant = (record) => Merchant.findOne.mockReturnValue({ lean: () => Promise.resolve(record) });

const buildReq = () => ({
	headers: { mid: 'MID001', password: 'secret' },
	requestId: 'req-1',
	body: { identifier: 'TXN-1' },
});

// Runs simpleValidateMerchant and returns what it passed to `next` (undefined means the request went through).
const run = async (req) => {
	let error;
	await simpleValidateMerchant(req, { locals: {} }, (err) => {
		error = err;
	});
	return error;
};

describe('simpleValidateMerchant: skip_status_check_rate_limit', () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it('attaches true when the stored value is true', async () => {
		mockMerchant({ ...merchantRecord, skip_status_check_rate_limit: true });
		const req = buildReq();

		expect(await run(req)).toBeUndefined();
		expect(req.body.merchant.skip_status_check_rate_limit).toBe(true);
	});

	it('attaches false when the field is missing', async () => {
		mockMerchant(merchantRecord);
		const req = buildReq();

		expect(await run(req)).toBeUndefined();
		expect(req.body.merchant.skip_status_check_rate_limit).toBe(false);
	});

	it.each(['true', 1, null, 'yes'])('attaches false when the stored value is %p', async (value) => {
		mockMerchant({ ...merchantRecord, skip_status_check_rate_limit: value });
		const req = buildReq();

		expect(await run(req)).toBeUndefined();
		expect(req.body.merchant.skip_status_check_rate_limit).toBe(false);
	});

	it('asks the database for the field', async () => {
		mockMerchant(merchantRecord);

		await run(buildReq());

		expect(Merchant.findOne).toHaveBeenCalledWith(
			expect.objectContaining({ mid: 'MID001' }),
			expect.objectContaining({ skip_status_check_rate_limit: 1 })
		);
	});

	it("does not carry one merchant's flag to the next call", async () => {
		mockMerchant({ ...merchantRecord, skip_status_check_rate_limit: true });
		const first = buildReq();
		await run(first);

		mockMerchant(merchantRecord);
		const second = buildReq();
		await run(second);

		expect(first.body.merchant.skip_status_check_rate_limit).toBe(true);
		expect(second.body.merchant.skip_status_check_rate_limit).toBe(false);
	});
});
