jest.mock('../../config.js', () => ({}));
jest.mock('../../database/models/balanceApi.js', () => ({}));
jest.mock('../../database/models/merchant.js', () => ({
	findOne: jest.fn(),
	updateOne: jest.fn().mockResolvedValue({}),
}));
jest.mock('../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../shared/utils/logger.js', () => ({ extraLogger: jest.fn().mockResolvedValue(undefined) }));

const {
	balanceInquiryService,
	cancelRedemptionService,
	generateExternalTokenService,
	pointsRedeemService,
	scheduleTokenAutoRefresh,
} = require('./service.js');
const Merchant = require('../../database/models/merchant.js');
const axios = require('../../shared/axios/axiosLogger.js');
const { extraLogger } = require('../../shared/utils/logger.js');

const ORDER = {
	_id: 'order-1',
	trans_id: 'TXN-1',
	merchant_order_token: 'MOT-1',
	amount: 800,
	curr_code: 'AED',
};

const merchantInfo = (overrides = {}) => ({
	mid: 'mid-1',
	name: 'Emirates NBD',
	aes_salt: 'salt',
	token_api: 'https://ni.test/token',
	oauth2_config: { client_id: 'client', client_secret: 'secret', grant_type: 'client_credentials' },
	reedem_api: 'https://xls.test/redeem',
	reedem_api_headers: '{}',
	cancel_reedem_api: 'https://xls.test/cancel',
	cancel_reedem_api_headers: '{}',
	...overrides,
});

const TOKEN_RESPONSE = { status: 200, data: { access_token: 'tok-1', token_type: 'Bearer', expires_in: 1800 } };

// Token calls go to token_api, everything else is the XLS Rewards API
const stubAcquirerApis = (xlsResponse = { status: 200, data: { refId: 'ref-1', numberofpointsredeemed: 10 } }) => {
	axios.post.mockImplementation(async (url) => (url === 'https://ni.test/token' ? TOKEN_RESPONSE : xlsResponse));
};

const orderOf = (call) => call[2].metadata.order;
const loggedOrders = () => extraLogger.mock.calls.map((call) => call[1]);
const loggedSteps = () => extraLogger.mock.calls.map((call) => call[3]);

beforeEach(() => {
	// reset, not just clear: several tests make a mock reject, and that must not leak into the next one
	jest.resetAllMocks();
	extraLogger.mockResolvedValue(undefined);
	Merchant.updateOne.mockResolvedValue({});
	jest.useFakeTimers();
});

afterEach(() => {
	jest.clearAllTimers();
	jest.useRealTimers();
});

describe('generateExternalTokenService — which order the token call is logged under', () => {
	it('carries the txn id and order token of the order it was called for', async () => {
		stubAcquirerApis();

		await generateExternalTokenService({ merchantInfo: merchantInfo(), reqId: 'req-1', order: ORDER });

		expect(orderOf(axios.post.mock.calls[0])).toMatchObject({
			_id: 'order-1',
			trans_id: 'TXN-1',
			merchant_order_token: 'MOT-1',
			amount: 800,
			curr_code: 'AED',
			merchant: { mid: 'mid-1' },
		});
	});

	it('identifies only the merchant when there is no order', async () => {
		stubAcquirerApis();

		await generateExternalTokenService({ merchantInfo: merchantInfo(), reqId: 'req-1' });

		const stub = orderOf(axios.post.mock.calls[0]);
		expect(stub).toMatchObject({ _id: 'req-1', merchant: { mid: 'mid-1' } });
		expect(stub.trans_id).toBeUndefined();
		expect(stub.merchant_order_token).toBeUndefined();
	});

	it.each([
		[
			'the NI gateway rejects the credentials',
			Object.assign(new Error('401'), { response: { status: 401, data: {} } }),
			401,
		],
		['the gateway cannot be reached', new Error('connect ECONNREFUSED'), 500],
	])('keeps the ids on the failure line when %s', async (_label, failure, statusCode) => {
		axios.post.mockRejectedValue(failure);

		const result = await generateExternalTokenService({ merchantInfo: merchantInfo(), reqId: 'req-1', order: ORDER });

		expect(result).toMatchObject({ success: false, statusCode });
		expect(extraLogger).toHaveBeenCalledWith(
			'req-1',
			expect.objectContaining({ trans_id: 'TXN-1', merchant_order_token: 'MOT-1' }),
			expect.anything(),
			'generateExternalTokenService: External token generation failed',
			'ERROR'
		);
	});

	it('does not call the gateway when the merchant has no client credentials', async () => {
		const result = await generateExternalTokenService({
			merchantInfo: merchantInfo({ oauth2_config: {} }),
			reqId: 'req-1',
			order: ORDER,
		});

		expect(result).toMatchObject({ success: false, error: 'invalid_configuration' });
		expect(axios.post).not.toHaveBeenCalled();
	});
});

