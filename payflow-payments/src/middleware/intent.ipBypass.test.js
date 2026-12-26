jest.mock('../../geoip/lib/geoip.js', () => ({ lookup: jest.fn() }));
jest.mock('../cache/index.js', () => ({ getCache: jest.fn(), setCache: jest.fn(), deleteCache: jest.fn() }));
jest.mock('./txnIpAudit.js', () => ({ startTxnIpAudit: jest.fn() }));
jest.mock('../database/models/merchant.js', () => ({ findOne: jest.fn() }));
jest.mock('../database/models/order.js', () => ({}));
jest.mock('../database/models/txnIpAudit.js', () => ({
	TXN_IP_AUDIT_TYPES: { BALANCE_INQUIRY: 'balance_inquiry', INTENT: 'intent' },
	TXN_IP_AUDIT_COMMENTS: {
		IP_WHITELISTED: 'IP whitelisted',
		IP_NOT_WHITELISTED: 'IP not whitelisted',
		IP_WHITELIST_NOT_CONFIGURED: 'IP whitelisting not configured',
	},
}));
jest.mock('../shared/utils/logger.js', () => ({ enrichLogWithOrder: jest.fn() }));

const { bypassIpWhitelist, validateMerchant } = require('./intent.js');
const { startTxnIpAudit } = require('./txnIpAudit.js');
const Merchant = require('../database/models/merchant.js');

const WHITELISTED_IP = '203.0.113.10';
const CUSTOMER_IP = '198.51.100.77';

const merchantRecord = {
	_id: '68ca60aa63b1be09011c0b1d',
	mid: 'MID001',
	name: 'Test Merchant',
	status: 'A',
	monitoring: { whitelistipaddress: [{ value: WHITELISTED_IP, status: 'Active' }] },
};

const buildReq = (ip) => ({
	headers: { mid: 'MID001', password: 'secret', 'x-forwarded-for': ip },
	body: {},
	params: { txnId: 'enbd0001' },
	baseUrl: '/api',
	route: { path: '/ENBD/balance-inquiry/:txnId' },
});

// Runs the route's middleware chain the way Express would, and returns what reached `next` last.
const runChain = async (middlewares, req) => {
	const res = { locals: {} };
	let outcome = 'no-next-called';
	for (const middleware of middlewares) {
		let called = false;
		let error;
		await middleware(req, res, (err) => {
			called = true;
			error = err;
		});
		if (!called) break;
		if (error) return error;
		outcome = undefined;
	}
	return outcome;
};

describe('IP whitelist bypass for browser-called routes', () => {
	beforeEach(() => {
		jest.clearAllMocks();
		Merchant.findOne.mockReturnValue({ lean: () => Promise.resolve(merchantRecord) });
	});

	it('a route without the bypass still rejects an IP that is not on the whitelist (403)', async () => {
		const error = await runChain([validateMerchant], buildReq(CUSTOMER_IP));
		expect(error).toEqual(expect.objectContaining({ statusCode: 403 }));
	});

	it('the same request is let through when the route uses the bypass', async () => {
		const req = buildReq(CUSTOMER_IP);
		expect(await runChain([bypassIpWhitelist, validateMerchant], req)).toBeUndefined();
		expect(req.body.merchant).toMatchObject({ mid: 'MID001', name: 'Test Merchant' });
	});

	it('a whitelisted IP passes either way', async () => {
		expect(await runChain([validateMerchant], buildReq(WHITELISTED_IP))).toBeUndefined();
		expect(await runChain([bypassIpWhitelist, validateMerchant], buildReq(WHITELISTED_IP))).toBeUndefined();
	});

	it('the bypass does not skip the credential check: a wrong password is still 401', async () => {
		Merchant.findOne.mockReturnValue({ lean: () => Promise.resolve(null) });
		const error = await runChain([bypassIpWhitelist, validateMerchant], buildReq(CUSTOMER_IP));
		expect(error).toEqual(expect.objectContaining({ statusCode: 401 }));
	});

	it('the missing-credentials checks still apply', async () => {
		const req = buildReq(CUSTOMER_IP);
		delete req.headers.password;
		const error = await runChain([bypassIpWhitelist, validateMerchant], req);
		expect(error).toEqual(expect.objectContaining({ statusCode: 401 }));
	});

	it('the IP audit row still records the real outcome, even though the request is let through', async () => {
		await runChain([bypassIpWhitelist, validateMerchant], buildReq(CUSTOMER_IP));
		expect(startTxnIpAudit).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			'balance_inquiry',
			'MID001',
			'IP not whitelisted'
		);
	});

	it('a merchant with no whitelist configured is unaffected', async () => {
		Merchant.findOne.mockReturnValue({ lean: () => Promise.resolve({ ...merchantRecord, monitoring: {} }) });
		expect(await runChain([validateMerchant], buildReq(CUSTOMER_IP))).toBeUndefined();
	});
});
