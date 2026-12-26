jest.mock('../../database/models/txnIpAudit.js', () => ({
	create: jest.fn(),
	TXN_IP_AUDIT_TYPES: {
		INTENT: 'intent',
		REFUND: 'refund',
		BALANCE_INQUIRY: 'balance_inquiry',
		POINTS_REDEEM: 'points_redeem',
		CANCEL_REDEEM: 'cancel_redeem',
	},
}));
jest.mock('../loggers/AppLogger.js', () => ({ error: jest.fn(), info: jest.fn() }));

const { extractUserAgentDetails, recordTxnIpAudit } = require('./txnIpAudit.js');
const TxnIpAudit = require('../../database/models/txnIpAudit.js');
const AppLogger = require('../loggers/AppLogger.js');

const IPHONE_UA =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const CHROME_WIN_UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const buildReq = ({ ua, headers = {}, remoteAddress = '10.0.0.5', body = {} } = {}) => ({
	headers: { ...(ua ? { 'user-agent': ua } : {}), ...headers },
	socket: { remoteAddress },
	body,
	requestId: 'req-1',
	originalUrl: '/api/payment/intents',
});

describe('extractUserAgentDetails', () => {
	it('extracts browser, OS and device for a mobile browser', () => {
		const details = extractUserAgentDetails(buildReq({ ua: IPHONE_UA }));
		expect(details).toEqual({
			ip_address: ['10.0.0.5'],
			client: { name: 'Mobile Safari', version: '17.4', type: undefined },
			os: { name: 'iOS', version: '17.4' },
			device: { type: 'mobile', vendor: 'Apple', model: 'iPhone' },
		});
	});

	it('classifies a desktop browser as desktop', () => {
		const details = extractUserAgentDetails(buildReq({ ua: CHROME_WIN_UA }));
		expect(details.client.name).toBe('Chrome');
		expect(details.os.name).toBe('Windows');
		expect(details.device.type).toBe('desktop');
	});

	it.each([
		['axios/1.7.2', 'axios'],
		['PostmanRuntime/7.39.0', 'PostmanRuntime'],
		['Apache-HttpClient/4.5.13 (Java/11.0.2)', 'Apache-HttpClient'],
		['curl/8.4.0', 'curl'],
	])('identifies server-to-server client %s', (ua, name) => {
		const details = extractUserAgentDetails(buildReq({ ua }));
		expect(details.client.name).toBe(name);
		expect(details.device.type).toBe('server');
	});

	it('returns unknown device when no user-agent is sent', () => {
		const details = extractUserAgentDetails(buildReq());
		expect(details.device.type).toBe('unknown');
		expect(details.client.name).toBeUndefined();
	});

	it('puts the first x-forwarded-for hop first and strips the IPv4-mapped prefix', () => {
		expect(
			extractUserAgentDetails(buildReq({ headers: { 'x-forwarded-for': '203.0.113.7, 10.1.1.1' } })).ip_address[0]
		).toBe('203.0.113.7');
		expect(extractUserAgentDetails(buildReq({ remoteAddress: '::ffff:192.168.1.9' })).ip_address).toEqual([
			'192.168.1.9',
		]);
	});

	it('never includes the raw user-agent string', () => {
		const details = extractUserAgentDetails(buildReq({ ua: CHROME_WIN_UA }));
		expect(JSON.stringify(details)).not.toContain(CHROME_WIN_UA);
	});

	it('stores every hop of the IP chain in order, client first, then the socket peer', () => {
		const details = extractUserAgentDetails(
			buildReq({
				headers: { 'x-forwarded-for': '203.0.113.7, 198.51.100.2, 10.1.1.1', 'x-real-ip': '203.0.113.7' },
				remoteAddress: '::ffff:10.0.0.5',
			})
		);
		expect(details.ip_address).toEqual(['203.0.113.7', '198.51.100.2', '10.1.1.1', '10.0.0.5']);
	});

	it('drops values that are not IPs instead of storing them', () => {
		const details = extractUserAgentDetails(
			buildReq({ headers: { 'x-forwarded-for': 'unknown, <script>, , 203.0.113.7, ' + 'a'.repeat(500) } })
		);
		expect(details.ip_address).toEqual(['203.0.113.7', '10.0.0.5']);
	});

	it('keeps IPv6 addresses and accepts a header delivered as an array', () => {
		const details = extractUserAgentDetails(
			buildReq({ headers: { 'x-forwarded-for': ['2001:db8::1', '198.51.100.2'] }, remoteAddress: '::1' })
		);
		expect(details.ip_address).toEqual(['2001:db8::1', '198.51.100.2', '127.0.0.1']);
	});

	it('caps the number of stored IPs', () => {
		const hops = Array.from({ length: 50 }, (_, i) => `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`).join(',');
		expect(extractUserAgentDetails(buildReq({ headers: { 'x-forwarded-for': hops } })).ip_address).toHaveLength(10);
	});

	it('returns an empty chain when no IP is available', () => {
		const details = extractUserAgentDetails({ headers: {} });
		expect(details.ip_address).toEqual([]);
	});

	describe('x-client-ip-address header', () => {
		const fromHeader = (value) =>
			extractUserAgentDetails(buildReq({ headers: { 'x-client-ip-address': value } })).x_client_ip_address;

		it.each([
			['203.0.113.7', '203.0.113.7'],
			['203.0.113.7, 10.1.1.1', '203.0.113.7'],
			['  198.51.100.2  ', '198.51.100.2'],
			['::ffff:10.0.0.1', '10.0.0.1'],
			['::1', '127.0.0.1'],
			['2001:db8::1', '2001:db8::1'],
			[['198.51.100.2', '10.1.1.1'], '198.51.100.2'],
		])('stores %j as %s', (header, expected) => {
			expect(fromHeader(header)).toBe(expected);
		});

		it.each(['unknown', '<script>alert(1)</script>', ' , 203.0.113.7', '   ', '', 'a'.repeat(500)])(
			'stores nothing for the non-IP value %j',
			(header) => {
				expect(fromHeader(header)).toBeUndefined();
			}
		);

		it.each(['fe80::1%eth0', 'fe80::1%' + 'a'.repeat(8000)])(
			'stores nothing for an IPv6 value with a zone id, which has no length limit (%#)',
			(header) => {
				expect(fromHeader(header)).toBeUndefined();
			}
		);

		it('still stores the longest valid IPv6 text form (45 characters)', () => {
			const longest = '0000:0000:0000:0000:0000:ffff:255.255.255.255';
			expect(longest).toHaveLength(45);
			expect(fromHeader(longest)).toBe(longest);
		});

		it('is undefined when the header is absent', () => {
			expect(extractUserAgentDetails(buildReq()).x_client_ip_address).toBeUndefined();
		});

		it('does not change the ip_address chain', () => {
			expect(extractUserAgentDetails(buildReq({ headers: { 'x-client-ip-address': '1.1.1.1' } })).ip_address).toEqual([
				'10.0.0.5',
			]);
		});
	});
});