describe.each([
	['pointsRedeemService', pointsRedeemService, 'XLS_Rewards_Redeem'],
	['cancelRedemptionService', cancelRedemptionService, 'XLS_Rewards_Cancel'],
])('%s — a call made by the ENBD acquirer client during a payment', (_name, service, xlsName) => {
	const callAsAcquirer = (overrides = {}) =>
		service(
			{
				data: { cardnumber: '4111111111111111', pointstoreedem: 10, entityid: 'e1', refid: 'ref-1' },
				reqId: 'TXN-1', // the acquirer client uses the txn id as the request id
				merchantInfo: { mid: 'mid-1', password: 'pw' },
				reqHeaders: {},
				fullMerchantInfo: merchantInfo(),
				order: ORDER,
				...overrides,
			},
			true
		);

	it('logs the token request and the XLS request under the order', async () => {
		stubAcquirerApis();

		await callAsAcquirer();

		const calls = axios.post.mock.calls;
		expect(calls).toHaveLength(2);
		expect(calls.map((call) => call[2].metadata.name)).toEqual(['NI_External_Token', xlsName]);
		for (const call of calls) {
			expect(orderOf(call)).toMatchObject({
				trans_id: 'TXN-1',
				merchant_order_token: 'MOT-1',
				merchant: { mid: 'mid-1' },
			});
		}
	});

	it('keeps the ids on the error line when the XLS call fails', async () => {
		axios.post.mockImplementation(async (url) => {
			if (url === 'https://ni.test/token') return TOKEN_RESPONSE;
			throw new Error('socket hang up');
		});

		const result = await callAsAcquirer();

		expect(result.success).toBe(false);
		const errorLines = extraLogger.mock.calls.filter((call) => call[4] === 'ERROR');
		expect(errorLines.length).toBeGreaterThan(0);
		for (const call of errorLines) {
			expect(call[1]).toMatchObject({ trans_id: 'TXN-1', merchant_order_token: 'MOT-1' });
		}
	});

	it('stays a merchant-level call when invoked from the merchant API, where no order is known', async () => {
		stubAcquirerApis();

		await callAsAcquirer({ order: undefined, reqId: 'req-http-1' });

		for (const call of axios.post.mock.calls) {
			const stub = orderOf(call);
			expect(stub).toMatchObject({ _id: 'req-http-1', merchant: { mid: 'mid-1' } });
			expect(stub.trans_id).toBeUndefined();
		}
	});
});

describe('scheduleTokenAutoRefresh — the background refresh', () => {
	const REFRESH_AFTER_MS = (1800 - 300) * 1000;
	const merchant = (mid) => merchantInfo({ mid });

	it('logs the whole cycle under one request id, and nothing else', async () => {
		stubAcquirerApis();
		await scheduleTokenAutoRefresh(merchant('mid-cycle'), 'mid-cycle', 1800);

		await jest.advanceTimersByTimeAsync(REFRESH_AFTER_MS);

		expect(axios.post).toHaveBeenCalledTimes(1);
		const cycleReqId = axios.post.mock.calls[0][2].metadata.reqId;
		expect(cycleReqId).toMatch(/^AUTO_REFRESH_\d+_mid-cycle$/);
		expect(extraLogger.mock.calls.map((call) => call[0])).toEqual([cycleReqId]);
		expect(loggedSteps()).toEqual(['scheduleTokenAutoRefresh: Token refreshed and stored successfully']);
	});

	it('does not log the scheduling or the start of a refresh', async () => {
		stubAcquirerApis();
		await scheduleTokenAutoRefresh(merchant('mid-quiet'), 'mid-quiet', 1800);
		await jest.advanceTimersByTimeAsync(REFRESH_AFTER_MS);

		const steps = loggedSteps().join('|');
		expect(steps).not.toContain('Token refresh scheduled successfully');
		expect(steps).not.toContain('Starting automatic token refresh');
	});

	it('gives each refresh its own request id and schedules the next one', async () => {
		stubAcquirerApis();
		await scheduleTokenAutoRefresh(merchant('mid-twice'), 'mid-twice', 1800);

		await jest.advanceTimersByTimeAsync(REFRESH_AFTER_MS);
		await jest.advanceTimersByTimeAsync(REFRESH_AFTER_MS);

		const ids = axios.post.mock.calls.map((call) => call[2].metadata.reqId);
		expect(ids).toHaveLength(2);
		expect(new Set(ids).size).toBe(2);
		expect(jest.getTimerCount()).toBe(1); // the third refresh is queued
	});

	it('never attributes the timer to the request that scheduled it', async () => {
		stubAcquirerApis();
		await scheduleTokenAutoRefresh(merchant('mid-leak'), 'mid-leak', 1800, { reqId: 'req-1', order: ORDER });

		await jest.advanceTimersByTimeAsync(REFRESH_AFTER_MS);

		expect(orderOf(axios.post.mock.calls[0]).trans_id).toBeUndefined();
		for (const order of loggedOrders()) {
			expect(order.trans_id).toBeUndefined();
			expect(order._id).toBe('TOKEN_SCHEDULER');
		}
	});

	it('logs a failed refresh under the same cycle id as its token request', async () => {
		axios.post.mockRejectedValue(new Error('connect ECONNREFUSED'));
		await scheduleTokenAutoRefresh(merchant('mid-fail'), 'mid-fail', 1800);

		await jest.advanceTimersByTimeAsync(REFRESH_AFTER_MS);

		const cycleReqId = axios.post.mock.calls[0][2].metadata.reqId;
		expect(extraLogger.mock.calls.length).toBeGreaterThanOrEqual(2);
		expect(new Set(extraLogger.mock.calls.map((call) => call[0]))).toEqual(new Set([cycleReqId]));
		expect(loggedSteps()).toContain('scheduleTokenAutoRefresh: Token generation failed');
	});

	it('logs nothing at all when it is called inline and schedules normally', async () => {
		await scheduleTokenAutoRefresh(merchant('mid-inline'), 'mid-inline', 1800, { reqId: 'req-1', order: ORDER });

		expect(extraLogger).not.toHaveBeenCalled();
		expect(jest.getTimerCount()).toBe(1);
	});
});

