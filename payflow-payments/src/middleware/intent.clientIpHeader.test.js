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

const {
	bypassIpWhitelist,
	validateMerchant,
	simpleValidateMerchant,
	validateMerchantWithCache,
} = require('./intent.js');
const { startTxnIpAudit } = require('./txnIpAudit.js');
const Merchant = require('../database/models/merchant.js');
const Order = require('../database/models/order.js');
const { logType } = require('../shared/loggers/types.js');
const { enrichLogWithOrder, extraLogger } = require('../shared/utils/logger.js');
const { StepStatus } = require('../types/stepStatus.js');

const WHITELISTED_IP = '203.0.113.10';
const OTHER_IP = '198.51.100.77';

// A list that allows WHITELISTED_IP and blocks OTHER_IP (Inactive). A header IP that is in no entry is skipped.
const BLOCKS_OTHER_IP = [
	{ value: WHITELISTED_IP, status: 'Active' },
	{ value: OTHER_IP, status: 'Inactive' },
];

const merchantRecord = {
	_id: '68ca60aa63b1be09011c0b1d',
	mid: 'MID001',
	name: 'Test Merchant',
	status: 'A',
	monitoring: { whitelistipaddress: [{ value: WHITELISTED_IP, status: 'Active' }] },
};

const withWhitelist = (whitelistipaddress) => ({ ...merchantRecord, monitoring: { whitelistipaddress } });

// `clientIpHeader` is only set when given, so "header absent" is a real absent header.
const buildReq = ({ xff = WHITELISTED_IP, clientIpHeader } = {}) => {
	const headers = { mid: 'MID001', password: 'secret', 'x-forwarded-for': xff };
	if (clientIpHeader !== undefined) headers['x-client-ip-address'] = clientIpHeader;
	return {
		headers,
		requestId: 'req-1',
		body: {},
		params: { txnId: 'enbd0001' },
		baseUrl: '/api',
		route: { path: '/ENBD/balance-inquiry/:txnId' },
	};
};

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

const forbidden = expect.objectContaining({ statusCode: 403 });

const mockMerchant = (record) => {
	Merchant.findOne.mockReturnValue({ lean: () => Promise.resolve(record) });
};