describe('recordTxnIpAudit', () => {
	beforeEach(() => jest.clearAllMocks());

	const order = { trans_id: 'vp123', merchant_order_token: 'mot-1', merchant: { mid: 'MID001' } };

	it('saves one row with identifiers taken from the order', async () => {
		await recordTxnIpAudit({ req: buildReq({ ua: IPHONE_UA }), type: 'intent', order });

		expect(TxnIpAudit.create).toHaveBeenCalledTimes(1);
		const row = TxnIpAudit.create.mock.calls[0][0];
		expect(row).toMatchObject({
			type: 'intent',
			mid: 'MID001',
			trans_id: 'vp123',
			merchant_order_token: 'mot-1',
		});
		expect(row.user_agent_details.ip_address).toEqual(['10.0.0.5']);
		expect(row).not.toHaveProperty('created_at');
	});

	it('creates a new row per call for the same transaction', async () => {
		const req = buildReq({ ua: IPHONE_UA });
		await recordTxnIpAudit({ req, type: 'intent', order });
		await recordTxnIpAudit({ req, type: 'refund', order });
		await recordTxnIpAudit({ req, type: 'refund', order });

		expect(TxnIpAudit.create).toHaveBeenCalledTimes(3);
		expect(TxnIpAudit.create.mock.calls.map(([row]) => row.type)).toEqual(['intent', 'refund', 'refund']);
	});

	it('falls back to request identifiers when the service returns no full order', async () => {
		const req = buildReq({ body: { merchant: { mid: 'MID002' } } });
		await recordTxnIpAudit({ req, type: 'refund', order: { trans_id: undefined }, fallback: { trans_id: 'vp999' } });

		expect(TxnIpAudit.create).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'refund', mid: 'MID002', trans_id: 'vp999' })
		);
	});

	// `create` is mocked above, so check the built row against the real schema to
	// catch field-name drift that Mongoose would otherwise drop silently.
	it('builds a row that the real schema accepts without dropping fields', async () => {
		const RealTxnIpAudit = jest.requireActual('../../database/models/txnIpAudit.js');
		await recordTxnIpAudit({ req: buildReq({ ua: IPHONE_UA }), type: 'intent', order, comment: 'IP whitelisted' });
		const row = TxnIpAudit.create.mock.calls[0][0];

		const doc = new RealTxnIpAudit(row);
		expect(doc.validateSync()).toBeUndefined();
		const saved = doc.toObject();
		const setKeys = Object.keys(row).filter((key) => row[key] !== undefined);
		for (const key of setKeys) {
			expect(saved).toHaveProperty(key);
		}
		expect(saved.user_agent_details.ip_address).toEqual(['10.0.0.5']);
	});

	it('keeps x_client_ip_address through the real schema', async () => {
		const RealTxnIpAudit = jest.requireActual('../../database/models/txnIpAudit.js');
		await recordTxnIpAudit({
			req: buildReq({ headers: { 'x-client-ip-address': '12.22.22.4' } }),
			type: 'intent',
			order,
		});
		const row = TxnIpAudit.create.mock.calls[0][0];

		const doc = new RealTxnIpAudit(row);
		expect(doc.validateSync()).toBeUndefined();
		expect(doc.toObject().user_agent_details.x_client_ip_address).toBe('12.22.22.4');
	});

	it.each(['IP whitelisted', 'IP not whitelisted', 'IP whitelisting not configured'])(
		'stores the comment "%s" and the real schema accepts it',
		async (comment) => {
			const RealTxnIpAudit = jest.requireActual('../../database/models/txnIpAudit.js');
			await recordTxnIpAudit({ req: buildReq(), type: 'refund', order, comment });
			const row = TxnIpAudit.create.mock.calls[0][0];

			expect(row.comment).toBe(comment);
			const doc = new RealTxnIpAudit(row);
			expect(doc.validateSync()).toBeUndefined();
			expect(doc.toObject().comment).toBe(comment);
		}
	);

	it('rejects a comment outside the allowed values at the schema', () => {
		const RealTxnIpAudit = jest.requireActual('../../database/models/txnIpAudit.js');
		const doc = new RealTxnIpAudit({ type: 'refund', mid: 'MID001', trans_id: 'vp1', comment: 'anything' });
		expect(doc.validateSync()?.errors?.comment).toBeDefined();
	});

	it('skips the write when no transaction identifier is available', async () => {
		await recordTxnIpAudit({ req: buildReq(), type: 'intent', order: null });
		expect(TxnIpAudit.create).not.toHaveBeenCalled();
	});

	it.each(['balance_inquiry', 'points_redeem', 'cancel_redeem'])(
		'writes a %s row without identifiers when requireIdentifier is false, and the schema accepts it',
		async (type) => {
			const RealTxnIpAudit = jest.requireActual('../../database/models/txnIpAudit.js');
			await recordTxnIpAudit({
				req: buildReq(),
				type,
				order: { merchant: { mid: 'MID001' } },
				comment: 'IP whitelisted',
				requireIdentifier: false,
			});

			expect(TxnIpAudit.create).toHaveBeenCalledTimes(1);
			const row = TxnIpAudit.create.mock.calls[0][0];
			expect(row).toMatchObject({ type, mid: 'MID001', trans_id: undefined, merchant_order_token: undefined });
			expect(new RealTxnIpAudit(row).validateSync()).toBeUndefined();
		}
	);

	it('skips the write when no mid is available (request rejected before authentication)', async () => {
		await recordTxnIpAudit({ req: buildReq(), type: 'intent', order: { merchant_order_token: 'mot-1' } });
		expect(TxnIpAudit.create).not.toHaveBeenCalled();
		expect(AppLogger.error).not.toHaveBeenCalled();
	});

	it('swallows save errors and logs them instead of throwing', async () => {
		TxnIpAudit.create.mockRejectedValueOnce(new Error('mongo down'));

		await expect(recordTxnIpAudit({ req: buildReq(), type: 'refund', order })).resolves.toBeUndefined();
		expect(AppLogger.error).toHaveBeenCalledWith(expect.objectContaining({ step: 'TXN_IP_AUDIT_SAVE_FAILED' }), {
			message: 'mongo down',
		});
	});
});