describe('scheduleTokenAutoRefresh — warnings raised while scheduling', () => {
	it('are logged under the calling request and its order when called inline', async () => {
		await scheduleTokenAutoRefresh(merchantInfo(), 'mid-short', 100, { reqId: 'req-1', order: ORDER });

		expect(extraLogger).toHaveBeenCalledWith(
			'req-1',
			expect.objectContaining({ trans_id: 'TXN-1' }),
			expect.objectContaining({ mid: 'mid-short', expires_in: 100 }),
			'scheduleTokenAutoRefresh: Token expiry too short, skipping auto-refresh',
			'WARN'
		);
		expect(jest.getTimerCount()).toBe(0);
	});

	it('are logged under the scheduler when there is no calling request', async () => {
		await scheduleTokenAutoRefresh(merchantInfo(), 'mid-short-2', 100);

		expect(extraLogger).toHaveBeenCalledWith(
			'SCHEDULER',
			expect.objectContaining({ _id: 'TOKEN_SCHEDULER' }),
			expect.anything(),
			'scheduleTokenAutoRefresh: Token expiry too short, skipping auto-refresh',
			'WARN'
		);
	});

	it('also cover a missing merchant id', async () => {
		await scheduleTokenAutoRefresh(merchantInfo(), '', 1800, { reqId: 'req-1', order: ORDER });

		expect(extraLogger).toHaveBeenCalledWith(
			'req-1',
			expect.objectContaining({ trans_id: 'TXN-1' }),
			expect.anything(),
			'scheduleTokenAutoRefresh: Missing merchantMid, skipping auto-refresh scheduling',
			'WARN'
		);
	});
});

describe("balanceInquiryService — the token is regenerated inside the customer's request", () => {
	// The merchant's stored token has expired, so the balance check has to fetch a new one first.
	const expiredMerchant = () =>
		merchantInfo({
			token_storage: 'stored-but-expired',
			token_expiresAt: new Date(Date.now() - 60_000),
			balance_api: 'https://xls.test/balance',
			balance_api_headers: '{}',
			balance_api_body: { channel: 'web' },
		});

	const callBalanceInquiry = () =>
		balanceInquiryService({
			data: {
				cardnumber: '4111111111111111',
				order: { _id: 'order-1', trans_id: 'TXN-1', merchant_order_token: 'MOT-1', amount: 20, curr_code: 'AED' },
			},
			reqId: 'req-balance-1',
			merchantInfo: { mid: 'mid-1', password: 'pw' },
		});

	beforeEach(() => {
		Merchant.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(expiredMerchant()) });
		stubAcquirerApis({ status: 200, data: { statuscode: '000', status: 'success', balance: 100 } });
	});

	it('logs the token request and the balance request under the same transaction', async () => {
		await callBalanceInquiry();

		const calls = axios.post.mock.calls;
		expect(calls.map((call) => call[2].metadata.name)).toEqual(['NI_External_Token', 'XLS_Rewards_Balance']);
		for (const call of calls) {
			expect(orderOf(call)).toMatchObject({ trans_id: 'TXN-1', merchant_order_token: 'MOT-1' });
			expect(call[2].metadata.reqId).toBe('req-balance-1');
		}
	});

	it('leaves no line of the request without the transaction ids', async () => {
		await callBalanceInquiry();

		expect(extraLogger).toHaveBeenCalled();
		for (const order of loggedOrders()) {
			expect(order).toMatchObject({ trans_id: 'TXN-1', merchant_order_token: 'MOT-1', amount: 20, curr_code: 'AED' });
		}
		// The scheduling that follows the new token used to add an unattributable SCHEDULER line
		expect(extraLogger.mock.calls.map((call) => call[0])).not.toContain('SCHEDULER');
	});
});