describe('X-Client-Ip-Address second IP check', () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockMerchant(merchantRecord);
		Order.findOne.mockResolvedValue(null);
	});

	describe('validateMerchant', () => {
		it('lets the request through when both the forwarded IP and the header IP are whitelisted', async () => {
			const req = buildReq({ clientIpHeader: WHITELISTED_IP });
			expect(await runChain([validateMerchant], req)).toBeUndefined();
			expect(req.body.merchant).toMatchObject({ mid: 'MID001' });
		});

		it('lets the request through when the forwarded IP passes and the header IP is in no entry of the list (check skipped)', async () => {
			expect(await runChain([validateMerchant], buildReq({ clientIpHeader: OTHER_IP }))).toBeUndefined();
		});

		it('rejects with 403 when the forwarded IP passes but the header IP is blocked (Inactive)', async () => {
			mockMerchant(withWhitelist(BLOCKS_OTHER_IP));
			const error = await runChain([validateMerchant], buildReq({ clientIpHeader: OTHER_IP }));
			expect(error).toEqual(forbidden);
		});

		it('still rejects with 403 when the forwarded IP fails, even if the header IP is whitelisted', async () => {
			const error = await runChain([validateMerchant], buildReq({ xff: OTHER_IP, clientIpHeader: WHITELISTED_IP }));
			expect(error).toEqual(forbidden);
		});

		it('does not run the header check when the header is absent', async () => {
			expect(await runChain([validateMerchant], buildReq())).toBeUndefined();
		});

		it('rejects a header IP that matches an Inactive (blocked) entry', async () => {
			mockMerchant(
				withWhitelist([
					{ value: '203.0.113.0', range_end: '203.0.113.255', status: 'Active' },
					{ value: OTHER_IP, status: 'Inactive' },
				])
			);
			const blocked = await runChain([validateMerchant], buildReq({ xff: '203.0.113.5', clientIpHeader: OTHER_IP }));
			expect(blocked).toEqual(forbidden);
			const allowed = await runChain(
				[validateMerchant],
				buildReq({ xff: '203.0.113.5', clientIpHeader: '203.0.113.99' })
			);
			expect(allowed).toBeUndefined();
		});

		it('accepts a header IP inside a whitelisted range, and skips one outside every entry', async () => {
			mockMerchant(withWhitelist([{ value: '203.0.113.1', range_end: '203.0.113.50', status: 'Active' }]));
			const req = buildReq({ xff: '203.0.113.7', clientIpHeader: '203.0.113.49' });
			expect(await runChain([validateMerchant], req)).toBeUndefined();
			const outside = buildReq({ xff: '203.0.113.7', clientIpHeader: '203.0.113.51' });
			expect(await runChain([validateMerchant], outside)).toBeUndefined();
		});

		it('rejects a header IP that falls inside a blocked (Inactive) range', async () => {
			mockMerchant(
				withWhitelist([
					{ value: '203.0.113.1', range_end: '203.0.113.50', status: 'Active' },
					{ value: '198.51.100.10', range_end: '198.51.100.20', status: 'Inactive' },
				])
			);
			const inside = buildReq({ xff: '203.0.113.7', clientIpHeader: '198.51.100.15' });
			expect(await runChain([validateMerchant], inside)).toEqual(forbidden);
		});

		it('treats an IPv4-mapped IPv6 header value the same as the plain IPv4 address', async () => {
			const req = buildReq({ clientIpHeader: `::ffff:${WHITELISTED_IP}` });
			expect(await runChain([validateMerchant], req)).toBeUndefined();
		});

		it('rejects a header value that is not an IP address', async () => {
			const error = await runChain([validateMerchant], buildReq({ clientIpHeader: 'not-an-ip' }));
			expect(error).toEqual(forbidden);
		});

		it('checks only the first address when the header carries a comma-separated list', async () => {
			mockMerchant(withWhitelist(BLOCKS_OTHER_IP));
			const first = buildReq({ clientIpHeader: `${WHITELISTED_IP}, ${OTHER_IP}` });
			expect(await runChain([validateMerchant], first)).toBeUndefined();
			const second = buildReq({ clientIpHeader: `${OTHER_IP}, ${WHITELISTED_IP}` });
			expect(await runChain([validateMerchant], second)).toEqual(forbidden);
		});

		it('is skipped for a merchant with no whitelist configured', async () => {
			mockMerchant({ ...merchantRecord, monitoring: {} });
			expect(await runChain([validateMerchant], buildReq({ clientIpHeader: OTHER_IP }))).toBeUndefined();
		});

		it('is skipped on routes that use the whitelist bypass', async () => {
			const req = buildReq({ xff: OTHER_IP, clientIpHeader: OTHER_IP });
			expect(await runChain([bypassIpWhitelist, validateMerchant], req)).toBeUndefined();
		});

		it('records "IP not whitelisted" in the audit row when only the header IP is blocked', async () => {
			mockMerchant(withWhitelist(BLOCKS_OTHER_IP));
			await runChain([validateMerchant], buildReq({ clientIpHeader: OTHER_IP }));
			expect(startTxnIpAudit).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				'balance_inquiry',
				'MID001',
				'IP not whitelisted'
			);
		});

		it('records "IP whitelisted" in the audit row when the header IP is in no entry and the request is allowed', async () => {
			await runChain([validateMerchant], buildReq({ clientIpHeader: OTHER_IP }));
			expect(startTxnIpAudit).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				'balance_inquiry',
				'MID001',
				'IP whitelisted'
			);
		});
	});

	describe('simpleValidateMerchant', () => {
		it('rejects with 403 when the header IP is blocked (Inactive)', async () => {
			mockMerchant(withWhitelist(BLOCKS_OTHER_IP));
			const error = await runChain([simpleValidateMerchant], buildReq({ clientIpHeader: OTHER_IP }));
			expect(error).toEqual(forbidden);
		});

		it('lets the request through when the header IP is in no entry of the list', async () => {
			expect(await runChain([simpleValidateMerchant], buildReq({ clientIpHeader: OTHER_IP }))).toBeUndefined();
		});

		it('lets the request through when the header IP is whitelisted', async () => {
			const req = buildReq({ clientIpHeader: WHITELISTED_IP });
			expect(await runChain([simpleValidateMerchant], req)).toBeUndefined();
			expect(req.body.merchant).toMatchObject({ mid: 'MID001' });
		});
	});

	describe('validateMerchantWithCache', () => {
		it('rejects with 403 when the header IP is blocked (Inactive)', async () => {
			mockMerchant(withWhitelist(BLOCKS_OTHER_IP));
			const error = await runChain([validateMerchantWithCache], buildReq({ clientIpHeader: OTHER_IP }));
			expect(error).toEqual(forbidden);
		});

		it('lets the request through when the header IP is in no entry of the list', async () => {
			expect(await runChain([validateMerchantWithCache], buildReq({ clientIpHeader: OTHER_IP }))).toBeUndefined();
		});

		it('lets the request through when the header IP is whitelisted', async () => {
			const req = buildReq({ clientIpHeader: WHITELISTED_IP });
			expect(await runChain([validateMerchantWithCache], req)).toBeUndefined();
			expect(req.body.merchant).toMatchObject({ mid: 'MID001' });
		});
	});

	// The check writes no log line of its own. What stays in Kibana is the request headers line (X-Client-Ip-Address is
	// unmasked there) and the IP_NOT_WHITELISTED line a rejection already writes, which carries both IPs.
	describe('logging', () => {
		it.each([
			['the header IP is allowed', undefined, { clientIpHeader: WHITELISTED_IP }],
			['the header IP is in no entry of the list', undefined, { clientIpHeader: OTHER_IP }],
			['the header is absent', undefined, {}],
			['the header IP is blocked', withWhitelist(BLOCKS_OTHER_IP), { clientIpHeader: OTHER_IP }],
			['the forwarded IP already failed', undefined, { xff: OTHER_IP, clientIpHeader: WHITELISTED_IP }],
			['the merchant has no whitelist', { ...merchantRecord, monitoring: {} }, { clientIpHeader: OTHER_IP }],
		])('writes no standalone log line when %s', async (_name, merchantOverride, reqOptions) => {
			if (merchantOverride) mockMerchant(merchantOverride);
			for (const validator of [validateMerchant, simpleValidateMerchant, validateMerchantWithCache]) {
				await runChain([validator], buildReq(reqOptions));
			}
			expect(extraLogger).not.toHaveBeenCalled();
		});

		it('still records both IPs on the IP_NOT_WHITELISTED line when the header IP is blocked', async () => {
			mockMerchant(withWhitelist(BLOCKS_OTHER_IP));
			expect(await runChain([validateMerchant], buildReq({ clientIpHeader: OTHER_IP }))).toEqual(forbidden);
			expect(enrichLogWithOrder).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				{ clientIP: WHITELISTED_IP, clientIpHeader: OTHER_IP },
				undefined,
				StepStatus.IP_NOT_WHITELISTED,
				logType.error
			);
		});
	});

	// One test per row of the Jira QA table. "Blocked" = an Inactive entry, "Allowed" = an Active entry.
	// Scenario 6 (header IP in no entry of the list: skipped, request allowed) is covered since the user confirmed it.
	describe('Jira QA scenarios (validateMerchant)', () => {
		const ALLOWED_1 = '203.0.113.10';
		const ALLOWED_2 = '203.0.113.20';
		const BLOCKED = '198.51.100.66';
		const NOT_LISTED = '192.0.2.50';

		beforeEach(() => {
			mockMerchant(
				withWhitelist([
					{ value: ALLOWED_1, status: 'Active' },
					{ value: ALLOWED_2, status: 'Active' },
					{ value: BLOCKED, status: 'Inactive' },
				])
			);
		});

		it('1. forwarded IP allowed, header IP allowed: request allowed', async () => {
			expect(
				await runChain([validateMerchant], buildReq({ xff: ALLOWED_1, clientIpHeader: ALLOWED_2 }))
			).toBeUndefined();
		});

		it('2. forwarded IP blocked, header IP allowed: request rejected', async () => {
			expect(await runChain([validateMerchant], buildReq({ xff: BLOCKED, clientIpHeader: ALLOWED_2 }))).toEqual(
				forbidden
			);
		});

		it('3. forwarded IP allowed, header IP blocked: request rejected', async () => {
			expect(await runChain([validateMerchant], buildReq({ xff: ALLOWED_1, clientIpHeader: BLOCKED }))).toEqual(
				forbidden
			);
		});

		it('4. forwarded IP blocked, header IP blocked: request rejected', async () => {
			expect(await runChain([validateMerchant], buildReq({ xff: BLOCKED, clientIpHeader: BLOCKED }))).toEqual(
				forbidden
			);
		});

		it('5. forwarded IP not in the allowlist, header check skipped: request rejected', async () => {
			expect(await runChain([validateMerchant], buildReq({ xff: NOT_LISTED }))).toEqual(forbidden);
		});

		it('6. forwarded IP allowed, header IP in no entry of the list: header check skipped, request allowed', async () => {
			expect(
				await runChain([validateMerchant], buildReq({ xff: ALLOWED_1, clientIpHeader: NOT_LISTED }))
			).toBeUndefined();
		});

		it('7. both IPs satisfy the configured rules (blocklist-only config): request allowed', async () => {
			mockMerchant(withWhitelist([{ value: BLOCKED, status: 'Inactive' }]));
			expect(
				await runChain([validateMerchant], buildReq({ xff: ALLOWED_1, clientIpHeader: NOT_LISTED }))
			).toBeUndefined();
		});

		it('a request with no header at all is allowed when the forwarded IP passes (second check skipped)', async () => {
			expect(await runChain([validateMerchant], buildReq({ xff: ALLOWED_1 }))).toBeUndefined();
		});
	});
});