describe('scheduleTokenAutoRefresh — nothing a log call does can escape the timer or the caller', () => {
	const REFRESH_AFTER_MS = (1800 - 300) * 1000;

	it('the timer callback resolves even when both the refresh and its error log fail', async () => {
		// A rejection that leaves a timer callback has no handler, and Node ends the process on it
		let timerCallback;
		const timers = jest.spyOn(global, 'setTimeout').mockImplementation((callback) => {
			timerCallback = callback;
			return 1;
		});
		extraLogger.mockRejectedValue(new Error('log pipeline down'));
		axios.post.mockRejectedValue(new Error('connect ECONNREFUSED'));

		await scheduleTokenAutoRefresh(merchantInfo({ mid: 'mid-logdown' }), 'mid-logdown', 1800);
		expect(timerCallback).toEqual(expect.any(Function));
		await expect(timerCallback()).resolves.toBeUndefined();

		timers.mockRestore();
		expect(REFRESH_AFTER_MS).toBeGreaterThan(0);
	});

	it('accepts a null context', async () => {
		await expect(scheduleTokenAutoRefresh(merchantInfo(), 'mid-null-ctx', 1800, null)).resolves.toBeUndefined();
	});

	it('the order stub does not break the call it describes when the order is odd', async () => {
		stubAcquirerApis();
		const hostileOrder = new Proxy(
			{},
			{
				get() {
					throw new Error('hostile');
				},
			}
		);

		const result = await generateExternalTokenService({
			merchantInfo: merchantInfo(),
			reqId: 'req-1',
			order: hostileOrder,
		});

		expect(result.success).toBe(true);
		expect(orderOf(axios.post.mock.calls[0])).toMatchObject({ _id: 'req-1', merchant: { mid: 'mid-1' } });
	});
});

describe('balanceInquiryService — the order stub it reports back', () => {
	it('carries amount and currency from the order in the payload, like every other flow', async () => {
		Merchant.findOne.mockReturnValue({
			lean: jest
				.fn()
				.mockResolvedValue(
					merchantInfo({ balance_api: 'https://xls.test/balance', balance_api_headers: '{}', balance_api_body: {} })
				),
		});
		stubAcquirerApis({ status: 200, data: { statuscode: '000', status: 'success' } });

		const result = await balanceInquiryService({
			data: {
				cardnumber: '4111111111111111',
				order: { _id: 'order-1', trans_id: 'TXN-1', merchant_order_token: 'MOT-1', amount: 20, curr_code: 'AED' },
			},
			reqId: 'req-balance-2',
			merchantInfo: { mid: 'mid-1', password: 'pw' },
		});

		expect(result.order).toMatchObject({
			trans_id: 'TXN-1',
			merchant_order_token: 'MOT-1',
			amount: 20,
			curr_code: 'AED',
		});
	});

	it('does so on the early validation failure too, and without a payload order it just identifies the merchant', async () => {
		const withOrder = await balanceInquiryService({
			data: { order: { _id: 'order-1', trans_id: 'TXN-1', amount: 20, curr_code: 'AED' } },
			reqId: 'req-3',
			merchantInfo: { mid: 'mid-1' },
		});
		expect(withOrder).toMatchObject({ success: false, order: { trans_id: 'TXN-1', amount: 20, curr_code: 'AED' } });

		const withoutOrder = await balanceInquiryService({ data: {}, reqId: 'req-4', merchantInfo: { mid: 'mid-1' } });
		expect(withoutOrder.order).toMatchObject({ _id: 'req-4', merchant: { mid: 'mid-1' } });
		expect(withoutOrder.order.trans_id).toBeUndefined();
	});

	it('survives being called with no payload at all, reporting through the catch block', async () => {
		await expect(
			balanceInquiryService({ data: undefined, reqId: 'req-5', merchantInfo: { mid: 'mid-1' } })
		).resolves.toBeDefined();
	});
});
